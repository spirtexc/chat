'use strict';
// Real website server, supervisor, lease guardians and gateway, with fake-sftpgo.js
// standing in for SFTPGo. Linux, unprivileged, needs /usr/bin/python3.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {Client} = require('ssh2');

const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const freePort = () => new Promise(resolve => {const probe=net.createServer();probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});});
async function eventually(work,ms=20000,pause=150) {const until=Date.now()+ms;for(;;){try{return await work();}catch(error){if(Date.now()>until)throw error;await sleep(pause);}}}
const skip = process.platform !== 'linux' || process.getuid?.() === 0 || !fs.existsSync('/usr/bin/python3');
const PASSWORD = 'sftp-pass-123';

async function stack(t, {seed} = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(),'sftp-hardening-')), data = path.join(base,'web'), root = path.join(base,'personal');
    seed?.(data);
    const webPort = await freePort(), sftpPort = await freePort(), controlPort = await freePort(), origin = `http://127.0.0.1:${webPort}`;
    const binary = path.join(base,'sftpgo');
    fs.writeFileSync(binary,`#!/bin/sh\nNODE_PATH='${path.join(__dirname,'node_modules')}' exec '${process.execPath}' '${path.join(__dirname,'fake-sftpgo.js')}' "$@"\n`,{mode:0o700});
    const env = {...process.env,CHAT_DATA_DIR:data,PORT:String(webPort),HOST:'127.0.0.1',ADMIN_USERNAME:'hard-admin',ADMIN_PASSWORD:'hard-admin-password',
        SFTP_ROOT:root,SFTP_SHARED_SECRET:'b'.repeat(64),SFTPGO_BINARY:binary,SFTP_BACKEND_URL:origin,SFTP_PORT:String(sftpPort),SFTP_CONTROL_PORT:String(controlPort)};
    const s = {base,data,root,origin,sftpPort,logs:'',clients:[]};
    const run = (file,extra) => {const child=spawn(process.execPath,[file],{cwd:__dirname,env:{...env,...extra},stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>s.logs+=b);child.stderr.on('data',b=>s.logs+=b);return child;};
    const stop = async child => {if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGCONT');child.kill('SIGTERM');const force=setTimeout(()=>child.kill('SIGKILL'),5000);await new Promise(resolve=>child.once('exit',resolve));clearTimeout(force);}};
    s.call = async (route,body,token) => {
        const response = await fetch(origin+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
        return {status:response.status,data:response.status===204?null:await response.json()};
    };
    s.startWeb = async extra => {s.web=run('server.js',extra);await eventually(()=>s.call('/healthz'),60000);};
    s.stopWeb = async () => {await stop(s.web);s.web=null;};
    s.login = async () => {s.admin=(await s.call('/api/admin/login',{username:env.ADMIN_USERNAME,password:env.ADMIN_PASSWORD})).data.token;};
    s.access = async (user,access,quotaBytes) => assert.equal((await s.call(`/api/admin/users/${user.userId}/sftp`,{access,quotaBytes},s.admin)).status,200);
    s.account = async (username,{approve=true}={}) => {
        const invite=(await s.call('/api/admin/invites',{count:1},s.admin)).data.invites[0].code;
        const result=(await s.call('/api/login',{username,password:PASSWORD,inviteCode:invite})).data;assert(result.token);
        if(approve)await s.access(result,'approved');
        return result;
    };
    s.available = async () => (await s.call('/api/admin/users',null,s.admin)).data.sftp.available;
    s.connect = (username,options={}) => new Promise((resolve,reject)=>{
        const client=new Client();s.clients.push(client);client.on('error',reject);client.on('close',()=>reject(new Error('closed')));
        client.on('ready',()=>client.sftp((error,ftp)=>error?reject(error):resolve({client,ftp})));
        client.connect({host:'127.0.0.1',port:sftpPort,username,password:PASSWORD,readyTimeout:8000,hostVerifier:()=>true,...options});
    });
    s.op = (ftp,method,...args) => new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('SFTP request timed out')),5000);
        ftp[method](...args,(error,value)=>{clearTimeout(timer);error?reject(error):resolve(value);});
    });
    s.put = async (ftp,name,body) => {const handle=await s.op(ftp,'open',name,'w');await s.op(ftp,'write',handle,body,0,body.length,0);await s.op(ftp,'close',handle);};
    s.homes = user => fs.readdirSync(path.join(root,'homes')).filter(name=>name.startsWith(user.userId+'_')).map(name=>path.join(root,'homes',name));
    s.generation = () => {const db=new (require('better-sqlite3'))(path.join(data,'identity.sqlite'),{readonly:true});try{return Number(db.prepare("SELECT value FROM meta WHERE key='generation'").get().value);}finally{db.close();}};
    t.after(async()=>{for(const client of s.clients)client.destroy();await stop(s.supervisor);await stop(s.web);fs.rmSync(base,{recursive:true,force:true});});
    try {
        await s.startWeb();await s.login();
        s.supervisor=run('../scripts/sftp-supervisor.js');
        await eventually(async()=>assert(await s.available(),'SFTP did not become available'));
    } catch(error) {error.message+=`\n${s.logs.slice(-3000)}`;throw error;}
    // A new account is usable after the next supervisor sweeps have provisioned it.
    // Refused sign-ins count against the address, so retry sparingly.
    s.first = async username => eventually(()=>s.connect(username),20000,500);
    return s;
}

