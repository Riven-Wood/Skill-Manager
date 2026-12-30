import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readFlags} from './skill-files.mjs';

const overview='总索引.md';
const hash=data=>createHash('sha256').update(data).digest('hex');
const stat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const identity=s=>[s.dev,s.ino,s.birthtimeNs,s.mode].join(':');
const parentOf=manager=>path.join(manager.root,'indexes');
const directoryId=dir=>{
  const s=stat(dir);
  return s?.isDirectory()?identity(s):null;
};

function scope(manager,repoId,agentId){
  const key=hash(JSON.stringify([repoId,agentId]));
  const saved=manager.state.skillIndexes?.find(item=>item.repoId===repoId&&item.agentId===agentId);
  const dir=path.join(parentOf(manager),key);
  return {key,saved,dir,file:path.join(dir,overview)};
}

export function readIndex(manager,repoId,agentId){
  const {saved,file}=scope(manager,repoId,agentId);
  return saved?{revision:saved.revision,settings:structuredClone(saved.settings),path:file,
    ...(saved.labels?{labels:{...saved.labels}}:{})}:
    {revision:0,settings:{domains:[],rules:[]},path:''};
}

function validName(name){
  return typeof name==='string'&&/^[^./\\:\p{C}][^/\\:\p{C}]*\.md$/u.test(name)&&
    name.normalize('NFKC').toLowerCase().trim()!=='skill.md';
}

function documents(files){
  if(!files||![Object.prototype,null].includes(Object.getPrototypeOf(files))||!Object.hasOwn(files,overview))
    throw Error('缺少总索引文件');
  const names=new Set();
  return Object.keys(files).sort().map(name=>{
    const key=name.normalize('NFKC').toLowerCase(),text=files[name];
    if(!validName(name)||names.has(key)||typeof text!=='string'||!text.isWellFormed())
      throw Error('索引文件名重复、无效或手册内容不是有效的 UTF-8 文本');
    names.add(key);
    return {name,size:Buffer.byteLength(text),hash:hash(text)};
  });
}

function checkParent(manager,expected){
  const parent=parentOf(manager);
  if(!expected||directoryId(parent)!==expected||fs.realpathSync(parent)!==parent)
    throw Error('索引根目录已被移动或替换，请恢复原目录后重试。位置为 '+parent);
}

function conflict(dir){
  return Error('索引目录已被占用、替换或内容已变化。请先把整个目录移至别处备份，再重新生成。位置为 '+dir);
}

function matches(file,entry){
  const same=s=>s?.isFile()&&s.nlink===1n&&identity(s)===entry.id&&s.size===BigInt(entry.size);
  if(!same(stat(file)))return false;
  const fd=fs.openSync(file,readFlags);
  try{
    return same(fs.fstatSync(fd,{bigint:true}))&&hash(fs.readFileSync(fd))===entry.hash&&same(stat(file));
  }finally{fs.closeSync(fd)}
}

function verify(dir,{id,files}){
  if(!id||directoryId(dir)!==id)throw conflict(dir);
  const names=new Set(fs.readdirSync(dir));
  for(const entry of files){
    if(!validName(entry.name)||!names.delete(entry.name)||!matches(path.join(dir,entry.name),entry))throw conflict(dir);
  }
  if(names.size||directoryId(dir)!==id)throw conflict(dir);
}

export function indexDocuments(guide){
  const files={[overview]:guide.overview};
  for(const domain of guide.domains)if(domain.file)files[domain.file]=domain.text;
  return files;
}

export function verifyPublishedIndex(manager,guide){
  const {saved,dir}=scope(manager,guide.repoId,guide.agentId);
  if(!saved||!isDeepStrictEqual(documents(indexDocuments(guide)),saved.files.map(({id,...entry})=>entry)))
    throw Error('专项手册与当前可用技能或规则不一致，请重新核对并保存索引。');
  checkParent(manager,saved.parentId);
  verify(dir,saved);
  return dir;
}

function locations(manager,{key,token}){
  if(!/^[a-f0-9]{64}$/.test(key)||!/^[a-f0-9-]{36}$/.test(token))throw Error('索引事务路径无效');
  const parent=parentOf(manager);
  return {dir:path.join(parent,key),stage:path.join(parent,'.pending-'+token),backup:path.join(parent,'.backup-'+token)};
}

