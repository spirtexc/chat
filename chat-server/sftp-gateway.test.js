'use strict';
// Real gateway process between a pipelining ssh2 client and in-memory fakes of the
// backend authority and the upstream SFTP engine. Needs no SFTPGo binary.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const {Client, Server, utils} = require('ssh2');
const sftp = require('./sftp');

const CHUNK = 32768;
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const listen = server => new Promise(resolve => server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const freePort = async () => {const probe=net.createServer();const port=await listen(probe);await new Promise(resolve=>probe.close(resolve));return port;};
const each = (count, work) => Promise.all(Array.from({length:count},(_,index)=>new Promise((resolve,reject)=>work(index,error=>error?reject(error):resolve()))));

async function harness(t) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sftp-gateway-'));
    const key=utils.generateKeyPairSync('ed25519').private;
    const hostKey=path.join(dir,'host');fs.writeFileSync(hostKey,key,{mode:0o600});
    const state={events:[],files:new Map(),beginDelay:0,denyAfter:Infinity,begins:0};
    const user={userId:'user_100_0000000000000001',username:'alice',registerDate:Date.now(),lastActivityAt:Date.now()};

    const backend=http.createServer((req,res)=>{
        let raw='';req.on('data',chunk=>raw+=chunk);
        req.on('end',async()=>{
            const action=req.url.split('/').at(-1), body=JSON.parse(raw);
            let result=null;
            if(action==='gateway-auth') result={home_dir:`/homes/${sftp.space(user)}`,upstreamPassword:'ticket'};
            if(action==='begin') {
                if(state.beginDelay){const wait=state.beginDelay;state.beginDelay=0;await sleep(wait);}
                const token=++state.begins<=state.denyAfter ? sftp.begin(user,60_000) : null;
                if(token){result={token};state.events.push('begin');}
            }
            if(action==='finish' && sftp.finish(user,body.token,body.success)){result={accepted:true};state.events.push('finish');}
            res.statusCode=result?200:403;res.end(JSON.stringify(result || {}));
        });
    });

    const {OPEN_MODE,STATUS_CODE}=utils.sftp;
    const upstreams=new Set();
    const upstream=new Server({hostKeys:[key]},connection=>{
        upstreams.add(connection);connection.setNoDelay(true);connection.on('error',()=>{});
        connection.on('authentication',context=>context.accept());
        connection.on('session',accept=>accept().on('sftp',acceptSFTP=>{
            const ftp=acceptSFTP();
            ftp.on('OPEN',(id,file,flags)=>{state.events.push('open');if(flags & OPEN_MODE.TRUNC || !state.files.has(file))state.files.set(file,Buffer.alloc(0));ftp.handle(id,Buffer.from(file));});
            ftp.on('WRITE',(id,handle,offset,data)=>{
                state.events.push('write');
                let file=state.files.get(handle.toString());
                const end=offset+data.length;
                if(end>file.length){const grown=Buffer.alloc(end);file.copy(grown);file=grown;state.files.set(handle.toString(),file);}
                data.copy(file,offset);ftp.status(id,STATUS_CODE.OK);
            });
            ftp.on('READ',(id,handle,offset,length)=>{state.events.push('read');const file=state.files.get(handle.toString());if(offset>=file.length)ftp.status(id,STATUS_CODE.EOF);else ftp.data(id,file.subarray(offset,offset+length));});
            ftp.on('CLOSE',id=>{state.events.push('close');ftp.status(id,STATUS_CODE.OK);});
            ftp.on('STAT',id=>{state.events.push('stat');ftp.attrs(id,{mode:0o100600,size:7,uid:0,gid:0,atime:0,mtime:0});});
        }));
    });

    const backendPort=await listen(backend), upstreamPort=await listen(upstream), port=await freePort();
    const config=path.join(dir,'gateway.json');
    fs.writeFileSync(config,JSON.stringify({backend:`http://127.0.0.1:${backendPort}`,secret:'a'.repeat(64),bind:'127.0.0.1',port,upstreamPort,hostKey,upstreamKey:utils.parseKey(key).getPublicSSH().toString('base64')}));
    const gateway=spawn(process.execPath,[path.join(__dirname,'../scripts/sftp-gateway.js'),config],{stdio:['ignore','inherit','inherit']});
    const client=new Client();
    t.after(async()=>{
        client.destroy();
        if(gateway.exitCode===null && gateway.signalCode===null){gateway.kill('SIGKILL');await new Promise(resolve=>gateway.once('exit',resolve));}
        for(const connection of upstreams)connection.end();
        upstream.close();backend.close();backend.closeAllConnections();
        fs.rmSync(dir,{recursive:true,force:true});
    });
    for(let attempt=0;;attempt++){
        try{await new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>{socket.destroy();resolve();});socket.on('error',reject);});break;}
        catch(error){if(attempt>100)throw error;await sleep(50);}
    }
    client.on('error',()=>{});
    await new Promise((resolve,reject)=>{client.once('ready',()=>{client.setNoDelay(true);resolve();});client.once('error',reject);client.connect({host:'127.0.0.1',port,username:'alice',password:'pass',readyTimeout:5000,hostVerifier:()=>true});});
    const ftp=await new Promise((resolve,reject)=>client.sftp((error,value)=>error?reject(error):resolve(value)));
    const call=(method,...args)=>new Promise((resolve,reject)=>ftp[method](...args,(error,value)=>error?reject(error):resolve(value)));
    return {state,client,ftp,call,dir,port};
}

