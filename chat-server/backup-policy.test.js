'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const {Storage} = require('./storage');
const {backup,restore,verify} = require('./maintenance');
const {withSnapshot} = require('./backup-archive');
const {formatName,resolveDestination} = require('./backup-policy');
function fixture(t) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'chat-backup-policy-'));
    const storage=new Storage(path.join(root,'data'),{projectRoot:root}),state={uploads:{},sessions:{},adminSessions:{}};
    storage.load(state);t.after(()=>{storage.close();fs.rmSync(root,{recursive:true,force:true});});return {root,storage,state};
}
const stamp=Date.UTC(2026,9,20,14,30,0);
test('numeric tokens, literal prefix, default fallback and omitted components use explicit UTC',()=>{
    assert.equal(formatName(undefined,stamp),'20-10-2026_14-30-00.zip.bak');
    assert.equal(formatName('',stamp),'20-10-2026_14-30-00.zip.bak');
    assert.equal(formatName('type1_dd-MM-yyyy_HH-mm-ss',stamp),'type1_20-10-2026_14-30-00.zip.bak');
    assert.equal(formatName('yyyy-MM',stamp),'2026-10.zip.bak');
    assert.equal(formatName('type1',stamp),'type1.zip.bak');
    for(const value of [null,1,false,'../x','x/y','x\\y','x.zip','x\0y','CON']) assert.throws(()=>formatName(value,stamp));
});
test('populated project-relative location, changed destination and overlap/symlink guards',t=>{
    const {root,storage}=fixture(t);
    assert.equal(storage.settings().backupDestination,'./data/backups/');
    assert.equal(storage.view().backupResolvedDestination,path.join(root,'data/backups'));
    assert.equal(storage.view().backupReady,false);
    storage.updateSettings({revision:0,backupDestination:'./backups/',backupRetentionCount:2},'admin');
    assert.equal(storage.view().backupResolvedDestination,path.join(root,'backups'));
    for(const value of ['../escape','/tmp/x','./data/','./data/uploads/new','./data/identity.sqlite/new','./chat-server/output','./','a//b','a/../b']) assert.throws(()=>storage.updateSettings({revision:1,backupDestination:value},'admin'));
    fs.symlinkSync(os.tmpdir(),path.join(root,'linked'));assert.throws(()=>storage.updateSettings({revision:1,backupDestination:'./linked/'},'admin'),/Symlinks/);
});
test('legacy policy retains exact destination and directory restore; explicit save upgrades without moving bytes',t=>{
    const {root,storage,state}=fixture(t),policy=storage.settings();
    delete policy.backupLocationVersion;delete policy.backupNameFormat;policy.backupDestination='legacy';policy.backupRetentionCount=2;
    storage.db.prepare('UPDATE settings SET json=?').run(JSON.stringify(policy));
    const destination=path.join(storage.root,'backups/legacy');assert.equal(resolveDestination(storage,storage.settings()),destination);
    const result=backup(storage,state,stamp),source=path.join(destination,result.name);
    withSnapshot(source,folder=>{const legacy=path.join(root,'old-directory');fs.cpSync(folder,legacy,{recursive:true});assert.equal(restore(legacy,path.join(root,'restored-directory')).sessionsRestored,false);});
    const displayed=storage.view().backupProjectRelativeLocation;assert.equal(displayed,'./data/backups/legacy/');
    storage.updateSettings({revision:0,backupDestination:displayed},'admin');assert.equal(storage.settings().backupLocationVersion,2);assert.equal(resolveDestination(storage,storage.settings()),destination);assert(fs.existsSync(source));
});
test('ZIP magic, roundtrip, no-overwrite collision and previous verified point preserved',t=>{
    const {root,storage,state}=fixture(t);storage.updateSettings({revision:0,backupRetentionCount:1},'admin');
    const destination=storage.view().backupResolvedDestination,result=backup(storage,state,stamp),source=path.join(destination,result.name),original=fs.readFileSync(source);
    assert.equal(original.subarray(0,2).toString(),'PK');verify(source);assert.throws(()=>backup(storage,state,stamp),/EEXIST/);assert.deepEqual(fs.readFileSync(source),original);
    assert.equal(fs.readdirSync(destination).length,1);restore(source,path.join(root,'restored-zip'));assert(fs.existsSync(path.join(root,'restored-zip/identity.sqlite')));
    storage.updateSettings({revision:1,backupDestination:'./backups/'},'admin');backup(storage,state,stamp+1000);assert(fs.existsSync(source));
});
test('archive preflight rejects links, oversized expansion, duplicates and file-directory conflicts',t=>{
    const {root}=fixture(t);
    function reject(entries,mutate) {const zip=new AdmZip();for(const [name,bytes] of entries)zip.addFile(name,Buffer.from(bytes));if(mutate)mutate(zip);const file=path.join(root,'bad.zip.bak');zip.writeZip(file);assert.throws(()=>withSnapshot(file,()=>assert.fail('unsafe archive admitted')));}
    reject([['uploads/link','x']],zip=>{zip.getEntries()[0].attr=0xa1ff0000;});
    reject([['uploads/bomb',Buffer.alloc(2*1024*1024).toString()]]);
    reject([['uploads/a','x'],['uploads/b','y']],zip=>{zip.getEntries()[1].entryName='uploads/a';});
    reject([['uploads/a','x'],['uploads/a/b','y']]);
    reject([['other','x']]);
    const traversal=new AdmZip();traversal.addFile('uploads/xx',Buffer.from('x'));const raw=traversal.toBuffer();
    for(let at=raw.indexOf('uploads/xx');at!==-1;at=raw.indexOf('uploads/xx',at+1))raw.write('../evilxxx',at);
    const malicious=path.join(root,'traversal.zip.bak');fs.writeFileSync(malicious,raw);assert.throws(()=>withSnapshot(malicious,()=>assert.fail('traversal admitted')),/traversal/);
    assert.equal(fs.existsSync(path.join(root,'evilxxx')),false);
});
