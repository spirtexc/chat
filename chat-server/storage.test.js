'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { Storage, safePath, calendarCutoff } = require('./storage');
const { DurabilityGate } = require('./durability-gate');
const { backup, restore, verify, runDue } = require('./maintenance');

function fixture(t) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-storage-unit-'));
    const storage=new Storage(path.join(root,'source'));
    const state={uploads:{},sessions:{},adminSessions:{}}; storage.load(state);
    const gate=new DurabilityGate(storage,state);
    t.after(()=>{storage.close();fs.rmSync(root,{recursive:true,force:true});});
    return {root,storage,state,gate};
}
function configure(storage) { return storage.updateSettings({revision:storage.settings().revision,backupDestination:'chosen',backupRetentionCount:2},'test-admin'); }
function seed(state,storage) {
    const now=Date.now();
    state.users.alice={userId:'user_alice',username:'alice',passwordHash:'not-plaintext',lastActivityAt:now};
    state.groups.push({id:'group_1',members:['user_alice'],name:'Retained group'});
    state.invites.code={code:'code',createdBy:'admin',expiresAt:now+100000};
    state.messages.push({id:'msg_1',senderId:'user_alice',content:'retained',targetType:'public',targetId:'public',timestamp:now,fileId:'file_1'});
    fs.mkdirSync(path.join(storage.root,'uploads')); fs.writeFileSync(path.join(storage.root,'uploads','file_1'),'retained bytes');
    state.files.file_1={id:'file_1',path:path.join(storage.root,'uploads','file_1'),size:14,hash:crypto.createHash('sha256').update('retained bytes').digest('hex'),expiresAt:now+10000,createdAt:now,createdBy:'user_alice'};
    storage.save(state);
}

test('entity persistence, portable relative paths, schema and pair generation',t=>{
    const {storage,state}=fixture(t); seed(state,storage);
    const serialized=storage.db.prepare("SELECT json FROM chat.records WHERE collection='files'").get().json;
    assert.equal(JSON.parse(serialized).path,'uploads/file_1');
    assert.equal(storage.db.pragma('main.journal_mode',{simple:true}),'delete');
    assert.equal(storage.db.pragma('chat.journal_mode',{simple:true}),'delete');
    assert.equal(storage.db.pragma('main.synchronous',{simple:true}),2);
    storage.close(); const reopened=new Storage(storage.root);
    try {const restored={sessions:{},adminSessions:{}};reopened.load(restored);assert.equal(restored.users.alice.userId,'user_alice');assert.equal(restored.groups[0].members[0],'user_alice');assert.equal(restored.messages[0].content,'retained');assert.equal(restored.files.file_1.path,path.join(storage.root,'uploads/file_1'));}finally{reopened.close();}
});

test('rollback account, invite, membership, file and message writes together with audit; no effects before commit',async t=>{
    const {storage,state,gate}=fixture(t); seed(state,storage); let effects=0;
    storage.db.exec("CREATE TRIGGER chat.fail_insert BEFORE INSERT ON records WHEN NEW.collection='messages' BEGIN SELECT RAISE(ABORT,'injected-full-disk'); END");
    await assert.rejects(gate.run(()=>{
        delete state.invites.code; delete state.users.alice; state.groups[0].members=[]; delete state.files.file_1;
        state.messages.push({id:'msg_failure',timestamp:Date.now(),content:'not acknowledged'});
        storage.updateSettings({revision:0,messageRetentionMonths:2},'test-admin'); gate.defer(()=>effects++);
    }),/injected-full-disk/);
    assert.equal(effects,0);assert(state.users.alice);assert(state.invites.code);assert.equal(state.groups[0].members.length,1);assert(state.files.file_1);assert.equal(state.messages.length,1);
    assert.equal(storage.settings().revision,0);assert.equal(storage.db.prepare('SELECT count(*) AS n FROM audit').get().n,0);
    storage.db.exec('DROP TRIGGER chat.fail_insert');
    await gate.run(()=>{state.messages.push({id:'msg_success',timestamp:Date.now()});gate.defer(()=>effects++);});
    assert.equal(effects,1);assert.equal(storage.db.prepare("SELECT count(*) AS n FROM chat.records WHERE collection='messages'").get().n,2);
});

