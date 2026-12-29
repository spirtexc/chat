'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const net = require('node:net');
const sftp = require('./sftp');
const {Registry,configuration} = require('../scripts/sftp-supervisor');
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const id = n => `user_100_${String(n).padStart(16,'0')}_${String(n).padStart(32,'0')}`;
test('shared inactivity, never-expire, quota and isolation descriptors',()=>{
    const user={userId:'user_100_0000000000000001',username:'alice',registerDate:100,lastActivityAt:200};
    assert.equal(sftp.deadline(user,100),300);assert(sftp.expired(user,100,300));
    user.neverExpires=true;assert.equal(sftp.deadline(user,100),null);assert(!sftp.expired(user,100,10000));
    user.deletedAt=1;assert(sftp.expired(user,100,200));delete user.deletedAt;
    assert.equal(sftp.descriptor(user,'/personal',100).quota_size,5_000_000_000);
    assert(!sftp.descriptor(user,'/personal',100).permissions['/'].includes('create_symlinks'));
    for(const quotaBytes of [0,-1,1.5,Number.MAX_SAFE_INTEGER])assert.throws(()=>sftp.validatePolicy({quotaBytes,neverExpires:false}));
    assert.throws(()=>sftp.validatePolicy({quotaBytes:1,neverExpires:'yes'}));
    assert.equal(sftp.validatePolicy({quotaBytes:7,neverExpires:true}).sftpQuotaBytes,7);
});
test('protocol admission serializes successful activity with expiry; failures/replay cannot renew',()=>{
    const user={userId:'user_100_0000000000000009',username:'admission',registerDate:100,lastActivityAt:200};
    const token=sftp.begin(user,100,299);assert(token);
    assert(!sftp.expired(user,100,301));
    assert.equal(sftp.begin(user,100,301),null); // Cannot chain failed work across expiry.
    const reloaded=structuredClone(user); // Other rolled-back transactions may replace DB objects.
    assert(sftp.finish(reloaded,token,true,350));assert.equal(reloaded.lastActivityAt,350);
    assert(!sftp.finish(reloaded,token,true,351));assert(!sftp.expired(reloaded,100,449));
    const failure=sftp.begin(reloaded,100,449);assert(failure);
    assert(sftp.finish(reloaded,failure,false,451));assert.equal(reloaded.lastActivityAt,350);
    assert(sftp.expired(reloaded,100,451));
    const timeout=sftp.begin(reloaded,1000,500);assert(timeout);
    assert(sftp.expired(reloaded,100,2501));assert(!sftp.finish(reloaded,timeout,true,2501));
    reloaded.lastActivityAt=3000;const stale=sftp.begin(reloaded,100,3001);reloaded.sftpSpaceId='f'.repeat(32);
    assert(!sftp.finish(reloaded,stale,true,3002));assert.equal(reloaded.lastActivityAt,3000);
});
test('upstream one-use tickets reject real passwords, replay, expiry and wrong generation',()=>{
    const user={userId:'user_100_0000000000000011',username:'ticket'};
    assert(!sftp.redeem(user,'website-password',100));
    const good=sftp.ticket(user,100);assert(sftp.redeem(user,good,101));assert(!sftp.redeem(user,good,102));
    assert(!sftp.redeem(user,sftp.ticket(user,100),5101));
    const old=sftp.ticket(user,100);user.sftpSpaceId='e'.repeat(32);assert(!sftp.redeem(user,old,101));
});
test('personal-space ledger tombstones persist and cannot resurrect/purge live homes',()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-ledger-'));
    try{
        const registry=new Registry(root);const a={space:id(1),username:'alice',expiresAt:100};
        registry.observe([a]);fs.mkdirSync(registry.home(a.space));fs.writeFileSync(path.join(registry.home(a.space),'secret'),'private');
        assert.throws(()=>registry.purge(a.space));assert.deepEqual(registry.due(99),[]);
        assert.deepEqual(registry.due(100),[a.space]);registry.purge(a.space);
        const reopened=new Registry(root);reopened.observe([{...a,expiresAt:10000}]);assert(reopened.entries[a.space].revoked);assert(!fs.existsSync(reopened.home(a.space)));
        assert.throws(()=>reopened.home('../other'));assert.throws(()=>reopened.home('/tmp/other'));
        const outside=path.join(root,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'keep'),'yes');
        fs.mkdirSync(reopened.home(a.space));fs.symlinkSync(outside,path.join(reopened.home(a.space),'link'));reopened.purge(a.space);assert(fs.existsSync(path.join(outside,'keep')));
        fs.mkdirSync(reopened.home(a.space));fs.symlinkSync(outside,path.join(root,'bad')); // root links are not accepted as homes
        const b={space:id(2),username:'bob',expiresAt:100};reopened.observe([b]);assert.deepEqual(reopened.due(200,false),[a.space]);assert(!reopened.entries[b.space].revoked);
        fs.mkdirSync(reopened.home(b.space));fs.writeFileSync(path.join(reopened.home(b.space),'blocked'),'bytes');reopened.due(200);fs.chmodSync(reopened.home(b.space),0);
        if(process.getuid?.() !== 0)assert.throws(()=>reopened.purge(b.space));assert(reopened.entries[b.space].revoked);fs.chmodSync(reopened.home(b.space),0o700);reopened.purge(b.space);assert(!fs.existsSync(reopened.home(b.space)));
    }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('listener/config restricts protocols, hooks and network',()=>{
    const options={backend:'http://127.0.0.1:3000',secret:'a'.repeat(64),bind:'127.0.0.1',port:2022,controlPort:18080,root:'/tmp/private'};
    const config=configuration(options);assert.deepEqual(config.sftpd.enabled_ssh_commands,[]);assert.deepEqual(config.ftpd.bindings,[]);assert.deepEqual(config.webdavd.bindings,[]);
    assert.equal(config.http.headers[0].url,'http://127.0.0.1:3000/internal/sftp/auth');assert.equal(config.httpd.bindings[0].address,'127.0.0.1');
    for(const bind of ['0.0.0.0','::','8.8.8.8'])assert.throws(()=>configuration({...options,bind}));
    assert.throws(()=>sftp.readConfig({SFTP_ROOT:path.resolve(__dirname,'../data/private'),SFTP_SHARED_SECRET:'a'.repeat(64)},path.resolve(__dirname,'../data')));
});
async function port(){return new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});}
async function eventually(work,ms=6000){const until=Date.now()+ms;let error;while(Date.now()<until){try{return await work();}catch(e){error=e;await sleep(80);}}throw error;}
test('real SFTPGo protocol: own-home, quota, shared activity, expiry, restore and fail-closed outage',{skip:!process.env.SFTPGO_TEST_BINARY,timeout:150000},async t=>{
    const {Client}=require(process.env.SFTP_TEST_SSH2 || 'ssh2');
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'chat-sftp-protocol-')),data=path.join(base,'web'),root=path.join(base,'personal');
    const webPort=await port(),sftpPort=await port(),control=await port(),origin=`http://127.0.0.1:${webPort}`;
    const env={...process.env,CHAT_DATA_DIR:data,PORT:String(webPort),HOST:'127.0.0.1',ADMIN_USERNAME:'sftp-test-admin',ADMIN_PASSWORD:'sftp-test-password',SFTP_ROOT:root,SFTP_SHARED_SECRET:'a'.repeat(64),ACCOUNT_INACTIVITY_MS:'3500',LIFECYCLE_INTERVAL_MS:'100',SFTPGO_BINARY:process.env.SFTPGO_TEST_BINARY,SFTP_BACKEND_URL:origin,SFTP_PORT:String(sftpPort),SFTP_CONTROL_PORT:String(control),SFTP_TEST_DEBUG:'1'};
    let server,supervisor;const clients=[];let logs='';
    const run=(file,cwd)=>{const child=spawn(process.execPath,[file],{cwd,env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);return child;};
    const stop=async child=>{if(child && child.exitCode===null && child.signalCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}};
    const call=async(route,body,token)=>{const response=await fetch(origin+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(2000)});return {status:response.status,data:await response.json()};};
    const connect=(username,password='sftp-pass-123')=>new Promise((resolve,reject)=>{const client=new Client();client.once('error',reject);client.once('ready',()=>{clients.push(client);client.sftp((error,ftp)=>error?reject(error):resolve({client,ftp}));});client.connect({host:'127.0.0.1',port:sftpPort,username,password,readyTimeout:2000,hostVerifier:()=>true});});
    const op=(ftp,method,...args)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('SFTP request unavailable/timeout')),1800);ftp[method](...args,(error,value)=>{clearTimeout(timer);error?reject(error):resolve(value);});});
    const upload=(ftp,name,body)=>new Promise((resolve,reject)=>{const stream=ftp.createWriteStream(name);stream.on('error',reject);stream.on('close',resolve);stream.end(body);});
    try{
        server=run('server.js',__dirname);await eventually(()=>call('/healthz'));
        const admin=(await call('/api/admin/login',{username:env.ADMIN_USERNAME,password:env.ADMIN_PASSWORD})).data.token;
        const users={};
        for(const username of ['alice','bob']){const invite=(await call('/api/admin/invites',{count:1},admin)).data.invites[0].code;users[username]=(await call('/api/login',{username,password:'sftp-pass-123',inviteCode:invite})).data;assert(users[username].userId);assert.equal((await call(`/api/admin/users/${users[username].userId}/sftp`,{access:'approved'},admin)).status,200);assert.equal((await call(`/api/admin/users/${users[username].userId}/policy`,{quotaBytes:username==='alice'?64:5_000_000_000,neverExpires:true},admin)).status,200);}
        assert.equal((await call('/api/admin/users',null,users.alice.token)).status,401);
        assert.equal((await call(`/api/admin/users/${users.alice.userId}/policy`,{quotaBytes:0,neverExpires:true},admin)).status,400);
        supervisor=run('../scripts/sftp-supervisor.js',__dirname);
        await eventually(async()=>{const result=await call('/api/admin/users',null,admin);assert(result.data.sftp.available,logs);});
        const alice=await eventually(()=>connect('alice')),bob=await connect('bob');
        const upstream=JSON.parse(fs.readFileSync(path.join(root,'service','gateway.json'),'utf8')).upstreamPort;
        await assert.rejects(new Promise((resolve,reject)=>{const client=new Client();client.on('error',error=>{client.destroy();reject(error);});client.on('ready',()=>{client.destroy();resolve();});client.connect({host:'127.0.0.1',port:upstream,username:'alice',password:'sftp-pass-123',readyTimeout:2000,hostVerifier:()=>true});}));
        await upload(alice.ftp,'alice-private',Buffer.alloc(48,65));await upload(bob.ftp,'bob-private',Buffer.from('bob-secret'));
        assert.equal((await op(alice.ftp,'readdir','.')).some(f=>f.filename==='alice-private'),true);
        assert.deepEqual(await op(alice.ftp,'readFile','alice-private'),Buffer.alloc(48,65));
        const bulk=Buffer.alloc(262144,83);await upload(bob.ftp,'bulk-transfer',bulk);
        assert.deepEqual(await op(bob.ftp,'readFile','bulk-transfer'),bulk);await op(bob.ftp,'unlink','bulk-transfer');
        await assert.rejects(op(alice.ftp,'stat','../bob-private'));await assert.rejects(op(alice.ftp,'symlink','/','escape'));
        await new Promise(resolve=>alice.client.exec('id',error=>{assert(error);resolve();}));
        await assert.rejects(upload(alice.ftp,'too-large',Buffer.alloc(1024)));
        await assert.rejects(connect('alice','wrong-password'));
        await eventually(async()=>{const result=await call('/api/admin/users',null,admin);const row=result.data.users.find(u=>u.username==='alice');assert.equal(row.usedBytes,48);assert.equal(row.expiresAt,null);assert.equal(row.quotaBytes,64);assert(row.createdAt);});
        // Lowering below usage does not delete acknowledged bytes and disconnects old policy sessions.
        assert.equal((await call(`/api/admin/users/${users.bob.userId}/policy`,{quotaBytes:1,neverExpires:true},admin)).status,200);
        await sleep(800);const bobLimited=await connect('bob');assert.equal((await op(bobLimited.ftp,'stat','bob-private')).size,10);await assert.rejects(upload(bobLimited.ftp,'blocked-growth',Buffer.from('more')));
        assert.equal((await call(`/api/admin/users/${users.bob.userId}/policy`,{quotaBytes:5_000_000_000,neverExpires:true},admin)).status,200);
        assert.equal((await call(`/api/admin/users/${users.alice.userId}/policy`,{quotaBytes:64,neverExpires:false},admin)).status,200);
        const first=(await call('/api/admin/users',null,admin)).data.users.find(u=>u.username==='alice').expiresAt;
        await sleep(900);await op(alice.ftp,'stat','alice-private');
        await eventually(async()=>{const row=(await call('/api/admin/users',null,admin)).data.users.find(u=>u.username==='alice');assert(row.expiresAt>first);});
        // Idle existing connection cannot revive itself after the authoritative deadline.
        await sleep(4200);await assert.rejects(op(alice.ftp,'stat','alice-private'));
        await eventually(async()=>{assert.equal(fs.readdirSync(path.join(root,'homes')).some(name=>name.startsWith(users.alice.userId+'_')),false);});
        const bobPinned=await connect('bob');assert.equal((await op(bobPinned.ftp,'stat','bob-private')).size,10); // pinned outlives inactivity
        assert.equal((await call(`/api/admin/accounts/${users.alice.userId}/restore`,{},admin)).status,200);
        await sleep(700);const restored=await eventually(()=>connect('alice'));assert.equal((await op(restored.ftp,'readdir','.')).length,0);
        for(const paused of [false,true]) await t.test(`last-moment stat survives immediate disconnect${paused?' plus 900ms supervisor pause':''}`,async()=>{
            const username=paused?'boundarypause':'boundarydisconnect';
            const invite=(await call('/api/admin/invites',{count:1},admin)).data.invites[0].code;
            const user=(await call('/api/login',{username,password:'sftp-pass-123',inviteCode:invite})).data;
            assert.equal((await call(`/api/admin/users/${user.userId}/sftp`,{access:'approved'},admin)).status,200);
            const active=await eventually(()=>connect(username));
            await upload(active.ftp,'keep-private',Buffer.from('acknowledged bytes'));
            const previous=(await call('/api/admin/users',null,admin)).data.users.find(row=>row.username===username).expiresAt;
            await sleep(Math.max(0,previous-Date.now()-650));
            if(paused)supervisor.kill('SIGSTOP');
            try {
                await sleep(Math.max(0,previous-Date.now()-200));
                assert.equal((await op(active.ftp,'stat','keep-private')).size,18);
                active.client.destroy();
                await sleep(Math.max(0,previous-Date.now()+250));
            } finally {if(paused)supervisor.kill('SIGCONT');}
            const row=(await call('/api/admin/users',null,admin)).data.users.find(row=>row.username===username);
            assert(row && row.expiresAt>previous,'successful stat must durably move the shared deadline');
            const db=new (require('better-sqlite3'))(path.join(data,'sftp-activity.sqlite'),{readonly:true});
            try {assert.equal(db.prepare('SELECT at FROM activity WHERE userId=?').get(user.userId).at,row.lastActivityAt);} finally {db.close();}
            const homes=fs.readdirSync(path.join(root,'homes')).filter(name=>name.startsWith(user.userId+'_'));
            assert.equal(homes.length,1);assert.equal(fs.readFileSync(path.join(root,'homes',homes[0],'keep-private'),'utf8'),'acknowledged bytes');
            assert(!(await call('/api/admin/accounts',null,admin)).data.archived.some(row=>row.userId===user.userId));
            await sleep(Math.max(0,row.expiresAt-Date.now()+800));
            await eventually(()=>assert(!fs.readdirSync(path.join(root,'homes')).some(name=>name.startsWith(user.userId+'_'))));
        });
        // A wedged control plane is killed by the independent supervisor watchdog.
        if (process.platform === 'linux') {
            const guardianPid=Number(fs.readFileSync(`/proc/${supervisor.pid}/task/${supervisor.pid}/children`,'utf8').trim().split(' ')[0]);assert(guardianPid>0);
            const childPid=Number(fs.readFileSync(`/proc/${guardianPid}/task/${guardianPid}/children`,'utf8').trim().split(' ')[0]);assert(childPid>0);
            process.kill(childPid,'SIGSTOP');
            await eventually(async()=>{const row=(await call('/api/admin/users',null,admin)).data;assert.equal(row.sftp.available,false);assert(row.sftp.error);},5000);
            await assert.rejects(op(bobPinned.ftp,'stat','bob-private'));
            await eventually(async()=>assert((await call('/api/admin/users',null,admin)).data.sftp.available),15000);
        }
        const bobAfterControl=await eventually(()=>connect('bob'));
        assert.equal((await op(bobAfterControl.ftp,'stat','bob-private')).size,10);
        await t.test('turning access off refuses sign-in and keeps the files; approval shows them again',async()=>{
            const access=async value=>assert.equal((await call(`/api/admin/users/${users.bob.userId}/sftp`,{access:value},admin)).status,200);
            const bobHomes=()=>fs.readdirSync(path.join(root,'homes')).filter(name=>name.startsWith(users.bob.userId+'_'));
            const invite=(await call('/api/admin/invites',{count:1},admin)).data.invites[0].code;
            const carol=(await call('/api/login',{username:'carol',password:'sftp-pass-123',inviteCode:invite})).data;
            // Keep the unapproved account from expiring during the checks below.
            assert.equal((await call(`/api/admin/users/${carol.userId}/policy`,{quotaBytes:5_000_000_000,neverExpires:true},admin)).status,200);
            await sleep(1200);
            await assert.rejects(connect('carol'));
            assert.equal(fs.readdirSync(path.join(root,'homes')).some(name=>name.startsWith(carol.userId+'_')),false,'no home before approval');
            const [home]=bobHomes();
            // Real usage as SFTPGo tracks it, as the profile panel receives it.
            const own=async user=>(await call('/api/profile/sftp',null,user.token)).data;
            await eventually(async()=>{const info=await own(users.bob);assert.equal(info.usedBytes,10);assert.equal(info.remainingBytes,info.quotaBytes-10);});
            assert.equal((await call(`/api/admin/users/${carol.userId}/sftp`,{access:'approved'},admin)).status,200);
            await eventually(async()=>assert.equal((await own(carol)).usedBytes,0));
            const closed=new Promise(resolve=>bobAfterControl.client.once('close',resolve));
            await access('off');
            // SFTPGo disconnects the idle session when the supervisor disables the account.
            await Promise.race([closed,sleep(5000).then(()=>assert.fail('the open connection stayed'))]);
            await assert.rejects(connect('bob'));
            await sleep(2000);
            assert.deepEqual(bobHomes(),[home]);
            assert.equal(fs.readFileSync(path.join(root,'homes',home,'bob-private'),'utf8'),'bob-secret');
            await access('approved');
            const back=await eventually(()=>connect('bob'));
            assert.equal((await op(back.ftp,'readFile','bob-private')).toString(),'bob-secret');
            assert.deepEqual(bobHomes(),[home]);
        });
        const bobAgain=await eventually(()=>connect('bob'));
        // Linux parent-death SIGKILL closes even an abruptly killed supervisor's child.
        const ownedPid=Number(fs.readFileSync(`/proc/${supervisor.pid}/task/${supervisor.pid}/children`,'utf8').trim().split(' ')[0]);assert(ownedPid>0);
        supervisor.kill('SIGKILL');await new Promise(resolve=>supervisor.once('exit',resolve));
        await eventually(async()=>{if(fs.existsSync(`/proc/${ownedPid}/stat`))assert.equal(fs.readFileSync(`/proc/${ownedPid}/stat`,'utf8').split(' ')[2],'Z');});
        await assert.rejects(op(bobAgain.ftp,'stat','bob-private'));
        // Deliberate isolated recovery only after verifying the owned child is dead.
        fs.rmSync(path.join(root,'.supervisor-lock'),{recursive:true});supervisor=run('../scripts/sftp-supervisor.js',__dirname);
        await eventually(async()=>assert((await call('/api/admin/users',null,admin)).data.sftp.available));
        const bobAfterParentDeath=await eventually(()=>connect('bob'));assert.equal((await op(bobAfterParentDeath.ftp,'stat','bob-private')).size,10);
        // Independent guardian expires even while Node is suspended and backend is gone.
        supervisor.kill('SIGSTOP');
        await stop(server);server=null;
        await sleep(3500);
        await assert.rejects(op(bobAfterParentDeath.ftp,'stat','bob-private'));
        supervisor.kill('SIGCONT');
        await eventually(async()=>{await assert.rejects(op(bobAfterParentDeath.ftp,'stat','bob-private'));});
        await assert.rejects(connect('bob'));
        assert(fs.existsSync(path.join(root,'spaces.json')));
    }catch(error){error.message+=`\n${logs.slice(-5000)}\nService log: ${path.join(root,'service/service.log')}`;throw error;}
    finally{for(const client of clients)client.destroy();supervisor?.kill('SIGCONT');await stop(supervisor);await stop(server);if(!process.env.SFTP_KEEP_TEST_ROOT)fs.rmSync(base,{recursive:true,force:true});}
});
test('website ZIP backup/restore excludes actual personal bytes and preserves account metadata',t=>{
    const {Storage}=require('./storage'),{backup,restore}=require('./maintenance'),AdmZip=require('adm-zip');
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-backup-')),personal=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-personal-'));
    const storage=new Storage(path.join(root,'data'),{projectRoot:root}),state={sessions:{},adminSessions:{},uploads:{}};storage.load(state);
    t.after(()=>{storage.close();fs.rmSync(root,{recursive:true,force:true});fs.rmSync(personal,{recursive:true,force:true});});
    fs.writeFileSync(path.join(personal,'not-in-website-backup'),'PRIVATE-SFTP-CONTENT-NEVER-ARCHIVE');
    state.users.alice={userId:'user_100_0000000000000001',username:'alice',passwordHash:'test-fixture',registerDate:Date.now(),lastActivityAt:Date.now(),sftpSpaceId:'1'.repeat(32),sftpQuotaBytes:555,neverExpires:true};storage.save(state);
    storage.updateSettings({revision:0,backupRetentionCount:1},'test-admin');
    const result=backup(storage,state),archive=path.join(storage.view().backupResolvedDestination,result.name);
    const zip=new AdmZip(archive);assert(!zip.getEntries().some(entry=>entry.entryName.includes('personal')));
    for(const entry of zip.getEntries())assert(!entry.getData().includes(Buffer.from('PRIVATE-SFTP-CONTENT-NEVER-ARCHIVE')));
    const restored=path.join(root,'restored');restore(archive,restored);
    const reopened=new Storage(restored),copy={sessions:{},adminSessions:{},uploads:{}};try{reopened.load(copy);assert.equal(copy.users.alice.sftpQuotaBytes,555);assert.equal(copy.users.alice.neverExpires,true);assert.notEqual(copy.users.alice.sftpSpaceId,state.users.alice.sftpSpaceId);assert.match(copy.users.alice.sftpSpaceId,/^[a-f0-9]{32}$/);assert(!fs.existsSync(path.join(restored,'homes')));}finally{reopened.close();}
});
test('registry refuses another installation and holds mass revocation until confirmed',()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-hold-'));
    try{
        const registry=new Registry(root);
        const users=[1,2,3,4].map(n=>({space:id(n),userId:`user_${n}`,username:`u${n}`,expiresAt:null}));
        registry.verify('site-a',users);registry.observe(users);
        for(const user of users)fs.mkdirSync(registry.home(user.space));
        assert.throws(()=>registry.verify('site-b',[]),/different installation/);
        assert.throws(()=>new Registry(root).verify(undefined,users),/did not identify/);
        fs.rmSync(registry.identity);
        assert.throws(()=>new Registry(root).verify('site-b',[]),/shares no account/);
        // One account going away is ordinary deletion.
        registry.observe(users.slice(1));assert.deepEqual(registry.due(Date.now(),false),[id(1)]);registry.purge(id(1));
        // All the rest at once is held: access revoked, bytes kept, nothing reported.
        registry.observe([]);
        assert.deepEqual(registry.held(),[id(2),id(3),id(4)]);
        assert.deepEqual(registry.due(Date.now(),false),[id(1)]);assert.deepEqual(registry.revoked(),[id(1)]);
        registry.observe([]);assert.throws(()=>registry.purge(id(2)));
        // The right data restores a held space; a confirmed deletion stays deleted.
        registry.observe([users[0],users[1]]);
        assert(!registry.entries[id(2)].revoked);assert(registry.entries[id(1)].revoked);
        const code=registry.batch();
        fs.writeFileSync(path.join(root,'confirm-purge'),'wrong');registry.confirm();assert.equal(registry.held().length,2);
        fs.writeFileSync(path.join(root,'confirm-purge'),`${code}\n`);
        const reopened=new Registry(root);reopened.confirm();
        assert.deepEqual(reopened.held(),[]);assert.deepEqual(reopened.due(Date.now(),false),[id(1),id(3),id(4)]);
        assert(!fs.existsSync(path.join(root,'confirm-purge')));
    }finally{fs.rmSync(root,{recursive:true,force:true});}
});
