'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const {safePath,assertNoSymlinks} = require('./storage');
// In-memory ZIP processing is bounded before decompression. Large installations
// must use an independently reviewed streaming format instead of lifting caps.
const MAX_BYTES = 512 * 1024 * 1024, MAX_ENTRIES = 10000;
function withSnapshot(source, callback) {
    assertNoSymlinks(source);
    if (fs.lstatSync(source).isDirectory()) return callback(source);
    if (!fs.lstatSync(source).isFile() || fs.statSync(source).size > MAX_BYTES) throw new Error('Invalid or oversized backup archive');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'chat-backup-read-'));
    fs.chmodSync(temporary,0o700);
    try {
        const archive = new AdmZip(source), entries = archive.getEntries(), seen = new Set();
        let total = 0;
        if (!entries.length || entries.length > MAX_ENTRIES) throw new Error('Archive entry limit exceeded');
        // Validate all headers before allocating decompression buffers or writing.
        for (const entry of entries) {
            const name = entry.entryName;
            safePath(temporary,name);
            if (entry.isDirectory || seen.has(name) || (entry.header.flags & 1) || ((entry.attr >>> 16) & 0xf000) === 0xa000) throw new Error('Unsafe or duplicate archive entry');
            if (!(name === 'manifest.json' || name === 'identity.sqlite' || name === 'chat.sqlite' || name.startsWith('uploads/') || name.startsWith('archive/'))) throw new Error('Unexpected archive content');
            seen.add(name); total += entry.header.size;
            if (total > MAX_BYTES || entry.header.size > MAX_BYTES || entry.header.size > Math.max(1,entry.header.compressedSize)*1000) throw new Error('Archive expansion limit exceeded');
        }
        for (const entry of entries) {
            const file = safePath(temporary,entry.entryName), bytes = entry.getData(); // library validates CRC
            if (bytes.length !== entry.header.size) throw new Error('Archive size mismatch');
            fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
            fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
        }
        return callback(temporary);
    } finally { fs.rmSync(temporary,{recursive:true,force:true}); }
}
function writeArchive(root, destination, inventory) {
    const entries = inventory(root);
    if (entries.length > MAX_ENTRIES || entries.reduce((sum,entry)=>sum+entry.size,0) > MAX_BYTES) throw new Error('Backup archive limit exceeded');
    const archive = new AdmZip();
    for (const entry of entries) archive.addFile(entry.path,fs.readFileSync(safePath(root,entry.path)));
    const bytes = archive.toBuffer();
    if (bytes.length > MAX_BYTES) throw new Error('Backup archive limit exceeded');
    fs.writeFileSync(destination,bytes,{flag:'wx',mode:0o600});
}
module.exports={withSnapshot,writeArchive};
