#!/usr/bin/env node
'use strict';
// Explicit operator entry point. Never run SFTPGo independently of this fail-closed supervisor.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const net = require('node:net');
const {utils} = require('../chat-server/node_modules/ssh2');
const {assertNoSymlinks, syncFile} = require('../chat-server/storage');
const SPACE = /^user_[0-9]+_[a-f0-9]{16}_[a-f0-9]{32}$/;
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
function atomic(file,value) {
    const temp = `${file}.tmp`; fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600}); syncFile(temp); fs.renameSync(temp,file); syncFile(path.dirname(file));
}
const LEASE_MS = 2500;
class InstallationMismatch extends Error {}
// Losing several homes at once looks like wrong website data rather than account expiry.
const massRevocation = (lost, homes) => lost >= 10 || (lost >= 3 && lost * 2 > homes) || (lost >= 2 && lost === homes);
class Registry {
    constructor(root) {
        this.root = root; assertNoSymlinks(root); fs.mkdirSync(path.join(root,'homes'),{recursive:true,mode:0o700});
        this.file = path.join(root,'spaces.json'); assertNoSymlinks(this.file);
        // Corrupt ledger is fatal. Never silently reset revocation history.
        this.entries = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file,'utf8')) : {};
        if (!this.entries || Array.isArray(this.entries) || typeof this.entries !== 'object') throw new Error('Invalid personal-space registry');
        for (const key of Object.keys(this.entries)) if (!SPACE.test(key)) throw new Error('Invalid personal-space ID');
        for (const entry of fs.readdirSync(path.join(root,'homes'))) if (!this.entries[entry]) throw new Error('Unregistered personal space; preserve bytes and recover registry');
        // Separate file: spaces.json holds only space entries.
        this.identity = path.join(root,'installation.json'); assertNoSymlinks(this.identity);
        this.installation = fs.existsSync(this.identity) ? JSON.parse(fs.readFileSync(this.identity,'utf8')).id : null;
        if (this.installation !== null && typeof this.installation !== 'string') throw new Error('Invalid installation record');
    }
    // Must pass before any inventory may revoke or purge anything.
    verify(installation, users) {
        if (typeof installation !== 'string' || !installation) throw new InstallationMismatch('Website did not identify its data');
        if (this.installation === installation) return;
        if (this.installation) throw new InstallationMismatch('Website data belongs to a different installation');
        const active = Object.values(this.entries).filter(entry => !entry.revoked);
        if (active.length && !users.some(user => active.some(entry => entry.userId === user.userId))) throw new InstallationMismatch('Website data shares no account with this personal-space registry');
        atomic(this.identity,{id:installation}); this.installation = installation;
    }
    // Unchanged state is not rewritten, so idle sweeps touch no disk.
    save() { const text = JSON.stringify(this.entries); if (text === this.saved) return; atomic(this.file,this.entries); this.saved = text; }
    home(id) { if (!SPACE.test(id)) throw new Error('Invalid personal-space ID'); return path.join(this.root,'homes',id); }
    observe(users) {
        const active = new Set(users.map(user => user.space));
        const hasHome = id => fs.existsSync(this.home(id));
        const live = Object.entries(this.entries).filter(([,entry]) => !entry.revoked);
        const lost = live.filter(([id]) => !active.has(id));
        const hold = massRevocation(lost.filter(([id]) => hasHome(id)).length, live.filter(([id]) => hasHome(id)).length);
        for (const [id,entry] of lost) { entry.revoked = true; if (hold && hasHome(id)) entry.held = true; }
        // An unconfirmed hold is reversible: the right data brings the space back.
        for (const id of active) if (this.entries[id]?.held) { this.entries[id].revoked = false; delete this.entries[id].held; }
        for (const user of users) {
            this.home(user.space);
            if (this.entries[user.space]?.revoked) continue;
            this.entries[user.space] = {...user,revoked:false};
        }
        this.save();
    }
    due(now = Date.now(), authoritative = true) {
        const result = [];
        for (const [id,entry] of Object.entries(this.entries)) if (!entry.held && (entry.revoked || (authoritative && entry.expiresAt !== null && entry.expiresAt <= now))) { entry.revoked = true; result.push(id); }
        if (result.length) this.save();
        return result;
    }
    purge(id) {
        if (!this.entries[id]?.revoked || this.entries[id].held) throw new Error('Cannot purge active or held space');
        const home = this.home(id); assertNoSymlinks(path.dirname(home));
        // rm does not traverse interior symlinks; users cannot create them via granted permissions.
        if (fs.existsSync(home) && fs.lstatSync(home).isSymbolicLink()) throw new Error('Unsafe personal-space root');
        fs.rmSync(home,{recursive:true,force:true}); syncFile(path.dirname(home));
        this.entries[id].purgedAt = Date.now(); delete this.entries[id].purgeError; this.save();
    }
    // Held spaces are not reported: the website would otherwise replace them for good.
    revoked() { return Object.keys(this.entries).filter(id => this.entries[id].revoked && !this.entries[id].held); }
    held() { return Object.keys(this.entries).filter(id => this.entries[id].held).sort(); }
    batch() { return crypto.createHash('sha256').update(this.held().join('\n')).digest('hex').slice(0,16); }
    // The operator writes the batch code of exactly this held set to confirm-purge.
    confirm() {
        const file = path.join(this.root,'confirm-purge'), held = this.held();
        if (!held.length || !fs.existsSync(file)) return;
        assertNoSymlinks(file);
        if (fs.readFileSync(file,'utf8').trim() !== this.batch()) return;
        for (const id of held) delete this.entries[id].held;
        this.save(); fs.rmSync(file);
    }
}
function configuration({backend,secret,bind,port,controlPort,root,admin,password}) {
    if (!['127.0.0.1','::1'].includes(bind) && !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(bind)) throw new Error('Bind only loopback or explicit Tailnet IPv4');
    if (port === controlPort || (bind.includes('.') && bind.split('.').some(part=>Number(part)>255))) throw new Error('Invalid listener address/port overlap');
    for (const value of [port,controlPort]) if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error('Invalid port');
    // The gateway owns idle limits; a session waiting for its turn to write sends nothing.
    return {common:{idle_timeout:0,upload_mode:0},sftpd:{bindings:[{address:bind,port}],enabled_ssh_commands:[],keyboard_interactive_authentication:false,max_auth_tries:3},
        ftpd:{bindings:[]},webdavd:{bindings:[]},telemetry:{bind_port:0},
        httpd:{bindings:[{address:'127.0.0.1',port:controlPort,enable_web_admin:false,enable_web_client:false,enable_rest_api:true}]},
        data_provider:{driver:'sqlite',name:path.join(root,'service','sftpgo.db'),create_default_admin:true,track_quota:1,external_auth_hook:`${backend}/internal/sftp/auth`,external_auth_scope:0},
        http:{timeout:1,retry_max:0,headers:[{key:'Authorization',value:`Bearer ${secret}`,url:`${backend}/internal/sftp/auth`}]}};
}
// ssh2 1.17 now and then generates an ed25519 key it cannot read back.
function hostPrivateKey() {
    for (;;) { const value = utils.generateKeyPairSync('ed25519').private; if (!(utils.parseKey(value) instanceof Error)) return value; }
}
async function main() {
    if (process.platform !== 'linux' || process.getuid?.() === 0) throw new Error('SFTP supervisor requires Linux and an unprivileged OS identity');
    const root = process.env.SFTP_ROOT, secret = process.env.SFTP_SHARED_SECRET, executable = process.env.SFTPGO_BINARY;
    fs.accessSync('/usr/bin/python3',fs.constants.X_OK);
    fs.accessSync(executable || '',fs.constants.X_OK);
    const backend = process.env.SFTP_BACKEND_URL || 'http://127.0.0.1:3000';
    const url = new URL(backend);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) throw new Error('Backend must be a loopback HTTP origin');
    if (!root || !path.isAbsolute(root) || !/^[a-f0-9]{64}$/i.test(secret || '') || !executable || !path.isAbsolute(executable)) throw new Error('Set absolute SFTP_ROOT, SFTPGO_BINARY and 64-hex SFTP_SHARED_SECRET');
    // Use identical root validation to backend; reject all project/data overlaps.
    require('../chat-server/sftp').readConfig(process.env,process.env.CHAT_DATA_DIR || path.resolve(__dirname,'../data'));
    const registry = new Registry(root), serviceRoot = path.join(root,'service'); assertNoSymlinks(serviceRoot); fs.mkdirSync(serviceRoot,{recursive:true,mode:0o700});
    const lock = path.join(root,'.supervisor-lock');
    // Crash leftovers require deliberate operator inspection, not automatic concurrent ownership.
    fs.mkdirSync(lock,{mode:0o700}); fs.writeFileSync(path.join(lock,'pid'),String(process.pid),{mode:0o600});
    let child = null, gateway = null, stopped = false, fault = null, apiToken = null, tokenAt = 0, lastHealthy = 0, killPromise = null, failedStarts = 0, heldLogged = '';
    const admin = 'chat-supervisor', passwordFile = path.join(serviceRoot,'admin.secret');
    assertNoSymlinks(passwordFile);
    const password = fs.existsSync(passwordFile) ? fs.readFileSync(passwordFile,'utf8') : crypto.randomBytes(32).toString('hex');
    if (!fs.existsSync(passwordFile)) {fs.writeFileSync(passwordFile,password,{mode:0o600,flag:'wx'}); syncFile(passwordFile); syncFile(serviceRoot);}
    const options = {backend:backend.replace(/\/$/,''),secret,bind:process.env.SFTP_BIND || '127.0.0.1',port:Number(process.env.SFTP_PORT || 2022),controlPort:Number(process.env.SFTP_CONTROL_PORT || 18080),root,admin,password};
    const hostKey=path.join(serviceRoot,'gateway_host_ed25519');assertNoSymlinks(hostKey);
    if(!fs.existsSync(hostKey)){fs.writeFileSync(hostKey,hostPrivateKey(),{mode:0o600,flag:'wx'});syncFile(hostKey);syncFile(serviceRoot);}
    const upstreamPort=await new Promise((resolve,reject)=>{const probe=net.createServer();probe.on('error',reject);probe.listen(0,'127.0.0.1',()=>{const port=probe.address().port;probe.close(()=>resolve(port));});});
    const config = configuration(options);
    config.sftpd.bindings=[{address:'127.0.0.1',port:upstreamPort}];config.sftpd.host_keys=[hostKey]; config.smtp={templates_path:path.join(path.dirname(executable),'templates')}; atomic(path.join(serviceRoot,'sftpgo.json'),config);
    const kill = async () => {
        if (killPromise) return killPromise;
        const children=[child,gateway];child=null;gateway=null;apiToken=null;
        killPromise=Promise.all(children.map(current=>{
            if(!current || current.exitCode!==null || current.signalCode!==null || !current.pid)return;
            return new Promise(resolve=>{current.once('exit',resolve);current.kill('SIGKILL');});
        }));
        try {await killPromise;} finally {killPromise=null;}
    };
    const request = async (address,init={}) => {const response = await fetch(address,{...init,signal:AbortSignal.timeout(900)}); if (!response.ok) throw new Error('Control request failed'); return response.status === 204 ? null : response.json();};
    const api = async (endpoint,init={}) => {
        if (!apiToken || Date.now()-tokenAt > 300_000) {const value = await request(`http://127.0.0.1:${options.controlPort}/api/v2/token`,{headers:{Authorization:`Basic ${Buffer.from(`${admin}:${password}`).toString('base64')}`}}); apiToken=value.access_token;tokenAt=Date.now();}
        return request(`http://127.0.0.1:${options.controlPort}/api/v2${endpoint}`,{...init,headers:{Authorization:`Bearer ${apiToken}`,'Content-Type':'application/json'}});
    };
    const report = body => request(`${options.backend}/internal/sftp/tick`,{method:'POST',headers:{Authorization:`Bearer ${secret}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const purgeDue = async (serviceUsers=[]) => {
        for (const id of registry.due(Date.now(),false)) {
            const entry = registry.entries[id];
            if (entry.purgedAt && !fs.existsSync(registry.home(id))) continue;
            if (child) {
                const user = serviceUsers.find(user => user.username === entry.username && user.home_dir === registry.home(id));
                for (const connection of await api('/connections')) if(connection.username===entry.username) await api(`/connections/${encodeURIComponent(connection.connection_id)}`,{method:'DELETE'});
                if (user) {
                    await api(`/users/${encodeURIComponent(user.username)}?disconnect=1`,{method:'PUT',body:JSON.stringify({...user,status:0})});
                }
            }
            if (!entry.purgedAt || fs.existsSync(registry.home(id))) {
                try {registry.purge(id);} catch {entry.purgeError='Personal-file purge failed; access remains revoked; check permissions/disk and retry';registry.save();throw new Error(entry.purgeError);}
            }
        }
    };
    const renewLease = () => { for(const current of [child,gateway]) if(current?.stdin?.writable) current.stdin.write(`${process.hrtime.bigint()/1_000_000n+BigInt(LEASE_MS)}\n`); };
    const exited = current => !current || current.exitCode !== null || current.signalCode !== null;
    const watchdog=setInterval(()=>{if(lastHealthy && Date.now()-lastHealthy>LEASE_MS && child)void kill();},100);watchdog.unref();
    const cleanup = async () => {if(stopped)return;stopped=true;clearInterval(watchdog);await kill();fs.unlinkSync(path.join(lock,'pid'));fs.rmdirSync(lock);};
    process.once('SIGTERM',()=>cleanup().then(()=>process.exit())); process.once('SIGINT',()=>cleanup().then(()=>process.exit()));
    // Nothing from an inventory is applied until the website proves it is the same installation.
    const inventory = async body => {
        const result = await report(body);
        registry.verify(result.installation,result.users); registry.observe(result.users); registry.confirm();
        const held = registry.held(), code = held.length ? registry.batch() : '';
        if (code !== heldLogged) {
            heldLogged = code;
            if (code) console.error(`Holding ${held.length} revoked personal spaces (not deleted). If the website data is correct, write ${code} to ${path.join(root,'confirm-purge')}`);
        }
        return result;
    };
    const serviceAccounts = async () => {
        const result=[];
        for(let offset=0;;offset+=500){const batch=await api(`/users?limit=500&offset=${offset}`);result.push(...batch);if(batch.length<500)return result;}
    };
    // SFTPGo never counts a file it was writing when it was killed, so recount every space
    // while nothing can write. The lease is renewed only while SFTPGo keeps answering.
    const recount = async () => {
        const until=Date.now()+5*60_000, alive=()=>{lastHealthy=Date.now();renewLease();};
        for(const user of await serviceAccounts()){await api(`/quotas/users/${encodeURIComponent(user.username)}/scan`,{method:'POST'});alive();}
        while(!stopped && (await api('/quotas/users/scans')).length){
            if(Date.now()>until) throw new Error('SFTP usage recount timed out');
            alive();await delay(100);
        }
    };
    const start = async () => {
        await kill();
        await inventory({serviceUp:false,error:fault,revoked:registry.revoked()}); await purgeDue();
        if (stopped) return;
        lastHealthy=Date.now();
        const log = fs.openSync(path.join(serviceRoot,'service.log'),'a',0o600);
        child=spawn('/usr/bin/python3',['-I',path.join(__dirname,'sftp-child.py'),String(process.pid),executable,'serve','--config-dir',serviceRoot,'--log-file-path','','--log-level','info'],{cwd:serviceRoot,env:{PATH:process.env.PATH,SFTPGO_DEFAULT_ADMIN_USERNAME:admin,SFTPGO_DEFAULT_ADMIN_PASSWORD:password},stdio:['pipe',log,log]}); fs.closeSync(log);
        child.stdin.on('error',()=>{});
        child.on('error',()=>{child=null;});
        for(let attempts=0;attempts<50;attempts++){try{await api('/connections');break;}catch{if(attempts===49||exited(child))throw new Error('SFTPGo startup failed');await delay(100);}}
        if (stopped) return;
        await recount();
        if (stopped) return;
        const gatewayConfig=path.join(serviceRoot,'gateway.json');
        atomic(gatewayConfig,{backend:options.backend,secret,bind:options.bind,port:options.port,upstreamPort,hostKey,upstreamKey:utils.parseKey(fs.readFileSync(hostKey)).getPublicSSH().toString('base64')});
        const gatewayLog=fs.openSync(path.join(serviceRoot,'gateway.log'),'a',0o600);
        gateway=spawn('/usr/bin/python3',['-I',path.join(__dirname,'sftp-child.py'),String(process.pid),process.execPath,path.join(__dirname,'sftp-gateway.js'),gatewayConfig],{cwd:serviceRoot,env:{PATH:process.env.PATH},stdio:['pipe',gatewayLog,gatewayLog]});fs.closeSync(gatewayLog);
        gateway.stdin.on('error',()=>{});gateway.on('error',()=>{gateway=null;});
        lastHealthy=Date.now(); renewLease();
    };
    try {
        while(!stopped){
            try {
                if(!child || !gateway) await start();
                if(stopped) break;
                if(exited(child) || exited(gateway)) throw new Error('SFTP service stopped');
                const connections = await api('/connections');
                const serviceUsers=await serviceAccounts();
                const usage=Object.fromEntries(serviceUsers.map(user=>[user.username,user.used_quota_size]));
                const managed=Object.keys(registry.entries).filter(id=>!registry.entries[id].revoked);
                // No home directory yet means nothing is stored there.
                const empty=managed.filter(id=>!fs.existsSync(registry.home(id)));
                const result=await inventory({connections,usage,revoked:registry.revoked(),managed,empty,serviceUp:true,error:null});
                await purgeDue(serviceUsers);
                for(const user of result.users){
                    const existing=serviceUsers.find(item=>item.username===user.username);
                    // An older website sends no 'enabled'; it opens SFTP to every account.
                    const status=user.enabled===false?0:1;
                    if(existing && existing.home_dir!==registry.home(user.space)) {
                        await api(`/users/${encodeURIComponent(user.username)}`,{method:'DELETE'});
                    } else if(existing && (existing.quota_size!==user.quotaBytes || existing.status!==status)) {
                        // Turning access off disables the SFTPGo account and drops its sessions; files stay.
                        await api(`/users/${encodeURIComponent(user.username)}?disconnect=1`,{method:'PUT',body:JSON.stringify({...existing,status,quota_size:user.quotaBytes})});
                    }
                }
                lastHealthy=Date.now(); renewLease(); failedStarts=0;
                if(fault){fault=null;console.error('SFTP recovered');}
            }catch(error){
                const mismatch = error instanceof InstallationMismatch;
                const purge = Object.values(registry.entries).some(entry=>entry.purgeError);
                // A brief control failure is retried; the unrenewed guardian lease still fails closed.
                if(!mismatch && !purge && !exited(child) && !exited(gateway) && Date.now()-lastHealthy<LEASE_MS) { await delay(200); continue; }
                await kill(); failedStarts++;
                const message = mismatch ? `SFTP stopped: ${error.message}; no personal files were revoked`
                    : purge ? 'SFTP stopped: personal-file purge failed; access revoked; retry pending'
                        : 'SFTP stopped: backend/control/expiry enforcement unavailable; retrying';
                if(message!==fault){fault=message;console.error(fault);if(process.env.SFTP_TEST_DEBUG==='1')console.error(error);}
                try{await inventory({serviceUp:false,error:fault,revoked:registry.revoked()});await purgeDue();}catch{try{await purgeDue([]);}catch{console.error('Personal-file purge failed; retry pending');}}
            }
            await delay(Math.min(500*2**Math.max(0,failedStarts-1),3000));
        }
    }finally{await cleanup();}
}
if(require.main===module)main().catch(error=>{console.error('SFTP supervisor failed closed; inspect configuration/locks and personal-space ledger');if(process.env.SFTP_TEST_DEBUG==='1')console.error(error);process.exitCode=1;});
module.exports={hostPrivateKey,Registry,configuration,SPACE,InstallationMismatch};