// A single operation describes both renames. Recovery can restart after either
// reverse rename, even if the old directory is already back at its original path.
export function undoIndexStage(manager,op){
  if(!op.previousId&&!stat(parentOf(manager)))return;
  checkParent(manager,op.parentId);
  const {dir,stage,backup}=locations(manager,op);
  if(!op.id)return;
  if(directoryId(dir)===op.id){
    if(op.previousId&&directoryId(backup)!==op.previousId)
      throw Error('原索引备份已被移走或替换，请核对 '+backup);
    if(stat(stage))throw Error('索引恢复位置已被占用，请保留原目录并检查 '+stage);
    fs.renameSync(dir,stage);
  }
  if(op.previousId&&stat(backup)){
    if(stat(dir)||directoryId(backup)!==op.previousId)throw Error('索引恢复冲突，原备份位于 '+backup);
    fs.renameSync(backup,dir);
  }
  if(!stat(stage))return;
  const preserved='索引临时目录中有无法核实归属的内容，已保留在 '+stage;
  if(directoryId(stage)!==op.id)return preserved;
  const entries=new Map(op.files.map(entry=>[entry.name,entry]));
  for(const name of fs.readdirSync(stage)){
    const entry=entries.get(name),file=path.join(stage,name);
    if(!entry||!validName(name)||!matches(file,entry))return preserved;
  }
  for(const entry of op.files){
    if(!validName(entry.name)||directoryId(stage)!==op.id)return preserved;
    const file=path.join(stage,entry.name);
    if(!stat(file))continue;
    if(!matches(file,entry))return preserved;
    fs.unlinkSync(file);
  }
  if(directoryId(stage)!==op.id)return preserved;
  try{fs.rmdirSync(stage)}
  catch(error){if(error.code==='ENOTEMPTY')return preserved;throw error}
}

// Record the complete manifest once before publishing. An interrupted draft
// without a durable manifest is kept rather than recursively removed.
function replace(manager,key,parentId,previous,entries,files){
  const op={type:'indexStage',key,token:randomUUID(),parentId,previousId:previous?.id,id:null,files:[]};
  const {stage,dir,backup}=locations(manager,op);
  manager.record(op);
  checkParent(manager,parentId);
  fs.mkdirSync(stage,{mode:0o700});
  op.id=directoryId(stage);
  if(!op.id)throw conflict(stage);
  manager.flushJournal();
  for(const entry of entries){
    checkParent(manager,parentId);
    if(directoryId(stage)!==op.id)throw conflict(stage);
    const file=path.join(stage,entry.name),fd=fs.openSync(file,'wx',0o600);
    try{
      op.files.push({...entry,id:identity(fs.fstatSync(fd,{bigint:true}))});
      fs.writeFileSync(fd,files[entry.name]);
      fs.fsyncSync(fd);
    }finally{fs.closeSync(fd)}
  }
  checkParent(manager,parentId);
  manager.flushJournal();
  verify(stage,op);
  if(previous){
    verify(dir,previous);
    if(stat(backup))throw conflict(backup);
    fs.renameSync(dir,backup);
    verify(backup,previous);
  }
  checkParent(manager,parentId);
  if(stat(dir))throw conflict(dir);
  fs.renameSync(stage,dir);
  verify(dir,op);
  return {parentId,id:op.id,files:op.files};
}

export function publishIndex(manager,{repoId,agentId,revision,settings,files,labels}){
  if(fs.realpathSync(manager.root)!==manager.root)
    throw Error('应用数据根目录已被替换，请恢复原路径后重试。位置为 '+manager.root);
  return manager.tx(()=>{
    const {key,saved,dir,file}=scope(manager,repoId,agentId);
    if(revision!==(saved?.revision??0)||!Number.isSafeInteger(revision)||
       manager.db.prepare("SELECT json_extract(json,'$.lastTx') AS id FROM state WHERE id=1").get()?.id!==manager.state.lastTx)
      throw Error('索引版本已变化，请重新读取后再试。');
    const entries=documents(files),parent=parentOf(manager);
    const expected=manager.state.skillIndexes?.[0]?.parentId;
    if(!expected&&!stat(parent))manager.mkdir(parent);
    const parentId=expected??directoryId(parent);
    checkParent(manager,parentId);
    const occupied=stat(dir);
    if(occupied&&!saved)throw conflict(dir);
    const previous=occupied?saved:null;
    if(previous){
      if(previous.parentId!==parentId)throw conflict(dir);
      verify(dir,previous);
    }
    const reuse=previous&&isDeepStrictEqual(entries,previous.files.map(({id,...entry})=>entry));
    if(reuse&&isDeepStrictEqual(saved.settings,settings)&&isDeepStrictEqual(saved.labels,labels))return {revision,path:file};
    const manifest=reuse?previous:replace(manager,key,parentId,previous,entries,files);
    const record={...manifest,repoId,agentId,revision:revision+1,settings:structuredClone(settings),labels};
    if(saved)Object.assign(saved,record);
    else (manager.state.skillIndexes??=[]).push(record);
    return {revision:record.revision,path:file};
  });
}
