'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {safePath, syncFile} = require('./storage');
// Completed bytes whose metadata never committed are not adopted or deleted.
// Quarantine only after a durable report records their original relative names.
function quarantineOrphans(storage, state) {
    const uploadRoot=safePath(storage.root,'uploads');
    if (!fs.existsSync(uploadRoot)) return {quarantined:0};
    const referenced=new Set(Object.values(state.files).map(file=>file.path));
    const orphans=fs.readdirSync(uploadRoot,{withFileTypes:true}).map(entry=>{
        const file=safePath(storage.root,`uploads/${entry.name}`);
        if (!entry.isFile()) throw new Error('Unexpected completed upload type; preserve root for review');
        return {file,relative:`uploads/${entry.name}`};
    }).filter(entry=>!referenced.has(entry.file));
    if (!orphans.length) return {quarantined:0};
    const destination=safePath(storage.root,`quarantine/uncommitted-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(destination,{recursive:true,mode:0o700});
    const report={createdAt:Date.now(),reason:'No committed file metadata; retained for operator review, never auto-purged',entries:orphans.map(entry=>({source:entry.relative,size:fs.statSync(entry.file).size,sha256:crypto.createHash('sha256').update(fs.readFileSync(entry.file)).digest('hex')}))};
    fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(report,null,2),{mode:0o600});syncFile(path.join(destination,'report.json'));syncFile(destination);
    for(const entry of orphans) fs.renameSync(entry.file,path.join(destination,path.basename(entry.file)));
    syncFile(destination);syncFile(uploadRoot);syncFile(path.dirname(destination));
    return {quarantined:orphans.length};
}
module.exports={quarantineOrphans};