// Every upstream request sits alone inside its own begin/finish admission, in order.
function assertSerialized(events) {
    assert.equal(events.length%3,0);
    for(let i=0;i<events.length;i+=3){
        assert.equal(events[i],'begin');assert.equal(events[i+2],'finish');
        assert(!['begin','finish'].includes(events[i+1]));
    }
}

test('large upload and download with hundreds of outstanding requests',{timeout:60000},async t=>{
    const {state,ftp,call}=await harness(t);
    const count=512, body=crypto.randomBytes(count*CHUNK); // 16 MiB
    const handle=await call('open','big','w');
    await each(count,(i,done)=>ftp.write(handle,body,i*CHUNK,CHUNK,i*CHUNK,done));
    await call('close',handle);
    assert(state.files.get('big').equals(body));

    const reader=await call('open','big','r');
    const received=Buffer.alloc(body.length);
    await each(count,(i,done)=>ftp.read(reader,received,i*CHUNK,CHUNK,i*CHUNK,done));
    await call('close',reader);
    assert(received.equals(body));
    assertSerialized(state.events);
});

test('many small pipelined requests exceed the packet mark without disconnecting',{timeout:60000},async t=>{
    const {state,ftp}=await harness(t);
    await each(1000,(i,done)=>ftp.stat(`file-${i}`,done));
    assert.equal(state.events.filter(event=>event==='stat').length,1000);
    assertSerialized(state.events);
});

test('a stalled authority stops the gateway reading instead of buffering the upload',{timeout:60000},async t=>{
    const {state,client,ftp,call}=await harness(t);
    const count=1024, body=Buffer.alloc(CHUNK,7); // 32 MiB outstanding
    const handle=await call('open','slow','w');
    const before=client._sock.bytesWritten;
    state.beginDelay=800;
    const writes=each(count,(i,done)=>ftp.write(handle,body,0,CHUNK,i*CHUNK,done));
    writes.catch(()=>{});
    await sleep(600);
    const sent=client._sock.bytesWritten-before;
    // Gateway queue (1 MiB) plus at most two 2 MiB SSH channel windows, with framing.
    assert(sent<6*1048576,`client was allowed to send ${sent} bytes`);
    await writes;
    assert.equal(state.files.get('slow').length,count*CHUNK);
});

// OpenSSH writes SFTP data before the subsystem reply arrives; ssh2 clients do not.
test('OpenSSH gets a reply to an early INIT and exits after its EOF',{timeout:30000,skip:process.platform==='win32' || !!spawnSync('ssh',['-V']).error},async t=>{
    const {dir,port}=await harness(t);
    const askpass=path.join(dir,'askpass');fs.writeFileSync(askpass,'#!/bin/sh\necho pass\n',{mode:0o700});
    const ssh=spawn('ssh',['-F','/dev/null','-p',String(port),'-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-s','alice@127.0.0.1','sftp'],
        {env:{...process.env,SSH_ASKPASS:askpass,SSH_ASKPASS_REQUIRE:'force'},stdio:['pipe','pipe','ignore']});
    t.after(()=>ssh.kill('SIGKILL'));
    ssh.stdin.write(Buffer.from([0,0,0,5,1,0,0,0,3])); // SSH_FXP_INIT, version 3
    const reply=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('no reply to INIT')),10000);
        ssh.stdout.once('data',data=>{clearTimeout(timer);resolve(data);});
    });
    assert.equal(reply[4],2); // SSH_FXP_VERSION
    ssh.stdin.end();
    const code=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('channel not closed after EOF')),10000);
        ssh.once('exit',value=>{clearTimeout(timer);resolve(value);});
    });
    assert.equal(code,0);
});

test('denied admission mid-upload closes the connection and forwards nothing further',{timeout:60000},async t=>{
    const {state,ftp,call}=await harness(t);
    const handle=await call('open','denied','w');
    state.denyAfter=10; // the open plus nine writes
    await assert.rejects(each(200,(i,done)=>ftp.write(handle,Buffer.alloc(CHUNK),0,CHUNK,i*CHUNK,done)));
    await sleep(200);
    assert.equal(state.events.filter(event=>event==='write').length,9);
});