test('Admin policy validates types, paths, revision and atomic audit without purging on save', t=>{
    const {storage,state}=fixture(t);seed(state,storage);assert.equal(storage.view().backupReady,false);assert.equal(storage.view().nextBackup,null);
    for (const value of [null,[],{revision:0,backupIntervalDays:'7'},{revision:0,messageRetentionMonths:0},{revision:0,backupRetentionCount:101},{revision:0,backupDestination:'/tmp/x'},{revision:0,backupDestination:'../x'},{revision:0,backupDestination:'a/../../uploads'},{revision:0,backupDestination:1},{revision:0,extra:true}]) assert.throws(()=>storage.updateSettings(value,'test-admin'));
    fs.mkdirSync(path.join(storage.root,'backups'));fs.symlinkSync(os.tmpdir(),path.join(storage.root,'backups','escape'));
    assert.throws(()=>storage.updateSettings({revision:0,backupDestination:'escape'},'test-admin'),/Symlinks/);
    fs.symlinkSync('/does-not-exist',path.join(storage.root,'backups','dangling')); assert.throws(()=>safePath(storage.root,'backups/dangling'),/Symlinks/);
    storage.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit failed'); END");
    assert.throws(()=>configure(storage),/audit failed/);assert.equal(storage.settings().revision,0);
    storage.db.exec('DROP TRIGGER fail_audit'); const view=configure(storage);assert.equal(view.settings.revision,1);assert.equal(view.backupReady,true);assert.equal(view.settings.actor,'test-admin');assert.equal(state.messages.length,1);
    assert.throws(()=>storage.updateSettings({revision:0,cleanupIntervalDays:2},'test-admin'),error=>error.status===409);
});

test('complete backup restores a different empty root; validates bytes, sessions excluded and corruption preserved',t=>{
    const {root,storage,state}=fixture(t);seed(state,storage);configure(storage);state.sessions.secret={userId:'user_alice'};state.adminSessions.adminsecret={username:'test-admin'};
    const result=backup(storage,state);const source=path.join(storage.root,'backups/chosen',result.name);verify(source);
    const target=path.join(root,'recovered');assert.equal(restore(source,target).sessionsRestored,false);
    const reopened=new Storage(target);try {const recovered={sessions:{},adminSessions:{}};reopened.load(recovered);assert.equal(recovered.messages[0].content,'retained');assert.deepEqual(recovered.sessions,{});assert.equal(reopened.settings().backupDestination,'chosen');assert.equal(fs.readFileSync(recovered.files.file_1.path,'utf8'),'retained bytes');}finally{reopened.close();}
    assert.throws(()=>restore(source,target),/empty/);assert.throws(()=>new Storage(storage.root),/locked/);
    const original=fs.readFileSync(path.join(source,'chat.sqlite'));fs.appendFileSync(path.join(source,'chat.sqlite'),'tamper');assert.throws(()=>restore(source,path.join(root,'refused')),/checksum/);assert.equal(fs.existsSync(path.join(root,'refused')),false);fs.writeFileSync(path.join(source,'chat.sqlite'),original);
    fs.symlinkSync(source,path.join(root,'linked'));assert.throws(()=>restore(path.join(root,'linked'),path.join(root,'refused')),/Symlinks/);
    fs.symlinkSync(os.tmpdir(),path.join(root,'target-link'));assert.throws(()=>restore(source,path.join(root,'target-link','refused')),/Symlinks/);
});

test('future/corrupt/incomplete/mismatched databases fail closed without replacing originals',t=>{
    const {storage}=fixture(t);storage.close();const identity=path.join(storage.root,'identity.sqlite'),chat=path.join(storage.root,'chat.sqlite');
    let db=new Database(chat);db.pragma('user_version = 999');db.close();const future=fs.readFileSync(chat);assert.throws(()=>new Storage(storage.root),/schema/);assert.deepEqual(fs.readFileSync(chat),future);
    fs.writeFileSync(chat,'corrupt-preserved-original');assert.throws(()=>new Storage(storage.root));assert.equal(fs.readFileSync(chat,'utf8'),'corrupt-preserved-original');
    fs.renameSync(chat,chat+'.preserved');assert.throws(()=>new Storage(storage.root),/Incomplete/);assert(fs.existsSync(identity));
});

test('calendar-month cleanup is atomic, scheduled not immediate, and leaves attachment bytes; backup failure keeps recovery points',async t=>{
    const {storage,state}=fixture(t);seed(state,storage);configure(storage);
    const now=Date.UTC(2026,2,31,12,1,2);assert.equal(new Date(calendarCutoff(now,1)).toISOString(),'2026-02-28T12:01:02.000Z');assert.equal(new Date(calendarCutoff(Date.UTC(2024,2,31),1)).toISOString(),'2024-02-29T00:00:00.000Z');
    state.messages=[{id:'old',timestamp:calendarCutoff(now,1)-1},{id:'boundary',timestamp:calendarCutoff(now,1)}];storage.save(state);
    storage.updateSettings({revision:1,messageRetentionMonths:1},'test-admin');assert.equal(state.messages.length,2);
    const settings=storage.settings();settings.anchor=now-8*86400000;storage.db.prepare('UPDATE settings SET json=?').run(JSON.stringify(settings));
    storage.db.exec("CREATE TRIGGER chat.fail_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'cleanup failed'); END");
    await runDue(storage,state,now);assert.equal(state.messages.length,2);assert(storage.settings().status.cleanup.error);assert.equal(storage.settings().status.cleanup.lastSuccess,undefined);
    storage.db.exec('DROP TRIGGER chat.fail_delete');await runDue(storage,state,now+60001);assert.deepEqual(state.messages.map(x=>x.id),[]);assert(fs.existsSync(state.files.file_1.path));assert.equal(storage.settings().status.cleanup.deleted,2);
    const previous=fs.readdirSync(path.join(storage.root,'backups/chosen')).filter(name=>name.startsWith('snapshot-'));assert(previous.length>0);
    fs.writeFileSync(state.files.file_1.path,'bad bytes');assert.throws(()=>backup(storage,state),/checksum/);assert.deepEqual(fs.readdirSync(path.join(storage.root,'backups/chosen')).filter(name=>name.startsWith('snapshot-')),previous);
});

