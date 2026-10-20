'use strict';
const fs = require('node:fs');
const path = require('node:path');
const DEFAULT_FORMAT = 'dd-MM-yyyy_HH-mm-ss';
const DEFAULT_LOCATION = './data/backups/';
function formatName(input, now = Date.now()) {
    if (input !== undefined && typeof input !== 'string') throw new Error('Backup name format must be a string');
    const pattern = input || DEFAULT_FORMAT;
    if (typeof pattern !== 'string' || pattern.length > 96 || !/^[A-Za-z0-9_-]+$/.test(pattern)) throw new Error('Use numeric date tokens and safe letters, digits, _ or - only');
    const date = new Date(now);
    if (!Number.isFinite(date.getTime())) throw new Error('Invalid backup time');
    const pad = value => String(value).padStart(2,'0');
    const tokens = {yyyy:String(date.getUTCFullYear()).padStart(4,'0'),yy:pad(date.getUTCFullYear()%100),MM:pad(date.getUTCMonth()+1),dd:pad(date.getUTCDate()),HH:pad(date.getUTCHours()),mm:pad(date.getUTCMinutes()),ss:pad(date.getUTCSeconds())};
    const name = pattern.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, token => tokens[token]);
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) throw new Error('Reserved backup filename');
    return `${name}.zip.bak`;
}
function normalizedLocation(value) {
    if (typeof value !== 'string' || !value || value.length > 128 || value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) throw new Error('Use a project-relative backup folder');
    const relative = value.replace(/^\.\//,'').replace(/\/$/,'');
    if (!relative || !relative.split('/').every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) && part !== '..' && part !== '.')) throw new Error('Use a project-relative backup folder without traversal');
    return relative;
}
function resolveDestination(storage, policy) {
    const {safePath} = require('./storage');
    if (policy.backupDestination === null) return null;
    if (policy.backupLocationVersion !== 2) return safePath(storage.root, `backups/${policy.backupDestination}`);
    const relative = normalizedLocation(policy.backupDestination);
    const destination = safePath(storage.projectRoot,relative);
    const inside = (a,b) => a === b || a.startsWith(b+path.sep);
    const dataRoot = storage.backupDataRoot || storage.root;
    // Allow the historical backups subtree only; never target data itself or its live siblings.
    if (inside(dataRoot,destination) || (inside(destination,dataRoot) && !inside(destination,path.join(dataRoot,'backups')))) throw new Error('Backup folder overlaps live data');
    for (const blocked of ['.git','chat-server','chat-ui','docs','scripts','node_modules']) if (inside(destination,path.join(storage.projectRoot,blocked))) throw new Error('Backup folder overlaps project source');
    if (fs.existsSync(destination) && !fs.lstatSync(destination).isDirectory()) throw new Error('Backup destination must be a folder');
    return destination;
}
module.exports = {DEFAULT_FORMAT,DEFAULT_LOCATION,formatName,normalizedLocation,resolveDestination};
