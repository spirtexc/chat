'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const Database=require('better-sqlite3');
const {io}=require('socket.io-client');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-persistence-'));let child;let exited;let base;const sockets=[];
    const env={...process.env,HOST:'127.0.0.1',CHAT_DATA_DIR:root,ADMIN_USERNAME:'storage_admin',ADMIN_PASSWORD:'synthetic-storage-password',CORS_ORIGINS:'http://allowed.example',LIFECYCLE_INTERVAL_MS:'60000'};
    async function start(){const port=await freePort();base=`http://127.0.0.1:${port}`;child=spawn(process.execPath,['server.js'],{cwd:__dirname,env:{...env,PORT:String(port)},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);exited=new Promise(r=>child.once('exit',r));for(let n=0;n<150;n++){if(child.exitCode!==null)throw Error(output);try{if((await fetch(base+'/healthz')).ok)return;}catch{}await delay(20);}throw Error('Startup timeout '+output);}
    async function stop(signal='SIGTERM'){for(const socket of sockets)socket.disconnect();if(child&&child.exitCode===null){child.kill(signal);await exited;}}
    async function request(route,session,body,method){const response=await fetch(base+route,{method:method||(body===undefined?'GET':'POST'),headers:{...(session?{Authorization:`Bearer ${session.token}`} : {}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {response,data:response.status===204?null:await response.json()};}
    async function admin(){const {response,data}=await request('/api/admin/login',null,{username:env.ADMIN_USERNAME,password:env.ADMIN_PASSWORD});assert.equal(response.status,200);return data;}
    async function invite(a){const {data,response}=await request('/api/admin/invites',a,{count:1});assert.equal(response.status,200);return data.invites[0].code;}
    async function login(username,code){return request('/api/login',null,{username,password:'synthetic-user-password',inviteCode:code});}
    async function user(a,name){const {data,response}=await login(name,await invite(a));assert.equal(response.status,200);return data;}
    async function connect(session){const socket=io(base,{auth:{token:session.token},transports:['websocket'],reconnection:false});sockets.push(socket);await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});return socket;}
    const send=(socket,session,content,targetId='public',targetType='public',fileId=null)=>new Promise(resolve=>socket.timeout(3000).emit('message:send',{senderId:session.userId,targetId,targetType,content,fileId},(error,result)=>{assert.ifError(error);resolve(result);}));
    function sql(schema,query){const db=new Database(path.join(root,schema+'.sqlite'));try{return db.exec(query);}finally{db.close();}}
    t.after(async()=>{await stop();fs.rmSync(root,{recursive:true,force:true});});await start();return {root,start,stop,request,admin,invite,login,user,connect,send,sql,get base(){return base;}};
}

test('SIGKILL preserves acknowledged identities, memberships, DM state, attachment bytes and missing status; old sessions fail',async t=>{
    const f=await fixture(t);let admin=await f.admin();let alice=await f.user(admin,'persist_alice');let bob=await f.user(admin,'persist_bob');const socket=await f.connect(alice);
    const group=(await f.request('/api/groups',alice,{name:'Persistent group'})).data;assert.equal((await f.request(`/api/groups/${group.id}/members`,alice,{inputId:bob.username})).response.status,200);
    assert.equal((await f.send(socket,alice,'persistent public')).ok,true);assert.equal((await f.send(socket,alice,'persistent dm',bob.userId,'private')).ok,true);assert.equal((await f.request(`/api/dm-requests/${alice.userId}/accept`,bob,{})).data.status,'accepted');
    const bytes=Buffer.from('persistent attachment');const init=(await f.request('/api/upload/init',alice,{filename:'portable.txt',size:bytes.length,hash:crypto.createHash('sha256').update(bytes).digest('hex')})).data;
    assert.equal((await fetch(f.base+`/api/upload/chunk?uploadId=${init.uploadId}&chunkIndex=0`,{method:'POST',headers:{Authorization:`Bearer ${alice.token}`},body:bytes})).status,200);
    const file=(await f.request('/api/upload/complete',alice,{uploadId:init.uploadId})).data;assert(file.fileId);assert.equal((await f.send(socket,alice,'attachment','public','public',file.fileId)).ok,true);
    let view=(await f.request('/api/admin/storage',admin)).data;assert.equal((await f.request('/api/admin/storage',admin,{revision:view.settings.revision,backupDestination:'owner-choice',backupRetentionCount:3})).response.status,200);
    const oldAlice=alice,oldAdmin=admin;await f.stop('SIGKILL');await f.start();assert.equal((await f.request('/api/chats',oldAlice)).response.status,401);assert.equal((await f.request('/api/admin/storage',oldAdmin)).response.status,401);
    admin=await f.admin();alice=(await f.login('persist_alice')).data;bob=(await f.login('persist_bob')).data;
    assert.equal(alice.userId,oldAlice.userId);assert.equal((await f.request('/api/chats',bob)).data.groups[0].id,group.id);assert.equal((await f.request(`/api/messages?targetType=private&targetId=${bob.userId}`,alice)).data[0].content,'persistent dm');
    const downloaded=await fetch(f.base+'/api/files/'+file.fileId,{headers:{Authorization:`Bearer ${alice.token}`}});assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),bytes);
    view=(await f.request('/api/admin/storage',admin)).data;assert.equal(view.settings.backupDestination,'owner-choice');
    fs.unlinkSync(path.join(f.root,'uploads',file.fileId+'.txt'));assert.equal((await f.request('/api/files/'+file.fileId,alice)).response.status,410);
    await f.stop('SIGKILL');await f.start();alice=(await f.login('persist_alice')).data;
    const history=(await f.request('/api/messages?targetType=public&targetId=public',alice)).data;assert.equal(history.find(x=>x.fileId===file.fileId).fileMissing,true);assert.equal((await f.request('/api/files/'+file.fileId,alice)).response.status,410);
});

