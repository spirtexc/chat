#!/usr/bin/env node
'use strict';
// SSH transport and raw SFTP packet gateway. SFTPGo remains the filesystem/quota engine.
// Only acknowledged successful protocol operations refresh activity. No REST polling.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {Server, Client} = require('../chat-server/node_modules/ssh2');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
// Long enough to sit out a website request that keeps the backend's event loop busy;
// the backend still rejects a finish for an expired admission.
const call = async (action, body) => {
    const response = await fetch(`${config.backend}/internal/sftp/${action}`, {
        method:'POST', headers:{Authorization:`Bearer ${config.secret}`,'Content-Type':'application/json'},
        body:JSON.stringify(body), signal:AbortSignal.timeout(5000)
    });
    if (!response.ok) throw Object.assign(new Error('SFTP authority unavailable or denied'),{status:response.status});
    return response.json();
};
// Per-connection request queue high-water marks. Reaching either stops reading the
// channel (SSH window backpressure); it is not an error.
const QUEUE_BYTES = 1048576, QUEUE_PACKETS = 64;
// Admission limits. `limits` in the config overrides them (tests).
const limits = {connections:128, perAddress:16, perUser:4, authTimeoutMs:10_000, idleTimeoutMs:15*60_000,
    authFailures:10, authWindowMs:5*60_000, authPerAddress:4, authConcurrent:8,
    writeIdleMs:60_000, waitingPerUser:128, ...config.limits};