test('a large message history does not slow SFTP, and SFTP does not rewrite it',{skip,timeout:180000},async t=>{
    const s=await stack(t,{seed:data=>{
        const {Storage}=require('./storage');const storage=new Storage(data),state={uploads:{},sessions:{},adminSessions:{}};storage.load(state);
        const now=Date.now();
        state.messages=Array.from({length:50000},(_,i)=>({id:`msg_${i}`,senderId:'user_1_0000000000000000',targetId:'public',targetType:'public',content:'x'.repeat(120),fileId:null,timestamp:now-i}));
        storage.save(state);storage.close();
    }});
    const alice=await s.account('alice');
    const {ftp}=await s.first('alice');
    await s.put(ftp,'file',Buffer.from('payload'));
    await sleep(1500);
    const before=s.generation(), times=[];
    for(let i=0;i<30;i++){const start=process.hrtime.bigint();await s.op(ftp,'stat','file');times.push(Number(process.hrtime.bigint()-start)/1e6);}
    await sleep(1500); // idle supervisor sweeps
    times.sort((a,b)=>a-b);
    t.diagnostic(`stat with 50000 messages: median ${times[15].toFixed(1)} ms, max ${times[29].toFixed(1)} ms`);
    assert(times[15]<150,`median ${times[15]} ms`);
    assert.equal(s.generation(),before,'SFTP requests and idle sweeps must not commit the chat database');
    const row=(await s.call('/api/admin/users',null,s.admin)).data.users.find(u=>u.userId===alice.userId);
    const db=new (require('better-sqlite3'))(path.join(s.data,'sftp-activity.sqlite'),{readonly:true});
    try{assert.equal(db.prepare('SELECT at FROM activity WHERE userId=?').get(alice.userId).at,row.lastActivityAt);}finally{db.close();}
    // Committed activity survives a website that dies without saving anything else.
    s.web.kill('SIGKILL');await new Promise(resolve=>s.web.once('exit',resolve));
    await s.startWeb();await s.login();
    const after=(await s.call('/api/admin/users',null,s.admin)).data.users.find(u=>u.userId===alice.userId);
    assert.equal(after.lastActivityAt,row.lastActivityAt);
});

test('a slow upload neither blocks the website nor stops SFTP',{skip,timeout:90000},async t=>{
    const s=await stack(t), alice=await s.account('alice');
    const {ftp}=await s.first('alice');
    await s.put(ftp,'file',Buffer.from('payload'));
    const body=crypto.randomBytes(200000), hash=crypto.createHash('sha256').update(body).digest('hex');
    const {uploadId}=(await s.call('/api/upload/init',{filename:'slow.bin',size:body.length,hash},alice.token)).data;
    const send = token => http.request(`${s.origin}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`,{method:'POST',
        headers:{'Content-Type':'application/octet-stream','Content-Length':body.length,...(token?{Authorization:`Bearer ${token}`}:{})}});
    const status = request => new Promise((resolve,reject)=>{request.on('response',res=>{res.resume();resolve(res.statusCode);});request.on('error',reject);});
    const anonymous=send(), refused=status(anonymous);anonymous.end(body);
    assert.equal(await refused,401);
    assert.deepEqual(fs.readdirSync(path.join(s.data,'temp_uploads',uploadId)),[]);
    const upload=send(alice.token), done=status(upload);
    upload.write(body.subarray(0,1000));
    for(let i=0;i<20;i++){await sleep(200);await s.op(ftp,'stat','file');}
    assert.equal((await s.call('/api/profile',null,alice.token)).status,200);
    assert(await s.available());
    const second=await s.connect('alice');await s.op(second.ftp,'stat','file');
    upload.end(body.subarray(1000));
    assert.equal(await done,200);
    assert.equal((await s.call('/api/upload/complete',{uploadId},alice.token)).status,200);
});

test('SFTP rides out a brief website stall and recovers by itself after a restart',{skip,timeout:120000},async t=>{
    const s=await stack(t);await s.account('alice');
    const first=await s.first('alice');
    await s.put(first.ftp,'file',Buffer.from('payload'));
    s.web.kill('SIGSTOP');await sleep(1200);s.web.kill('SIGCONT');
    await sleep(1500);
    assert.equal((await s.op(first.ftp,'stat','file')).size,7,'a short stall must not stop SFTP');
    await s.stopWeb();
    await sleep(4000);
    await assert.rejects(s.op(first.ftp,'stat','file'));
    for(let i=0;i<12;i++) await assert.rejects(s.connect('alice')); // an outage must not lock the address out
    await s.startWeb();await s.login();
    await eventually(async()=>assert(await s.available()));
    const again=await s.first('alice');
    assert.equal((await s.op(again.ftp,'stat','file')).size,7);
});

