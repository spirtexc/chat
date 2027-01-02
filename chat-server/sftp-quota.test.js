'use strict';
// Real website, supervisor, gateway and SFTPGo: the approved quota must hold however
// uploads are arranged. Set SFTPGO_TEST_BINARY to run (Linux, unprivileged).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {Client} = require('ssh2');

const QUOTA = 1_000_000, CHUNK = 32768;
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const freePort = () => new Promise(resolve => {const probe=net.createServer();probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});});
async function eventually(work,ms=20000) {const until=Date.now()+ms;for(;;){try{return await work();}catch(error){if(Date.now()>until)throw error;await sleep(1000);}}}

test('real SFTPGo: parallel and unusual uploads cannot exceed the quota',{skip:!process.env.SFTPGO_TEST_BINARY || process.platform!=='linux',timeout:150000},async t=>{
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-quota-')), root=path.join(base,'personal');
    const webPort=await freePort(), sftpPort=await freePort(), controlPort=await freePort(), origin=`http://127.0.0.1:${webPort}`;
    const env={...process.env,CHAT_DATA_DIR:path.join(base,'web'),PORT:String(webPort),HOST:'127.0.0.1',ADMIN_USERNAME:'quota-admin',ADMIN_PASSWORD:'quota-admin-password',
        SFTP_ROOT:root,SFTP_SHARED_SECRET:'c'.repeat(64),SFTPGO_BINARY:process.env.SFTPGO_TEST_BINARY,SFTP_BACKEND_URL:origin,SFTP_PORT:String(sftpPort),SFTP_CONTROL_PORT:String(controlPort),SFTP_TEST_DEBUG:'1'};
    let web,supervisor,logs='';const clients=[];
    const run=file=>{const child=spawn(process.execPath,[file],{cwd:__dirname,env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);return child;};
    const stop=async child=>{if(child && child.exitCode===null && child.signalCode===null){const force=setTimeout(()=>child.kill('SIGKILL'),5000);child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));clearTimeout(force);}};
    t.after(async()=>{for(const client of clients)client.destroy();await stop(supervisor);await stop(web);fs.rmSync(base,{recursive:true,force:true});});
    const call=async(route,body,token)=>{const response=await fetch(origin+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});return {status:response.status,data:await response.json()};};
    const op=(ftp,method,...args)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(`${method} timed out`)),20000);ftp[method](...args,(error,value)=>{clearTimeout(timer);error?reject(error):resolve(value);});});

    web=run('server.js');await eventually(()=>call('/healthz'));
    const admin=(await call('/api/admin/login',{username:env.ADMIN_USERNAME,password:env.ADMIN_PASSWORD})).data.token;
    supervisor=run('../scripts/sftp-supervisor.js');
    const available=async()=>assert((await call('/api/admin/users',null,admin)).data.sftp.available,logs);
    await eventually(available);
    const users={};
    const account=async name=>{
        const invite=(await call('/api/admin/invites',{count:1},admin)).data.invites[0].code;
        users[name]=(await call('/api/login',{username:name,password:'sftp-pass-123',inviteCode:invite})).data;
        assert.equal((await call(`/api/admin/users/${users[name].userId}/sftp`,{access:'approved',quotaBytes:QUOTA},admin)).status,200);
        await sleep(1500); // the supervisor's next sweeps make the space managed
    };
    const connect=name=>eventually(()=>new Promise((resolve,reject)=>{const client=new Client();clients.push(client);client.on('error',reject);
        client.on('ready',()=>client.sftp((error,ftp)=>error?reject(error):resolve({client,ftp})));
        client.connect({host:'127.0.0.1',port:sftpPort,username:name,password:'sftp-pass-123',readyTimeout:5000,hostVerifier:()=>true});}));
    const write=async(ftp,handle,from,to)=>{const data=Buffer.alloc(CHUNK,1);for(let at=from;at<to;at+=CHUNK)await op(ftp,'write',handle,data,0,Math.min(CHUNK,to-at),at);};
    const put=async(ftp,name,size)=>{const handle=await op(ftp,'open',name,'w');try{await write(ftp,handle,0,size);}finally{await op(ftp,'close',handle);}};
    const home=name=>path.join(root,'homes',fs.readdirSync(path.join(root,'homes')).find(item=>item.startsWith(users[name].userId+'_')));
    const disk=name=>fs.readdirSync(home(name)).reduce((sum,file)=>sum+fs.statSync(path.join(home(name),file)).size,0);
    const clear=async ftp=>{for(const item of await op(ftp,'readdir','.'))await op(ftp,'unlink',item.filename);};
    const reported=(name,value)=>eventually(async()=>assert.equal((await call('/api/admin/users',null,admin)).data.users.find(row=>row.username===name).usedBytes,value));

    await account('alice');
    const connections=[];for(let i=0;i<4;i++)connections.push(await connect('alice'));
    const ftp=connections[0].ftp, other=connections[1].ftp;

    await t.test('twelve files at once, on one connection and on four',async t=>{
        for(const spread of [1,4]){
            const results=await Promise.allSettled(Array.from({length:12},(_,i)=>put(connections[i%spread].ftp,`${spread}-${i}`,900_000)));
            t.diagnostic(`${spread} connection(s): ${results.filter(item=>item.status==='fulfilled').length}/12 accepted, ${disk('alice')} bytes`);
            assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
            assert(disk('alice')<=QUOTA+CHUNK);
            await reported('alice',disk('alice'));
            await clear(ftp);
        }
        // Files that fit are all stored: waiting is not failing.
        await Promise.all(Array.from({length:12},(_,i)=>put(connections[i%4].ftp,`small-${i}`,50_000)));
        assert.equal(disk('alice'),600_000);await clear(ftp);
        await assert.rejects(put(ftp,'too-big',2_000_000));
        t.diagnostic(`one 2,000,000-byte upload left ${disk('alice')} bytes`);
        assert(disk('alice')<=QUOTA+CHUNK);await clear(ftp);
        // Make room under the four-connection limit for the next case.
        for(const extra of connections.slice(2))extra.client.end();
        await sleep(500);
    });

    await t.test('the next file sees what the last one stored, after CLOSE and after a disconnect',async()=>{
        for(const leave of [false,true]){
            const first=await connect('alice');
            const handle=await op(first.ftp,'open','first','w');await write(first.ftp,handle,0,600_000);
            const waiting=op(other,'open','second','w');
            if(leave)first.client.destroy();else await op(first.ftp,'close',handle);
            const next=await waiting;
            await assert.rejects(write(other,next,0,600_000),/space limit/);
            await op(other,'close',next).catch(()=>{});
            assert(disk('alice')<=QUOTA+CHUNK,`${disk('alice')} bytes`);
            await clear(ftp);first.client.destroy();
        }
    });

    await t.test('rename, delete, resize, holes and links cannot hide bytes',async()=>{
        const handle=await op(ftp,'open','active','w');await write(ftp,handle,0,200_000);
        await assert.rejects(op(other,'rename','active','moved'),/being uploaded/);
        await assert.rejects(op(other,'unlink','active'),/being uploaded/);
        await op(ftp,'close',handle);
        await assert.rejects(op(other,'setstat','active',{size:5_000_000}),/size is not supported/);
        const resumed=await op(ftp,'open','active','r+');
        await assert.rejects(op(ftp,'fsetstat',resumed,{size:5_000_000}),/size is not supported/);
        await assert.rejects(op(ftp,'write',resumed,Buffer.alloc(10),0,10,50_000_000),/past the end/);
        await write(ftp,resumed,200_000,300_000);await op(ftp,'close',resumed);
        await assert.rejects(op(ftp,'ext_openssh_hardlink','active','link'));
        await put(ftp,'replacement',100_000);await assert.rejects(op(ftp,'symlink','active','link'));
        await reported('alice',400_000);assert.equal(disk('alice'),400_000);
        await op(ftp,'unlink','replacement');await op(ftp,'rename','active','renamed');
        await reported('alice',300_000);await clear(ftp);
    });

    await t.test('a session ended by a quota change still has its partial file counted',async()=>{
        const session=await connect('alice'), handle=await op(session.ftp,'open','cut-off','w');
        await write(session.ftp,handle,0,600_000);
        const closed=new Promise(resolve=>session.client.once('close',resolve));
        assert.equal((await call(`/api/admin/users/${users.alice.userId}/policy`,{quotaBytes:QUOTA-1,neverExpires:false},admin)).status,200);
        await closed;
        const back=await connect('alice');
        await assert.rejects(put(back.ftp,'after-change',600_000),/space limit/);
        assert(disk('alice')<=QUOTA+CHUNK,`${disk('alice')} bytes`);
        await clear(back.ftp);
        assert.equal((await call(`/api/admin/users/${users.alice.userId}/policy`,{quotaBytes:QUOTA,neverExpires:false},admin)).status,200);
        await sleep(1500);back.client.end();
    });

    await t.test('a file being written when the services are killed is recounted',async()=>{
        const {ftp}=await connect('alice');
        const handle=await op(ftp,'open','killed','w');await write(ftp,handle,0,600_000);
        for(const pid of fs.readFileSync(`/proc/${supervisor.pid}/task/${supervisor.pid}/children`,'utf8').trim().split(' '))process.kill(Number(pid),'SIGKILL');
        await sleep(2000);await eventually(available);
        const back=await connect('alice');
        assert.equal(disk('alice'),600_000);
        await assert.rejects(put(back.ftp,'after-restart',600_000),/space limit/);
        assert(disk('alice')<=QUOTA+CHUNK,`${disk('alice')} bytes`);
    });
});