test('storage API denies users/anonymous, validates policy, detects stale updates and rolls back failed audited writes',async t=>{
    const f=await fixture(t);const admin=await f.admin();const alice=await f.user(admin,'policy_alice');
    for(const who of [null,alice])for(const method of ['GET','POST'])assert.equal((await f.request('/api/admin/storage',who,method==='POST'?{revision:0}:undefined,method)).response.status,401);
    for(const body of [{revision:0,backupDestination:'../escape'},{revision:0,backupRetentionCount:'2'},{revision:0,cleanupIntervalDays:0},{revision:0,messageRetentionMonths:121}])assert.equal((await f.request('/api/admin/storage',admin,body)).response.status,400);
    assert.equal((await f.request('/api/admin/storage',admin,{revision:0,backupIntervalDays:5})).response.status,200);assert.equal((await f.request('/api/admin/storage',admin,{revision:0,backupIntervalDays:4})).response.status,409);
    f.sql('identity',"CREATE TRIGGER fail_policy BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await f.request('/api/admin/storage',admin,{revision:1,backupIntervalDays:4})).response.status,503);
    assert.equal((await f.request('/api/admin/storage',admin)).data.settings.backupIntervalDays,5);f.sql('identity','DROP TRIGGER fail_policy');
});

test('failed invitation redemption, message, deletion and file completion never acknowledge or leave half durable state',async t=>{
    const f=await fixture(t);let admin=await f.admin();const code=await f.invite(admin);
    f.sql('chat',"CREATE TRIGGER fail_group BEFORE INSERT ON records WHEN NEW.collection='groups' BEGIN SELECT RAISE(ABORT,'injected'); END");
    // New users currently do not auto-create groups; inject at identity users instead.
    f.sql('identity',"CREATE TRIGGER fail_user BEFORE INSERT ON records WHEN NEW.collection='users' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await f.login('rollback_alice',code)).response.status,503);await f.stop();f.sql('identity','DROP TRIGGER fail_user');f.sql('chat','DROP TRIGGER fail_group');await f.start();admin=await f.admin();let alice=(await f.login('rollback_alice',code)).data;assert(alice.token);
    let socket=await f.connect(alice);let events=0;socket.on('message:new',()=>events++);f.sql('chat',"CREATE TRIGGER fail_message BEFORE INSERT ON records WHEN NEW.collection='messages' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await f.send(socket,alice,'failed send')).ok,false);await delay(50);assert.equal(events,0);assert.equal((await f.request('/api/messages?targetType=public&targetId=public',alice)).response.status,503);
    assert.equal((await f.request('/api/groups',alice,{name:'must not persist'})).response.status,503);
    await f.stop();f.sql('chat','DROP TRIGGER fail_message');await f.start();admin=await f.admin();alice=(await f.login('rollback_alice')).data;
    assert.deepEqual((await f.request('/api/messages?targetType=public&targetId=public',alice)).data,[]);
    const group=(await f.request('/api/groups',alice,{name:'rollback group'})).data;
    f.sql('chat',"CREATE TRIGGER fail_delete BEFORE INSERT ON records WHEN NEW.collection='groups' BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.equal((await f.request('/api/account',alice,undefined,'DELETE')).response.status,503);await f.stop();f.sql('chat','DROP TRIGGER fail_delete');await f.start();admin=await f.admin();alice=(await f.login('rollback_alice')).data;assert(alice.token);assert.equal((await f.request('/api/chats',alice)).data.groups[0].id,group.id);
    const bytes=Buffer.from('rollback-file');const init=(await f.request('/api/upload/init',alice,{filename:'failed.txt',size:bytes.length,hash:crypto.createHash('sha256').update(bytes).digest('hex')})).data;
    await fetch(f.base+`/api/upload/chunk?uploadId=${init.uploadId}&chunkIndex=0`,{method:'POST',headers:{Authorization:`Bearer ${alice.token}`},body:bytes});
    f.sql('chat',"CREATE TRIGGER fail_file BEFORE INSERT ON records WHEN NEW.collection='files' BEGIN SELECT RAISE(ABORT,'injected'); END");assert.equal((await f.request('/api/upload/complete',alice,{uploadId:init.uploadId})).response.status,503);
    assert(fs.existsSync(path.join(f.root,'temp_uploads',init.uploadId,'chunk_0')));await f.stop();f.sql('chat','DROP TRIGGER fail_file');const db=new Database(path.join(f.root,'chat.sqlite'));assert.equal(db.prepare("SELECT count(*) AS n FROM records WHERE collection='files'").get().n,0);db.close();
});

test('durable pending account archive retry survives process kill without restoring access',async t=>{
    const f=await fixture(t);const admin=await f.admin();const alice=await f.user(admin,'pending_alice');const archive=path.join(f.root,'archive/accounts',alice.userId+'.json');fs.mkdirSync(archive);
    assert.equal((await f.request('/api/account',alice,undefined,'DELETE')).response.status,200);await f.stop('SIGKILL');fs.rmdirSync(archive);await f.start();const nextAdmin=await f.admin();assert.equal((await f.request('/api/chats',alice)).response.status,401);
    for(let i=0;i<40&&!fs.existsSync(archive);i++)await delay(25);assert(fs.existsSync(archive));const accounts=(await f.request('/api/admin/accounts',nextAdmin)).data.archived;assert(accounts.some(x=>x.userId===alice.userId));assert.equal((await f.login('pending_alice')).response.status,400);
    const bob=await f.user(nextAdmin,'pending_bob');const blocked=path.join(f.root,'archive/accounts',bob.userId+'.json');fs.mkdirSync(blocked);assert.equal((await f.request('/api/account',bob,undefined,'DELETE')).response.status,200);assert.equal((await f.request('/api/admin/accounts/'+bob.userId+'/restore',nextAdmin,{})).response.status,200);assert.equal((await f.login('pending_bob')).data.userId,bob.userId);
});

test('aborting an in-flight upload rolls back only that request and does not poison later authenticated operations',async t=>{
    const f=await fixture(t);const admin=await f.admin();const alice=await f.user(admin,'abort_alice');const bytes=Buffer.alloc(1024*1024,0x61);const init=(await f.request('/api/upload/init',alice,{filename:'aborted.bin',size:bytes.length,hash:crypto.createHash('sha256').update(bytes).digest('hex')})).data;
    const http=require('node:http');const req=http.request(f.base+`/api/upload/chunk?uploadId=${init.uploadId}&chunkIndex=0`,{method:'POST',headers:{Authorization:`Bearer ${alice.token}`,'Content-Length':String(bytes.length)}});req.on('error',()=>{});req.write(bytes.subarray(0,1000));await delay(40);req.destroy();await delay(100);
    assert.equal((await f.request('/api/chats',alice)).response.status,200);assert.equal((await f.request('/api/upload/complete',alice,{uploadId:init.uploadId})).response.status,400);
    assert.equal((await f.request('/api/groups',alice,{name:'after abort'})).response.status,200);
});