test('an unauthenticated flood neither writes nor disturbs signed-in SFTP',{skip,timeout:120000},async t=>{
    const s=await stack(t);await s.account('alice');
    const {ftp}=await s.first('alice');
    await s.put(ftp,'file',Buffer.from('payload'));
    await sleep(1500);
    const before=s.generation();
    let flooding=true;
    const flood=Array.from({length:12},async(_,worker)=>{for(let i=0;flooding && i<25;i++)await s.connect(`nobody${worker}_${i}`).then(()=>assert.fail('unknown user signed in'),()=>{});});
    for(let i=0;i<15;i++){await sleep(100);await s.op(ftp,'stat','file');}
    flooding=false;await Promise.all(flood);
    assert.equal(s.generation(),before,'unknown users must not cause a chat database write');
    assert(await s.available());
    const other=await s.connect('alice',{localAddress:'127.0.0.2'});
    assert.equal((await s.op(other.ftp,'stat','file')).size,7);
});

test('wrong or empty website data never deletes personal files; account deletion still does',{skip,timeout:180000},async t=>{
    const s=await stack(t), alice=await s.account('alice'), bob=await s.account('bobby');
    for(const [username,name] of [['alice','keep'],['bobby','gone']]) await s.put((await s.first(username)).ftp,name,Buffer.from('private bytes'));
    const [aliceHome]=s.homes(alice);
    await s.stopWeb();
    await s.startWeb({CHAT_DATA_DIR:path.join(s.base,'empty')});
    await sleep(6000);
    assert.equal(fs.readFileSync(path.join(aliceHome,'keep'),'utf8'),'private bytes');
    assert.equal(s.homes(alice).length+s.homes(bob).length,2);
    await assert.rejects(s.connect('alice'));
    assert.match(s.logs,/different installation/);
    await s.stopWeb();await s.startWeb();await s.login();
    await eventually(async()=>assert(await s.available()));
    const back=await s.first('alice');
    assert.equal((await s.op(back.ftp,'stat','keep')).size,13);
    const session=(await s.call('/api/login',{username:'bobby',password:PASSWORD})).data;
    const response=await fetch(`${s.origin}/api/account`,{method:'DELETE',headers:{Authorization:`Bearer ${session.token}`}});
    assert.equal(response.status,200);
    await eventually(()=>assert.equal(s.homes(bob).length,0));
    assert.equal(s.homes(alice).length,1);
});

test('SFTP opens only on approval; turning it off closes sessions and keeps the files',{skip,timeout:180000},async t=>{
    const s=await stack(t), alice=await s.account('alice',{approve:false}), bob=await s.account('bobby',{approve:false});
    // Refused sign-ins count against the address, so each refusal comes from its own.
    let address=1;
    const refused=async username=>assert.rejects(s.connect(username,{localAddress:`127.0.0.${++address}`}));
    await sleep(1500);
    await refused('alice');
    assert.deepEqual(fs.readdirSync(path.join(s.root,'homes')),[],'no personal home before approval');
    await s.access(alice,'approved');await s.access(bob,'approved');
    const own=async()=>(await s.call('/api/profile/sftp',null,alice.token)).data;
    // Never signed in: the supervisor sees no home directory, so all of it is free.
    await eventually(async()=>assert.equal((await own()).remainingBytes,5_000_000_000));
    const sessions=[await s.first('alice'),await s.first('bobby')];
    for(const {ftp} of sessions) await s.put(ftp,'keep',Buffer.from('private bytes'));
    const homes=[s.homes(alice),s.homes(bob)];
    assert.deepEqual(homes.map(list=>list.length),[1,1]);
    // Idle connections are closed by the supervisor. Turning every home off at once
    // is neither a removal nor a mass revocation to hold.
    const closed=sessions.map(({client})=>new Promise(resolve=>client.once('close',resolve)));
    await s.access(alice,'off');await s.access(bob,'off');
    await Promise.all(closed);
    await refused('alice');await refused('bobby');
    const kept=async()=>{
        await sleep(2000);
        assert.deepEqual([s.homes(alice),s.homes(bob)],homes);
        for(const [home] of homes) assert.equal(fs.readFileSync(path.join(home,'keep'),'utf8'),'private bytes');
        assert.doesNotMatch(s.logs,/Holding/);
    };
    await kept();
    // Still so after the website and the supervisor restart.
    await s.stopWeb();await s.startWeb();await s.login();
    await eventually(async()=>assert(await s.available()));
    await kept();
    await refused('alice');
    await s.access(alice,'approved');
    const again=await s.first('alice');
    assert.equal((await s.op(again.ftp,'stat','keep')).size,13);
    assert.deepEqual(s.homes(alice),homes[0]);
    // Deleting an account still purges its files, with access on or off.
    const token=(await s.call('/api/login',{username:'bobby',password:PASSWORD})).data.token;
    const response=await fetch(`${s.origin}/api/account`,{method:'DELETE',headers:{Authorization:`Bearer ${token}`}});
    assert.equal(response.status,200);
    await eventually(()=>assert.equal(s.homes(bob).length,0));
    assert.deepEqual(s.homes(alice),homes[0]);
});
