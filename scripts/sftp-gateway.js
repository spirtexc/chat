#!/usr/bin/env node
'use strict';
// SSH transport and raw SFTP packet gateway. SFTPGo remains the filesystem/quota engine.
// Only acknowledged successful protocol operations refresh activity. No REST polling.
const fs = require('node:fs');
const path = require('node:path');
const {Server, Client} = require('../chat-server/node_modules/ssh2');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const call = async (action, body) => {
    const response = await fetch(`${config.backend}/internal/sftp/${action}`, {
        method:'POST', headers:{Authorization:`Bearer ${config.secret}`,'Content-Type':'application/json'},
        body:JSON.stringify(body), signal:AbortSignal.timeout(1200)
    });
    if (!response.ok) throw new Error('SFTP authority unavailable or denied');
    return response.json();
};
// Per-connection request queue high-water marks. Reaching either stops reading the
// channel (SSH window backpressure); it is not an error.
const QUEUE_BYTES = 1048576, QUEUE_PACKETS = 64;
const sockets = new Set();
const server = new Server({hostKeys:[fs.readFileSync(config.hostKey)],ident:'Chat-SFTP-activity-gateway'}, (connection, info) => {
    connection.setNoDelay(true);
    sockets.add(connection);
    let upstream, identity, authenticated = false, sessionOpened = false, closed = false;
    const close = () => {if(closed)return;closed=true;upstream?.destroy();connection.end();};
    connection.on('error',close);
    connection.on('close',()=>{sockets.delete(connection);upstream?.destroy();});
    connection.on('authentication', context => {
        if (context.method !== 'password' || authenticated || upstream) return context.reject(['password']);
        void (async()=>{
            const user = await call('gateway-auth',{username:context.username,password:context.password,protocol:'SSH',ip:info.ip});
            identity={username:context.username,space:path.basename(user.home_dir),version:user.authVersion};
            upstream = new Client();
            upstream.on('error',close);upstream.on('close',()=>connection.end());
            await new Promise((resolve,reject)=>{
                upstream.once('ready',resolve);upstream.once('error',reject);
                upstream.connect({host:'127.0.0.1',port:config.upstreamPort,username:user.username||context.username,password:user.upstreamPassword,
                    readyTimeout:1500,hostVerifier:key=>key.equals(Buffer.from(config.upstreamKey,'base64'))});
            });
            upstream.setNoDelay(true);authenticated=true;context.accept();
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
server.maxConnections=128;
server.on('error',()=>process.exit(1));
server.listen(config.port,config.bind);
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{for(const socket of sockets)socket.end();server.close(()=>process.exit());});
