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
    authFailures:10, authWindowMs:5*60_000, authPerAddress:4, authConcurrent:8, ...config.limits};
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
const sockets = new Set(), timers = new WeakMap();
const server = new Server({hostKeys:[fs.readFileSync(config.hostKey)],ident:'Chat-SFTP-activity-gateway'}, (connection, info) => {
    connection.setNoDelay(true);
    sockets.add(connection);
    const socket = connection._sock;
    let upstream, identity, authenticated = false, authStarted = false, sessionOpened = false, closed = false, idle;
    // A peer that ignores the disconnect must not keep its slot.
    const close = () => {if(closed)return;closed=true;upstream?.destroy();connection.end();setTimeout(()=>socket.destroy(),1000).unref();};
    const active = () => idle?.refresh();
    connection.on('error',close);
    connection.on('close',()=>{sockets.delete(connection);upstream?.destroy();clearTimeout(idle);});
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
            upstream.on('error',close);upstream.on('close',()=>connection.end());
            await new Promise((resolve,reject)=>{
                upstream.once('ready',resolve);upstream.once('error',reject);
                upstream.connect({host:'127.0.0.1',port:config.upstreamPort,username:user.username||context.username,password:user.upstreamPassword,
                    readyTimeout:1500,hostVerifier:key=>key.equals(Buffer.from(config.upstreamKey,'base64'))});
            });
            upstream.setNoDelay(true);authenticated=true;
            clearTimeout(timers.get(socket));idle=setTimeout(close,limits.idleTimeoutMs);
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
                let queue=[], queued=0, input=Buffer.alloc(0), output=Buffer.alloc(0), inflight=null, busy=false, ended=false;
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
                const pump = async () => {
                    if(busy)return;
                    // After client EOF, answer what is queued and then close, as sftp-server does.
                    if(!queue.length){if(ended){ended=false;local.exit(0);local.end();}return;}
                    busy=true;
                    const packet=queue.shift();queued-=packet.length;
                    if(local.isPaused() && !full())local.resume();
                    const type=packet[4];
                    // Initialization is not user activity. Every other request requires admission.
                    if(type===1){inflight={init:true};remote.write(packet);return;}
                    if(packet.length<9 || type<3 || type>20 && type!==200)throw new Error('Unsupported SFTP request');
                    const result=await call('begin',identity);
                    inflight={token:result.token,id:packet.readUInt32BE(5)};
                    remote.write(packet);
                };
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
                            if(!inflight)throw new Error('Unexpected SFTP response');
                            const current=inflight;inflight=null;
                            void (async()=>{
                                if(current.init){if(packet[4]!==2)throw new Error('Invalid SFTP version');}
                                else {
                                    if(packet.length<9 || packet.readUInt32BE(5)!==current.id)throw new Error('SFTP response mismatch');
                                    const type=packet[4];
                                    const success=[102,103,104,105,201].includes(type) || type===101 && packet.length>=13 && packet.readUInt32BE(9)===0;
                                    await call('finish',{...identity,token:current.token,success});
                                }
                                await new Promise((resolve,reject)=>local.write(packet,error=>error?reject(error):resolve()));
                                busy=false;await pump();
                            })().catch(close);
                        });
                    }catch{close();}
                });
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