const count = (map,key,step) => {const next=(map.get(key)||0)+step;if(next>0)map.set(key,next);else map.delete(key);return next;};
const perAddress = new Map(), perUser = new Map(), authenticating = new Map(), failures = new Map();
let authActive = 0;
// Counts failures and attempts in flight, so a flood never reaches the backend.
function admitAuth(ip) {
    const now = Date.now();
    for (const [name,item] of failures) if (item.until <= now) failures.delete(name);
    if (authActive >= limits.authConcurrent || (authenticating.get(ip)||0) >= limits.authPerAddress ||
        (failures.get(ip)?.count||0) >= limits.authFailures || (!failures.has(ip) && failures.size >= 4096)) return false;
    authActive++; count(authenticating,ip,1); return true;
}
function authFailed(ip) {
    const item = failures.get(ip) || {count:0,until:Date.now()+limits.authWindowMs};
    item.count++; failures.set(ip,item);
}
// SFTPGo gives every open write handle the user's whole remaining quota, so each user
// (across all their connections) gets one write-capable open file at a time. Further
// write opens wait here, unanswered, until it is closed and SFTPGo has counted it.
const writers = new Map(); // space -> {holder, waiting, mutating}
const writerOf = space => writers.get(space) || writers.set(space,{holder:null,waiting:[],mutating:0}).get(space);
function grant(space) {
    const lock = writers.get(space);
    if (!lock || lock.holder || lock.mutating) return;
    const job = lock.waiting.shift();
    if (!job) return void writers.delete(space);
    lock.holder = job; job.lastWrite = Date.now(); job.deliver();
}
function release(space,job) {
    const lock = writers.get(space);
    if (lock?.holder !== job) return;
    lock.holder = null; grant(space);
}
// A holder that stops writing must not block the others. Alone it is left to the idle timeout.
setInterval(()=>{
    for (const {holder,waiting} of writers.values())
        if (holder && waiting.length && Date.now()-holder.lastWrite >= limits.writeIdleMs) holder.abort();
}, Math.min(1000,limits.writeIdleMs/4)).unref();
// How long SFTPGo gets to count a file whose session ended without a CLOSE reply.
const SETTLE_MS = 1000, PARKED_BYTES = 8192;
// Clients pipeline writes and may split them, so data can arrive slightly ahead of the end.
// A file can exceed what SFTPGo counted by at most this much (sparse, no disk used).
const HOLE_BYTES = 4*1048576;
const WRITE_FLAGS = 0x02|0x04|0x08|0x10; // WRITE, APPEND, CREAT, TRUNC
// Extensions that cannot add bytes. Anything else (hardlink, copy-data, ...) is refused.
const EXTENSIONS = ['posix-rename@openssh.com','statvfs@openssh.com','fstatvfs@openssh.com','fsync@openssh.com','limits@openssh.com'];
const delay = ms => new Promise(resolve => setTimeout(resolve,ms).unref());
const field = (buffer,offset) => {
    const end = offset+4+buffer.readUInt32BE(offset);
    if (end > buffer.length) throw new Error('Invalid SFTP field');
    return [buffer.subarray(offset+4,end),end];
};
// SFTPGo resolves client paths against '/'.
const clean = bytes => path.posix.resolve('/',bytes.toString('latin1'));
const uint32 = value => {const buffer=Buffer.alloc(4);buffer.writeUInt32BE(value);return buffer;};
const string = value => Buffer.concat([uint32(value.length),Buffer.from(value)]);
const message = (type,id,...parts) => {const body=Buffer.concat([Buffer.from([type]),uint32(id),...parts]);return Buffer.concat([uint32(body.length),body]);};
const status = (id,code,text) => message(101,id,uint32(code),string(text),string(''));
function version(packet) {
    if (packet.length<9 || packet[4]!==2) throw new Error('Invalid SFTP version');
    const parts=[packet.subarray(4,9)];
    for(let offset=9;offset<packet.length;){
        const [name,next]=field(packet,offset), [,end]=field(packet,next);
        if(EXTENSIONS.includes(name.toString()))parts.push(packet.subarray(offset,end));
        offset=end;
    }
    const body=Buffer.concat(parts);return Buffer.concat([uint32(body.length),body]);
}
const sockets = new Set(), timers = new WeakMap();
const server = new Server({hostKeys:[fs.readFileSync(config.hostKey)],ident:'Chat-SFTP-activity-gateway'}, (connection, info) => {
    connection.setNoDelay(true);
    sockets.add(connection);
    const socket = connection._sock;
    let upstream, identity, authenticated = false, authStarted = false, sessionOpened = false, closed = false, idle;
    // The SFTP session replaces these once it exists: an open upload is closed upstream first.
    let dispose = () => upstream?.destroy(), waiting = () => false;
    // A peer that ignores the disconnect must not keep its slot.
    const close = () => {if(closed)return;closed=true;dispose();connection.end();setTimeout(()=>socket.destroy(),1000).unref();};
    const active = () => idle?.refresh();
    // A connection that is only waiting for its turn to write is not idle.
    const expire = () => {if(waiting())idle=setTimeout(expire,limits.idleTimeoutMs);else close();};
    connection.on('error',close);
    connection.on('close',()=>{sockets.delete(connection);closed=true;dispose();clearTimeout(idle);});
    connection.on('authentication', context => {
        if (context.method !== 'password' || authenticated || authStarted) return context.reject(['password']);
        if ((perUser.get(context.username)||0) >= limits.perUser || !admitAuth(info.ip)) {context.reject(['password']);return close();}
        authStarted = true;
        const username = context.username;
        void (async()=>{
            let user;
            try { user = await call('gateway-auth',{username,password:context.password,protocol:'SSH',ip:info.ip}); }
            catch (error) { if(error.status===403)authFailed(info.ip); throw error; }
            finally { authActive--; count(authenticating,info.ip,-1); }
            if (closed || socket.destroyed || (perUser.get(username)||0) >= limits.perUser) throw new Error('Connection limit');
            count(perUser,username,1);socket.once('close',()=>count(perUser,username,-1));
            identity={username:context.username,space:path.basename(user.home_dir),version:user.authVersion};
            upstream = new Client();
            upstream.on('error',close);upstream.on('close',close);
            await new Promise((resolve,reject)=>{
                upstream.once('ready',resolve);upstream.once('error',reject);
                upstream.connect({host:'127.0.0.1',port:config.upstreamPort,username:user.username||context.username,password:user.upstreamPassword,
                    readyTimeout:1500,hostVerifier:key=>key.equals(Buffer.from(config.upstreamKey,'base64'))});
            });
            upstream.setNoDelay(true);authenticated=true;
            clearTimeout(timers.get(socket));idle=setTimeout(expire,limits.idleTimeoutMs);
            context.accept();
        })().catch(()=>{context.reject(['password']);close();});
    });
    connection.on('session',(accept,reject)=>{
        if (!authenticated || sessionOpened) return reject();
        sessionOpened=true;
        const session=accept();
        session.on('subsystem',(acceptSubsystem,rejectSubsystem,info)=>{
            if (info.name!=='sftp') return rejectSubsystem();
            // Accept at once: OpenSSH sends INIT without waiting for the reply, and ssh2
            // drops data for an unaccepted channel. Hold it unread until upstream is ready.
            const local=acceptSubsystem();
            local.pause();local.on('error',close);local.on('close',close);
            upstream.subsys('sftp',(error,remote)=>{
                if(error)return close();
                remote.on('error',close);remote.on('close',close);
                let queue=[], queued=0, input=Buffer.alloc(0), output=Buffer.alloc(0), busy=false, ended=false;
                let pending=null, settled=Promise.resolve(), upstreamGone=false, gone=false;
                const ready=[]; // write opens of this connection whose turn has come
                const space=identity.space;
                const held = () => {const job=writers.get(space)?.holder;return job?.session===ready ? job : null;};
                waiting = () => !!writers.get(space)?.waiting.some(job=>job.session===ready);
                const frame = (buffer, emit) => {
                    while(buffer.length>=4){
                        const size=buffer.readUInt32BE(0);
                        if(size<1 || size>262144)throw new Error('Invalid SFTP frame');
                        if(buffer.length<size+4)break;
                        emit(buffer.subarray(0,size+4));buffer=buffer.subarray(size+4);
                    }
                    return buffer;
                };
                const full = () => queued>=QUEUE_BYTES || queue.length>=QUEUE_PACKETS;
                const send = packet => new Promise((resolve,reject)=>local.write(packet,error=>error?reject(error):resolve()));
                // One request upstream at a time. onReply runs as soon as the reply arrives.
                const roundtrip = (packet,onReply) => {
                    const result=new Promise((resolve,reject)=>{
                        pending={reject,resolve:reply=>{
                            try{
                                if(packet[4]!==1 && (reply.length<9 || reply.readUInt32BE(5)!==packet.readUInt32BE(5)))throw new Error('SFTP response mismatch');
                                onReply?.(reply);resolve(reply);
                            }catch(error){reject(error);}
                        }};
                        remote.write(packet);
                    });
                    settled=result.catch(()=>{});
                    return result;
                };
                const handle = async (packet,granted) => {
                    const type=packet[4];
                    // Initialization is not user activity. Every other request requires admission.
                    if(type===1)return send(version(await roundtrip(packet)));
                    if(packet.length<9 || type<3 || type>20 && type!==200)throw new Error('Unsupported SFTP request');
                    const id=packet.readUInt32BE(5);
                    let open=granted, closing, paths;
                    if(type===3 && !open){
                        const [name,next]=field(packet,9), flags=packet.readUInt32BE(next);
                        if(flags & WRITE_FLAGS){
                            const lock=writerOf(space);
                            const job={session:ready,path:clean(name),truncate:!!(flags & 0x10),handle:null,base:0,received:0,lastWrite:Date.now(),abort:close};
                            if(!lock.holder && !lock.mutating && !lock.waiting.length)lock.holder=open=job;
                            else {
                                if(lock.waiting.length>=limits.waitingPerUser || packet.length>PARKED_BYTES)return send(status(id,4,'Too many uploads are waiting'));
                                // Parked outside the queue, without an admission, so the connection carries on.
                                job.packet=Buffer.from(packet);
                                job.deliver=()=>{ready.push(job);active();void pump().catch(close);};
                                lock.waiting.push(job);return;
                            }
                        }
                    } else if(type===4){
                        const [name]=field(packet,9);
                        if(held()?.handle?.equals(name))closing=held();
                    } else if(type===6){
                        const [name,next]=field(packet,9), offset=packet.readBigUInt64BE(next), [data]=field(packet,next+8), job=held();
                        if(!job?.handle?.equals(name))return send(status(id,4,'Not open for writing'));
                        // Keeps growth close to the bytes SFTPGo counts against the quota.
                        if(offset>BigInt(job.base+job.received+HOLE_BYTES))return send(status(id,4,'Writing past the end of a file is not supported'));
                        job.lastWrite=Date.now();job.received+=data.length;
                    } else if(type===9 || type===10){
                        const [,next]=field(packet,9);
                        if(packet.readUInt32BE(next) & 1)return send(status(id,3,'Changing a file size is not supported'));
                    } else if(type===13 || type===15){
                        paths=[clean(field(packet,9)[0])];
                    } else if(type===18){
                        const [from,next]=field(packet,9);paths=[clean(from),clean(field(packet,next)[0])];
                    } else if(type===200){
                        const [name,next]=field(packet,9), extension=name.toString();
                        if(!EXTENSIONS.includes(extension))return send(status(id,8,'Unsupported extension'));
                        if(extension==='posix-rename@openssh.com'){const [from,then]=field(packet,next);paths=[clean(from),clean(field(packet,then)[0])];}
                    }
                    const {token}=await call('begin',identity);
                    if(gone)return;
                    const finish = success => call('finish',{...identity,token,success});
                    let lock;
                    if(paths){
                        // SFTPGo miscounts a file that is renamed or removed while it is written.
                        const busyPath=writers.get(space)?.holder?.path;
                        if(busyPath && paths.some(name=>busyPath===name || busyPath.startsWith(name==='/'?name:`${name}/`))){await finish(false);return send(status(id,4,'The file is being uploaded'));}
                        lock=writerOf(space);lock.mutating++;
                    }
                    let reply;
                    try{
                        reply=await roundtrip(packet,answer=>{
                            if(open){if(answer[4]===102)open.handle=Buffer.from(field(answer,9)[0]);else release(space,open);}
                            if(closing)release(space,closing);
                            const writing=type===6 && held();
                            if(writing)writing.lastWrite=Date.now();
                        });
                    } finally {if(lock){lock.mutating--;grant(space);}}
                    const kind=reply[4];
                    await finish([102,103,104,105,201].includes(kind) || kind===101 && reply.length>=13 && reply.readUInt32BE(9)===0);
                    // An upload that keeps the old contents may continue from the current size.
                    if(open?.handle && !open.truncate && !gone){
                        const attrs=await roundtrip(message(8,id,string(open.handle)));
                        if(attrs[4]===105 && attrs.readUInt32BE(9) & 1)open.base=Number(attrs.readBigUInt64BE(13));
                    }
                    await send(reply);
                };
                const pump = async () => {
                    if(busy)return;
                    busy=true;
                    while(!gone){
                        const job=ready.shift();
                        let packet=job?.packet;
                        if(!packet){
                            packet=queue.shift();
                            if(!packet)break;
                            queued-=packet.length;
                            if(local.isPaused() && !full())local.resume();
                        }
                        await handle(packet,job);
                    }
                    busy=false;
                    // After client EOF, answer what is queued and then close, as sftp-server does.
                    // Uploads still waiting for their turn are given up: nothing more can be sent.
                    if(ended && !gone){
                        ended=false;
                        for(const job of withdraw())await send(status(job.packet.readUInt32BE(5),4,'Channel closed'));
                        local.exit(0);local.end();
                    }
                };
                const withdraw = () => {
                    const lock=writers.get(space);
                    if(!lock)return [];
                    const mine=lock.waiting.filter(job=>job.session===ready);
                    lock.waiting=lock.waiting.filter(job=>job.session!==ready);
                    grant(space);
                    return mine;
                };
                // Close an unfinished upload and wait for SFTPGo to count it before the next one starts.
                const teardown = async () => {
                    gone=true;withdraw();
                    await Promise.race([settled,delay(5000)]);
                    const job=held();
                    if(job){
                        let counted=false;
                        if(job.handle && !upstreamGone){
                            try{await Promise.race([roundtrip(message(4,0,string(job.handle))).then(()=>{counted=true;}),delay(5000)]);}catch{}
                        }
                        if(!counted)await delay(SETTLE_MS);
                        release(space,job);
                    }
                    upstream.destroy();
                };
                let disposing;
                dispose = () => {disposing ||= teardown().catch(()=>upstream.destroy());};
                if(closed)return dispose();
                local.on('data',chunk=>{
                    active();
                    try{
                        input=frame(Buffer.concat([input,chunk]),packet=>{
                            queued+=packet.length;queue.push(packet);
                        });
                        // The overshoot past a mark is at most the chunk just framed. ssh2 stops
                        // extending the client's window once the unread channel buffer is full.
                        if(full())local.pause();
                        void pump().catch(close);
                    }catch{close();}
                });
                remote.on('data',chunk=>{
                    active();
                    try{
                        output=frame(Buffer.concat([output,chunk]),packet=>{
                            if(!pending)throw new Error('Unexpected SFTP response');
                            const current=pending;pending=null;current.resolve(Buffer.from(packet));
                        });
                    }catch{close();}
                });
                remote.on('close',()=>{upstreamGone=true;pending?.reject(new Error('Upstream closed'));pending=null;});
                local.on('end',()=>{ended=true;void pump().catch(close);});
                local.resume();
            });
        });
    });
});
// Own listener, so limits apply before the SSH handshake and to silent sockets.
const listener = net.createServer(socket => {
    const address = socket.remoteAddress;
    let total = 0; for (const value of perAddress.values()) total += value;
    if (!address || total >= limits.connections || (perAddress.get(address)||0) >= limits.perAddress) return socket.destroy();
    count(perAddress,address,1);
    timers.set(socket,setTimeout(()=>socket.destroy(),limits.authTimeoutMs));
    socket.on('error',()=>{});
    socket.once('close',()=>{clearTimeout(timers.get(socket));count(perAddress,address,-1);});
    server.injectSocket(socket);
});
listener.on('error',()=>process.exit(1));
listener.listen(config.port,config.bind);
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{for(const socket of sockets)socket.end();listener.close(()=>process.exit());});
