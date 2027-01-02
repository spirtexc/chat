'use strict';
// Test double for the SFTPGo binary, so the real supervisor, guardians and gateway
// can run without it: the few REST calls the supervisor makes and a minimal SFTP
// upstream that authenticates through the real external-auth hook. Not used in production.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {Server, utils} = require('ssh2');
const dir = process.argv[process.argv.indexOf('--config-dir') + 1];
const config = JSON.parse(fs.readFileSync(path.join(dir,'sftpgo.json'),'utf8'));
const users = new Map(), sessions = new Map();
let sessionId = 0;
const disconnect = username => { for (const session of sessions.values()) if (session.username === username) session.connection.end(); };

const api = config.httpd.bindings[0];
http.createServer((req,res)=>{
    let raw='';req.on('data',chunk=>raw+=chunk);req.on('end',()=>{
        const url = new URL(req.url,'http://local'), name = decodeURIComponent(url.pathname.split('/')[4] || '');
        let body = {};
        if (url.pathname.endsWith('/token')) body = {access_token:'token'};
        else if (url.pathname.endsWith('/connections')) body = [...sessions].map(([connection_id,{username}])=>({connection_id,username}));
        else if (url.pathname.includes('/connections/')) sessions.get(name)?.connection.end();
        else if (url.pathname.includes('/quotas/')) body = url.pathname.endsWith('/scans') ? [] : {}; // nothing to recount
        else if (req.method === 'PUT') { users.set(name,JSON.parse(raw)); if (url.searchParams.get('disconnect')) disconnect(name); }
        else if (req.method === 'DELETE') users.delete(name);
        else body = [...users.values()].slice(Number(url.searchParams.get('offset') || 0));
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));
    });
}).listen(api.port,api.address);

const {STATUS_CODE} = utils.sftp;
const hook = config.data_provider.external_auth_hook;
const sftpd = config.sftpd.bindings[0];
new Server({hostKeys:[fs.readFileSync(config.sftpd.host_keys[0])]},connection=>{
    let home;
    connection.on('error',()=>{});
    connection.on('authentication',context=>{
        if (context.method !== 'password') return context.reject(['password']);
        void (async()=>{
            const response = await fetch(hook,{method:'POST',headers:{Authorization:config.http.headers[0].value,'Content-Type':'application/json'},
                body:JSON.stringify({username:context.username,password:context.password,protocol:'SSH'})});
            if (!response.ok) return context.reject(['password']);
            const user = await response.json();
            users.set(user.username,{...user,used_quota_size:0});home = user.home_dir;
            fs.mkdirSync(home,{recursive:true,mode:0o700});
            const id = String(++sessionId);sessions.set(id,{username:user.username,connection});
            connection.on('close',()=>sessions.delete(id));context.accept();
        })().catch(()=>context.reject(['password']));
    });
    connection.on('session',accept=>accept().on('sftp',acceptSFTP=>{
        const ftp = acceptSFTP(), open = new Map();let next = 0;
        const local = name => path.join(home,path.basename(name));
        ftp.on('OPEN',(id,name)=>{const handle=String(++next);open.set(handle,fs.openSync(local(name),'a+'));ftp.handle(id,Buffer.from(handle));});
        ftp.on('WRITE',(id,handle,offset,data)=>{fs.writeSync(open.get(handle.toString()),data);ftp.status(id,STATUS_CODE.OK);});
        ftp.on('CLOSE',(id,handle)=>{fs.closeSync(open.get(handle.toString()));open.delete(handle.toString());ftp.status(id,STATUS_CODE.OK);});
        ftp.on('STAT',(id,name)=>{try{ftp.attrs(id,fs.statSync(local(name)));}catch{ftp.status(id,STATUS_CODE.NO_SUCH_FILE);}});
    }));
}).listen(sftpd.port,sftpd.address);