test('quiescence excludes concurrent writers and snapshot rejects open transaction',async t=>{
    const {storage,state,gate}=fixture(t);configure(storage);let release;const barrier=new Promise(resolve=>{release=resolve;});let second=false;
    const first=gate.run(async()=>{await barrier;});const next=gate.run(()=>{second=true;});await new Promise(resolve=>setImmediate(resolve));assert.equal(second,false);release();await Promise.all([first,next]);assert.equal(second,true);
    await gate.run(()=>assert.throws(()=>backup(storage,state),/quiescence/));
});

test('orphan reconciliation never adopts bytes, preserves referenced uploads and writes durable quarantine evidence',t=>{
    const {storage,state}=fixture(t);seed(state,storage);fs.writeFileSync(path.join(storage.root,'uploads','uncommitted'),'preserve me');
    const {quarantineOrphans}=require('./reconciliation');assert.equal(quarantineOrphans(storage,state).quarantined,1);assert(fs.existsSync(state.files.file_1.path));
    const q=path.join(storage.root,'quarantine',fs.readdirSync(path.join(storage.root,'quarantine'))[0]);assert.equal(fs.readFileSync(path.join(q,'uncommitted'),'utf8'),'preserve me');assert.equal(JSON.parse(fs.readFileSync(path.join(q,'report.json'))).entries[0].source,'uploads/uncommitted');assert.equal(quarantineOrphans(storage,state).quarantined,0);
});

test('generation mismatch rejects a divergent same-installation pair and symlinked ancestor roots',t=>{
    const {root,storage}=fixture(t);storage.close();const file=path.join(storage.root,'chat.sqlite');const db=new Database(file);db.prepare("UPDATE meta SET value='15' WHERE key='generation'").run();db.close();assert.throws(()=>new Storage(storage.root),/generation/);
    fs.symlinkSync(storage.root,path.join(root,'alias'));assert.throws(()=>new Storage(path.join(root,'alias','nested')),/Symlinks/);
});

test('SIGKILL during an attached cross-domain transaction recovers both pre-transaction databases',async t=>{
    const {root,storage,state}=fixture(t);seed(state,storage);storage.close();
    const {spawn}=require('node:child_process');
    const program=`const {Storage}=require(${JSON.stringify(path.join(__dirname,'storage'))});const s=new Storage(${JSON.stringify(storage.root)});const state={};s.load(state);s.db.exec('BEGIN IMMEDIATE');delete state.users.alice;state.messages=[];s.save(state);process.kill(process.pid,'SIGKILL');`;
    const child=spawn(process.execPath,['-e',program],{stdio:'pipe'});assert.equal((await new Promise(resolve=>child.once('exit',(code,signal)=>resolve(signal)))),'SIGKILL');
    const recovered=new Storage(path.join(root,'source'));try{const state={};recovered.load(state);assert(state.users.alice);assert.equal(state.messages.length,1);}finally{recovered.close();}
});

test('read-only SQL storage rejects writes and restores cache; verified snapshot retention never deletes last good backup',async t=>{
    const {storage,state,gate}=fixture(t);seed(state,storage);configure(storage);
    storage.db.pragma('query_only = ON');await assert.rejects(gate.run(()=>{state.users.alice.username='not committed';}));assert.equal(state.users.alice.username,'alice');storage.db.pragma('query_only = OFF');
    storage.updateSettings({revision:1,backupRetentionCount:1},'test-admin');const first=backup(storage,state,Date.now());const second=backup(storage,state,Date.now()+1);assert.notEqual(first.name,second.name);
    const snapshots=fs.readdirSync(path.join(storage.root,'backups/chosen')).filter(name=>name.startsWith('snapshot-'));assert.deepEqual(snapshots,[second.name]);verify(path.join(storage.root,'backups/chosen',second.name));
});

test('graceful shutdown rejects queued/new writers and waits for active work before releasing ownership',async t=>{
    const {gate}=fixture(t);let release;const barrier=new Promise(resolve=>{release=resolve;});let finished=false;
    const active=gate.run(async()=>{await barrier;finished=true;});await new Promise(resolve=>setImmediate(resolve));
    const queued=gate.run(()=>assert.fail('queued shutdown writer ran'));const rejected=assert.rejects(queued,/shutting down/);
    const drained=gate.drain();await assert.rejects(gate.run(()=>{}),/shutting down/);assert.equal(finished,false);release();await Promise.all([active,drained,rejected]);assert.equal(finished,true);assert.equal(gate.busy,false);
});
