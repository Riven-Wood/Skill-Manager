import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {parseSkillMetadata} from './metadata.mjs';

export {exists,identity,within,metadataLimit,readFlags,metadata,readBody,hashFile};

const exists=p=>{try{fs.lstatSync(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}};
export const statIdentity=stat=>`${stat.dev}:${stat.ino}`;
const identity=p=>statIdentity(fs.lstatSync(p));
const within=(root,p)=>p===root||p.startsWith(root+path.sep);
const metadataLimit = 512000;
const readFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
function metadata(dir) {
  return parseSkillMetadata(readBody(dir).toString('utf8'), path.join(dir,'SKILL.md'));
}

function readBody(dir) {
  const file = path.join(dir, 'SKILL.md');
  const target = fs.realpathSync(file);
  if (!within(fs.realpathSync(dir), target)) throw Error('技能正文指向目录外：' + file);
  const fd = fs.openSync(target, readFlags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw Error('技能正文必须是普通文件：' + file);
    if (stat.size > metadataLimit) throw Error('SKILL.md 超过 500 KB：' + file);
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw Error('读取过程中技能正文已变化：' + file);
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}

// All hashing is synchronous; reuse a single buffer across scans and repair previews.
const hashBuffer = Buffer.allocUnsafe(64 * 1024);
function hashFile(hash, file, fileHash) {
  const fd = fs.openSync(file, readFlags);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error('不支持的资源文件：' + file);
    let size;
    while ((size = fs.readSync(fd, hashBuffer, 0, hashBuffer.length, null)) > 0) {
      const chunk=hashBuffer.subarray(0,size);
      hash.update(chunk);
      fileHash?.update(chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function digest(dir,observe,manifest){
  const hash=crypto.createHash('sha256');const root=fs.realpathSync(dir);
  if(observe)observe(root,fs.lstatSync(root));
  function walk(p,rel=''){
    for(const e of fs.readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const full=path.join(p,e.name),r=path.join(rel,e.name),stat=fs.lstatSync(full);
      observe?.(full,stat);
      hash.update(JSON.stringify([r,e.isDirectory()?'d':e.isSymbolicLink()?'l':'f',e.isFile()?stat.size:0,stat.mode&0o777]));
      if(e.isSymbolicLink()){
        const target=fs.readlinkSync(full),absolute=path.isAbsolute(target),resolved=path.resolve(path.dirname(full),target);
        // Copy links without following them. Absolute external dependencies (for example
        // .venv Python interpreters) retain their target; relative internal chains move intact.
        // Reject links whose lexical target would change when the skill directory moves.
        if(absolute?within(root,resolved):!within(root,resolved))throw Error(`技能包含迁移后会失效的链接：${full}`);
        hash.update(target);
        manifest?.set(r,['l',stat.mode&0o777,target]);
      }
      else if(e.isDirectory()){
        manifest?.set(r,['d',stat.mode&0o777,'']);
        walk(full,r);
      }else if(e.isFile()){
        const fileHash=manifest&&crypto.createHash('sha256');
        hashFile(hash,full,fileHash);
        manifest?.set(r,['f',stat.mode&0o777,fileHash.digest('hex')]);
      }else throw Error(`技能包含不支持的文件：${full}`);
    }
  }walk(root);return hash.digest('hex');
}

export function repairFiles(dir){
  const files=new Map();
  function walk(p,rel=''){for(const e of fs.readdirSync(p,{withFileTypes:true})){
    const full=path.join(p,e.name),key=path.join(rel,e.name),mode=fs.lstatSync(full).mode&0o777;
    if(e.isSymbolicLink())files.set(key,JSON.stringify(['link',fs.readlinkSync(full)]));
    else if(e.isDirectory()){files.set(key,JSON.stringify(['directory',mode]));walk(full,key)}
    else if(e.isFile()){
      const hash = crypto.createHash('sha256');
      hashFile(hash, full);
      files.set(key, JSON.stringify(['file', mode, hash.digest('hex')]));
    }
    else throw Error('不支持备份此文件类型：'+full);
  }}walk(dir);return files;
}
