import {syncPreviousLocation} from './suite-storage.mjs';
import {undoIndexStage} from './index-files.mjs';
import {undoDomainEntry} from './domain-entries.mjs';
import {undoRunFile} from './run-files.mjs';
import {syncSiblings,upgradeSiblingLinks} from './sibling-links.mjs';
import {capture,flushHistory} from './history.mjs';
import {beginEnrollment,finishEnrollment,undoDetach} from './detach.mjs';
import {migrate,Personal,stateJSON,loadCollections,saveCollections} from './personal.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { parseSkillMetadata } from './metadata.mjs';
import {menuNodes,menuOrderKey} from './menu-order.mjs';

import {excludedSource,validCategory,validName,validateTarget,
  restoreNested,canClassify,stopClassifications} from './organization.mjs';

import {indexLegacyPlugins} from './skill-catalog.mjs';
import {overlapsDirectory,requireWithdrawnEntries} from './domain-identity.mjs';
import {scanRepositories} from './repository-scan.mjs';
import {exists,identity,statIdentity,within,metadataLimit,readFlags,metadata,readBody,repairFiles,digest} from './skill-files.mjs';
export {digest};

const id=()=>crypto.randomUUID();
function verifyParent(entry,verifiedParents) {
  const parent = path.dirname(entry);
  if (verifiedParents?.has(parent)) return;
  if (fs.realpathSync(parent) !== parent) throw Error('共享入口的父目录已变化：' + parent);
  verifiedParents?.add(parent);
}

export class EditConflict extends Error {
  constructor() {
    super('技能正文已变化，未覆盖新版本。请核对磁盘版本与草稿后再合并修改。');
  }
}

export function bodyVersion(body) {
  return crypto.createHash('sha256').update(body).digest('hex');
}

export class Manager {
  constructor({root=path.join(os.homedir(),'Library/Application Support/SkillManager'),home=os.homedir()}={}){
    this.root=path.resolve(root);this.home=home;fs.mkdirSync(this.root,{recursive:true,mode:0o700});this.root=fs.realpathSync(this.root);
    this.db=new DatabaseSync(path.join(this.root,'manager.sqlite'));this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL)');
    try {migrate(this.db,this.root);this.personal=new Personal(this.db)}
    catch(error){this.close();throw error}
    this.journal=path.join(this.root,'transaction.json');
    this.reloadCommittedState();
    if(!this.state.repos.length)this.createRepo('默认仓库','default');this.defaultRepoId=this.state.repos[0].id;
  }
  reloadCommittedState(){
    const row=this.db.prepare('SELECT json FROM state WHERE id=1').get();
    this.state=row?JSON.parse(row.json):{repos:[],categories:[],skills:[],agents:[],refs:[],jobs:[],batches:[],sessions:[],events:[],lastTx:null};
    loadCollections(this.db,this.state);
    this.state.jobs??=[];this.state.batches??=[];
    this.state.menuOrder??={};
    this.state.trash??=[];
    this.state.unifiedRepoIds??=[];
    this.state.preferences={autoDiscover:true,autoClassify:true,theme:'system',textSize:'default',density:'compact',shortcut:'default',menuBar:true,...this.state.preferences};
    this.state.organizations??=[];this.state.importIssues??=[];
    this.recover();
    upgradeSiblingLinks(this);
    for(const c of this.state.categories)delete c.identity;
    for(const op of this.state.organizations){
      for(const layout of [op.before,op.after])for(const item of layout?.skills??[])delete item.path;
    }
    this.personal.load(this.state);
    indexLegacyPlugins(this.state,this.home);
  }
  close(){if(this.db){this.db.close();this.db=null}}
  save(before){
    saveCollections(this.db,this.state,before);
    this.db.prepare('INSERT INTO state(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(stateJSON(this.state))
  }
  // Serialize synchronously. Call snapshot() to retain a view across a write.
  publicState(){
    const {plugins,pluginCategories,legacyPluginIds,enrollments,healthResolutions,skillIndexes,domainEntries,retiredDomainEntries,organizations,...state}=this.state;
    const verifiedParents=new Set();
    return {...state,root:this.root,
      organizations:organizations.map(({id,repoId,label,time,undone})=>({id,repoId,label,time,undone})),
      referenceIssues:state.refs.flatMap(r=>{
        try{this.checkRef(r,verifiedParents);return []}
        catch(e){return [{path:r.path,agentId:r.agentId,error:e.message}]}
      })};
  }
  snapshot(){return structuredClone(this.publicState())}
  recover(){if(!exists(this.journal))return;const j=JSON.parse(fs.readFileSync(this.journal,'utf8'));if(j.id!==this.state.lastTx)this.undo(j);fs.unlinkSync(this.journal)}
  undo(j){
    const warnings=[],failures=[];
    for(const op of [...j.ops].reverse()){
      if(op.type==='runFile'){
        const warning=undoRunFile(this,op);
        if(warning)warnings.push(warning);
        continue;
      }
      if(op.type==='domainEntry'){
        const warning=undoDomainEntry(this,op);
        if(warning)warnings.push(warning);
        continue;
      }
      if(op.type==='indexStage'){
        const warning=undoIndexStage(this,op);
        if(warning)warnings.push(warning);
        continue;
      }
      if(op.type==='detach'){
        try{
          const warning=undoDetach(op);
          if(warning)warnings.push(warning);
        }catch(error){failures.push(error.message)}
        continue;
      }
      if(op.type==='body'&&exists(op.p)){
        this.safe(path.dirname(op.p));
        const current=identity(op.p);
        if(current===op.original)continue;
        if(current!==op.identity)throw Error('正文已由外部程序替换，已保留原备份：'+op.backup);
        const saved=path.join(path.dirname(op.backup),'recovered.md');
        let unchanged=false;
        try{unchanged=bodyVersion(readBody(path.dirname(op.p)))===op.version}catch{}
        if(unchanged)fs.unlinkSync(op.p);
        else{
          this.safe(saved);
          if(exists(saved))throw Error('另存位置已被占用：'+saved);
          fs.renameSync(op.p,saved);
          warnings.push('已另存恢复期间修改的正文：'+saved);
        }
      }
      if(op.type==='mkdir'){if(exists(op.p)&&fs.readdirSync(op.p).length===0)fs.rmdirSync(op.p)}
      if(op.type==='copy'&&op.identity&&exists(op.p)){if(identity(op.p)!==op.identity)throw Error(`恢复归属冲突：${op.p}`);fs.rmSync(op.p,{recursive:true})}
      if(op.type==='rename'&&exists(op.to)){if(exists(op.from)||identity(op.to)!==op.identity)throw Error(`恢复冲突：${op.to}`);fs.renameSync(op.to,op.from)}
      if(op.type==='link'&&exists(op.p)){if(!fs.lstatSync(op.p).isSymbolicLink()||fs.readlinkSync(op.p)!==op.target)throw Error(`恢复链接冲突：${op.p}`);fs.unlinkSync(op.p)}
      if(op.type==='unlink'){if(!exists(op.p))fs.symlinkSync(op.target,op.p);else if(!fs.lstatSync(op.p).isSymbolicLink()||fs.readlinkSync(op.p)!==op.target)throw Error(`恢复链接冲突：${op.p}`)}
    }
    if(warnings.length){
      for(const warning of warnings)this.event(warning);
      this.db.prepare("UPDATE state SET json=json_set(json,'$.events',json(?)) WHERE id=1").run(JSON.stringify(this.state.events));
    }
    if(failures.length)throw Error(failures.join('\n'));
    return warnings;
  }
  tx(fn, saveRelated){
    if(this.active)return fn();if(exists(this.journal))throw Error('存在尚未恢复的事务，请重启并检查恢复错误');
    const before=structuredClone(this.state);this.active={id:id(),ops:[],siblingRepos:new Set()};let committed=false;
    try{
      const value=fn();
      for(const repoId of this.active.siblingRepos)syncSiblings(this,this.repo(repoId),before);
      if(!saveRelated&&!this.active.history?.length&&!this.active.ops.length&&JSON.stringify(this.state)===JSON.stringify(before)){this.active=null;return structuredClone(value??null)}
      this.state.lastTx=this.active.id;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.save(before);
        if(this.active.history?.length)flushHistory(this);
        saveRelated?.();
        this.db.exec('COMMIT');
      }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error}
      committed=true;if(exists(this.journal))fs.unlinkSync(this.journal);this.active=null;return structuredClone(value??null)
    }
    catch(e){if(committed){this.active=null;throw Error(`变更已保存，事务日志清理失败，请重启：${e.message}`)}const j=this.active;this.state=before;try{const warnings=this.undo(j);if(warnings.length)e.message+='\n'+warnings.join('\n');if(exists(this.journal))fs.unlinkSync(this.journal)}catch(recovery){this.active=null;throw Error(`${e.message}；回滚失败：${recovery.message}`)}this.active=null;throw e}
  }
  record(op){this.active.ops.push(op);this.flushJournal()}
  flushJournal(){const tmp=this.journal+'.tmp';fs.writeFileSync(tmp,JSON.stringify({id:this.active.id,ops:this.active.ops}),{mode:0o600});fs.renameSync(tmp,this.journal)}
  safe(p){
    if(!within(this.root,p))return;
    let q=this.root,stat;
    for(const n of path.relative(this.root,p).split(path.sep).filter(Boolean)){
      q=path.join(q,n);
      stat=fs.lstatSync(q,{throwIfNoEntry:false});
      if(stat?.isSymbolicLink())throw Error(`仓库路径被替换为链接：${q}`);
    }
    return stat;
  }
  directoryIdentity(p){
    const stat=this.safe(p)??fs.lstatSync(p,{throwIfNoEntry:false});
    return stat?.isDirectory()?statIdentity(stat):null;
  }
  mkdir(p){this.safe(p);if(exists(p)){if(!fs.lstatSync(p).isDirectory())throw Error(`目录冲突：${p}`);return}this.mkdir(path.dirname(p));this.record({type:'mkdir',p});fs.mkdirSync(p)}
  rename(from,to){if(within(this.root,from))this.safe(from);this.safe(to);if(exists(to))throw Error(`目标目录冲突：${to}`);this.mkdir(path.dirname(to));this.record({type:'rename',from,to,identity:identity(from)});fs.renameSync(from,to)}
  link(p,target){if(exists(p))throw Error(`引用路径冲突：${p}`);this.mkdir(path.dirname(p));this.record({type:'link',p,target});fs.symlinkSync(target,p,'dir')}
  unlink(p,target){this.checkRef({path:p,target});this.record({type:'unlink',p,target});fs.unlinkSync(p)}
  checkRef(r,verifiedParents){
    verifyParent(r.path,verifiedParents);
    if(!fs.lstatSync(r.path,{throwIfNoEntry:false})?.isSymbolicLink()||fs.readlinkSync(r.path)!==r.target)
      throw Error(`引用已被外部接管或替换：${r.path}`);
  }
  inspectReferenceRepair(r){
    verifyParent(r.path);
    const s=this.skill(r.skillId);if(s.path!==r.target)throw Error('库内位置已变化，请先恢复目录');
    const item={path:r.path,target:r.target,skillId:s.id,name:s.displayName?.trim()||s.name,current:null,status:'missing',repairable:true,changedFiles:[]};
    const localHash=digest(s.path),parent=fs.realpathSync(path.dirname(r.path));let entryIdentity=null,externalHash=null;
    if(exists(r.path)){
      const st=fs.lstatSync(r.path);entryIdentity=identity(r.path);
      if(!st.isDirectory()&&!st.isSymbolicLink())throw Error('入口已替换为普通文件，无法安全修复，请先另存该文件');
      item.current=st.isSymbolicLink()?fs.readlinkSync(r.path):r.path;
      item.kind=st.isSymbolicLink()?'link':'directory';
      if(fs.existsSync(r.path)){
        if(!fs.statSync(r.path).isDirectory()||!fs.existsSync(path.join(r.path,'SKILL.md')))throw Error('当前目标不是完整技能目录，无法安全备份');
        externalHash=digest(r.path);item.status=externalHash===localHash?'identical':'different';
        if(item.status==='different'){
          const local=repairFiles(s.path),external=repairFiles(r.path);
          item.changedFiles=[...new Set([...local.keys(),...external.keys()])].sort().filter(k=>local.get(k)!==external.get(k)).map(k=>({path:k,kind:!local.has(k)?'external-only':!external.has(k)?'library-only':'changed'}));
        }
      }
    }
    item.fingerprint=crypto.createHash('sha256').update(JSON.stringify({r,s,localHash,parent,entryIdentity,externalHash,current:item.current,kind:item.kind})).digest('hex');return item;
  }
  previewReferenceRepair({repoId}={}){
    this.repo(repoId);const items=[];
    for(const r of this.state.refs.filter(r=>this.skill(r.skillId).repoId===repoId)){
      try{this.checkRef(r);continue}catch{}
      try{items.push(this.inspectReferenceRepair(r))}catch(e){items.push({path:r.path,target:r.target,skillId:r.skillId,name:this.state.skills.find(s=>s.id===r.skillId)?.name||'技能',status:'blocked',repairable:false,error:e.message,changedFiles:[]})}
    }
    this.repairPreviews??=new Map();for(const [key,value] of this.repairPreviews)if(value.expiresAt<Date.now())this.repairPreviews.delete(key);
    if(this.repairPreviews.size>=8)this.repairPreviews.delete(this.repairPreviews.keys().next().value);
    const preview={id:id(),repoId,expiresAt:Date.now()+10*60*1000,items};this.repairPreviews.set(preview.id,preview);
    return structuredClone({...preview,items:items.map(({fingerprint,...item})=>item)});
  }
  repairReferences({previewId,paths}={}){return this.tx(()=>{
    const preview=this.repairPreviews?.get(previewId);
    if(!preview||preview.expiresAt<Date.now())throw Error('修复预览已失效，请重新预览');
    if(!Array.isArray(paths)||!paths.length||new Set(paths).size!==paths.length)throw Error('请选择需要修复的引用');
    const selected=paths.map(p=>{
      const item=preview.items.find(x=>x.path===p),r=this.state.refs.find(x=>x.path===p);
      if(!item?.repairable||!r)throw Error('该引用不在可安全修复的预览中');
      if(this.skill(r.skillId).repoId!==preview.repoId||this.inspectReferenceRepair(r).fingerprint!==item.fingerprint)throw Error('技能内容或共享位置已变化，请重新预览');return {item,r};
    });
    const base=path.join(this.root,'backups','reference-repair-'+id()),backups=[];
    for(const {item,r} of selected){
      const folder=path.join(base,String(backups.length+1)),entry=path.join(folder,path.basename(r.path));let externalCopy=null;
      if(item.status==='different'&&item.kind==='link'){
        externalCopy=path.join(folder,'external-version');this.mkdir(folder);const op={type:'copy',p:externalCopy,identity:null};this.record(op);fs.mkdirSync(externalCopy);op.identity=identity(externalCopy);this.flushJournal();fs.cpSync(fs.realpathSync(r.path),externalCopy,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});
        if(digest(externalCopy)!==digest(r.path))throw Error('外部版本备份不一致，已停止修复');
      }
      // Check again immediately before the mutation, including content copied above.
      if(this.inspectReferenceRepair(r).fingerprint!==item.fingerprint)throw Error('技能内容或共享位置已变化，请重新预览');
      if(exists(r.path))this.rename(r.path,entry);this.link(r.path,r.target);
      backups.push({path:r.path,entry:item.kind?entry:null,externalCopy});
    }
    this.event(`已恢复 ${backups.length} 个共享位置；原入口与不同版本备份：${base}`);this.repairPreviews.delete(previewId);return {count:backups.length,backupPath:base,backups};
  })}
  event(message){this.state.events.unshift({id:id(),time:new Date().toISOString(),message});this.state.events=this.state.events.slice(0,100)}
  repo(repoId){const r=this.state.repos.find(x=>x.id===repoId);if(!r)throw Error('仓库不存在');return r}
  category(categoryId){const c=this.state.categories.find(x=>x.id===categoryId);if(!c)throw Error('分类不存在');return c}
  checkSkillDirectory(s){
    const current=this.directoryIdentity(s.path);
    if(!current||current!==s.identity)throw Error('技能目录身份已经变化，请先扫描');
  }
  skill(skillId){const s=this.state.skills.find(x=>x.id===skillId);if(!s)throw Error('技能不存在');this.checkSkillDirectory(s);return s}
  checkStoredSkill(skill){
    const repo=this.repo(skill.repoId);
    if(!within(repo.path,skill.path)||skill.path===repo.path||path.basename(skill.path)!==skill.slug||
       path.resolve(skill.path)!==skill.path)throw Error('技能不在登记的仓库位置：'+skill.name);
    this.checkSkillDirectory(skill);
  }
  checkRepoName(name,exceptId){
    if(typeof name!=='string'||!name.trim())throw Error('请输入仓库名称');
    if(name.length>120)throw Error('仓库名称最多 120 个字符');
    if(name!==name.trim())throw Error('仓库名称首尾不能有空格');
    try{validName(name)}catch{throw Error('仓库名称不能以点开头、包含斜杠或控制字符，也不能使用 SKILL.md')}
    if(this.state.repos.some(r=>r.id!==exceptId&&r.name===name))throw Error('仓库名称已存在，请换一个名称');
  }
  renameRepo(repoId,name){return this.tx(()=>{
    const repo=this.repo(repoId);
    if(repo.name===name)return repo;
    this.checkRepoName(name,repo.id);
    this.event(`仓库「${repo.name}」已重命名为「${name}」`);
    repo.name=name;
    return repo;
  })}
  createRepo(name,repoId=id()){return this.tx(()=>{this.checkRepoName(name);if(typeof repoId!=='string'||! /^(default|[a-f0-9-]{36})$/.test(repoId)||this.state.repos.some(x=>x.id===repoId))throw Error('仓库 ID 无效或重复');const r={id:repoId,name,path:path.join(this.root,'repositories',repoId),treeVersion:0};this.mkdir(r.path);this.state.repos.push(r);return r})}
  createCategory({repoId,name,parentId=null}){return this.tx(()=>{
    const r=this.repo(repoId);
    validCategory(name);
    validateTarget(this,parentId,repoId);
    if(this.state.categories.some(x=>x.repoId===repoId&&x.parentId===parentId&&x.name===name))throw Error('同级分类已存在');
    const c={id:id(),repoId,name,parentId};
    this.state.categories.push(c);
    r.treeVersion++;
    return c;
  })}
  ensureCategories(repoId,names){let parentId=null;for(const name of names){validCategory(name);const c=this.state.categories.find(x=>x.repoId===repoId&&x.parentId===parentId&&x.name===name)||this.createCategory({repoId,name,parentId});parentId=c.id}return parentId}
  updateCategory(categoryId,patch){return this.tx(()=>{
    const c=this.category(categoryId),name=patch.name??c.name,parentId=patch.parentId===undefined?c.parentId:patch.parentId;
    if(name===c.name&&parentId===c.parentId)return c;
    validCategory(name);
    validateTarget(this,parentId,c.repoId,c.id);
    if(this.state.categories.some(x=>x.id!==c.id&&x.repoId===c.repoId&&x.parentId===parentId&&x.name===name))throw Error('同级分类已存在');
    c.name=name;
    c.parentId=parentId;
    delete c.scanError;
    this.repo(c.repoId).treeVersion++;
    this.repo(c.repoId).layoutToken=id();
    this.invalidateTree(c.repoId);
    return c;
  })}
  invalidateTree(repoId){
    for(const b of this.state.batches)if(b.repoId===repoId&&b.status==='running'&&b.treeVersion!==this.repo(repoId).treeVersion)
      this.releaseBatch(b,'cancelled');
  }
  deleteCategory(categoryId){return this.tx(()=>{
    const c=this.category(categoryId),repo=this.repo(c.repoId);
    if(this.state.categories.some(x=>x.parentId===c.id)||this.state.skills.some(s=>s.categoryId===c.id))throw Error('只能删除空分类');
    this.state.categories=this.state.categories.filter(x=>x.id!==c.id);
    delete this.state.menuOrder[menuOrderKey(c.repoId,'skills',c.id)];
    const order=menuOrderKey(c.repoId,'skills',c.parentId);
    if(this.state.menuOrder[order])this.state.menuOrder[order]=this.state.menuOrder[order].filter(key=>key!=='category:'+c.id);
    repo.treeVersion++;
    repo.layoutToken=id();
    this.invalidateTree(c.repoId);
  })}
  moveMenuNode({repoId,section='skills',kind,id:nodeId,parentId=null,beforeKey=null}){return this.tx(()=>{
    if(section!=='skills'||!['category','skill'].includes(kind))throw Error('仅支持技能与技能分类');this.repo(repoId);
    const list=kind==='category'?this.state.categories:this.state.skills;
    const node=list.find(x=>x.id===nodeId);if(!node||node.repoId!==repoId)throw Error('标签不属于当前仓库');
    const previousParent=kind==='category'?node.parentId:node.categoryId,key=`${kind}:${node.id}`;
    validateTarget(this,parentId,repoId);
    if(beforeKey!==null&&!menuNodes(this.state,repoId,section,parentId).some(n=>n.key===beforeKey&&n.key!==key))throw Error('目标排序位置已变化');
    if(parentId!==previousParent){
      if(kind==='category')this.updateCategory(node.id,{parentId});else this.moveSkill(node.id,parentId,true);
    }
    const oldKey=menuOrderKey(repoId,section,previousParent);if(this.state.menuOrder[oldKey])this.state.menuOrder[oldKey]=this.state.menuOrder[oldKey].filter(k=>k!==key);
    const siblings=menuNodes(this.state,repoId,section,parentId).map(n=>n.key).filter(k=>k!==key),position=beforeKey===null?siblings.length:siblings.indexOf(beforeKey);
    this.repo(repoId).layoutToken=id();siblings.splice(position,0,key);this.state.menuOrder[menuOrderKey(repoId,section,parentId)]=siblings;return {id:node.id,parentId};
  })}
  validateRefs(skillId){for(const r of this.state.refs.filter(x=>x.skillId===skillId))this.checkRef(r)}
  retarget(s){for(const r of this.state.refs.filter(x=>x.skillId===s.id)){if(r.target===s.path)continue;this.unlink(r.path,r.target);this.link(r.path,s.path);r.target=s.path}}
  moveSkill(skillId,categoryId,manual=true){return this.tx(()=>{
    const s=this.skill(skillId);
    if(s.categoryId===categoryId)return s;
    validateTarget(this,categoryId,s.repoId);
    s.categoryId=categoryId;
    s.manual=manual;
    this.repo(s.repoId).layoutToken=id();
    if(manual)stopClassifications(this,new Set([s.id]));
    return s;
  })}
  queue(s,index){
    if(s.manual||s.readOnly)return false;
    if(!canClassify(this,s,index)){s.awaitingClassification=true;return false}
    delete s.awaitingClassification;
    const active=job=>job.status==='pending'||job.status==='running';
    if(index){
      index.queued??=new Set(this.state.jobs.filter(active).map(job=>job.skillId));
      if(index.queued.has(s.id))return false;
      index.queued.add(s.id);
    }else if(this.state.jobs.some(job=>job.skillId===s.id&&active(job)))return false;
    this.state.jobs.push({id:id(),repoId:s.repoId,skillId:s.id,status:'pending',createdAt:Date.now()});
    return true;
  }
  unlockSkills(skillIds){return this.tx(()=>{
    const skills=this.selectSkills(skillIds);
    let count=0,queued=0;
    for(const skill of skills){
      this.checkSkillDirectory(skill);
      if(!skill.manual)continue;
      skill.manual=false;
      skill.revision++;
      count++;
      if(this.queue(skill))queued++;
    }
    return {count,queued};
  })}
  unlock(skillId){return this.tx(()=>{this.unlockSkills([skillId]);return this.skill(skillId)})}
  sharedSourceDirs(agentId,dirs,repoId=null){
    const registered=new Map();
    for(const other of this.state.agents){
      if(other.id===agentId)continue;
      for(const source of other.sourceDirs){
        const actual=exists(source)?fs.realpathSync.native(source):source;
        if(other.repoId!==repoId&&dirs.some(d=>within(actual,d)||within(d,actual)))throw Error('共享加载目录不能关联不同仓库');
        registered.set(actual,source);
      }
    }
    // Legacy references may use a different spelling on case-insensitive volumes.
    return dirs.map(d=>registered.get(d)??d);
  }
  connectAgent(agentId,{name=agentId,kind='generic',sourceDirs,repoId,independentRepoName,unifyWith}={}){return this.tx(()=>{
    if(unifyWith!==undefined){
      if(independentRepoName===undefined||!Array.isArray(unifyWith)||!unifyWith.length||new Set(unifyWith).size!==unifyWith.length)throw Error('请为新仓库选择要关联的已有仓库');
      if(!this.state.unifiedRepoIds.every(id=>unifyWith.includes(id)))throw Error('接入时须保留已关联的仓库，请先在统一管理中调整关联范围');
      for(const id of unifyWith)this.repo(id);
    }
    if(independentRepoName!==undefined){
      if(repoId!==undefined)throw Error('新建独立仓库和选择已有仓库只能选一项');
      repoId=this.createRepo(independentRepoName).id;
    }else if(repoId===undefined)repoId=this.defaultRepoId;
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(agentId))throw Error('Agent ID 无效');this.repo(repoId);if(!Array.isArray(sourceDirs)||!sourceDirs.length)throw Error('请选择用户技能目录');
    const requested=sourceDirs.map(x=>path.resolve(x.replace(/^~(?=\/)/,this.home)));
    for(const d of requested){if(within(this.root,d)||within(d,this.root)||d===this.home||d==='/')throw Error('技能源目录不能与管理仓库或用户主目录重叠');if(excludedSource(d))throw Error('不能接入系统或市场目录');this.mkdir(d)}
    const dirs=[...new Set(requested.map(d=>fs.realpathSync.native(d)))];
    const root=fs.realpathSync.native(this.root),home=fs.realpathSync.native(this.home);
    for(const d of dirs)if(within(root,d)||within(d,root)||d===home||d==='/')throw Error('技能源目录与仓库或主目录重叠');
    if(dirs.some(excludedSource))throw Error('不能接入系统或市场目录');
    if(this.state.domainEntries?.some(e=>e?.directory&&e.agentId!==agentId&&dirs.some(d=>overlapsDirectory(e.directory,d))))
      throw Error('该目录正在发布 Codex 领域入口。如需共用，请先在技能索引中撤下相应入口。');
    const old=this.state.agents.find(x=>x.id===agentId);if(old)throw Error('Agent 已接入，请使用切换仓库');
    const a={id:agentId,name,kind,sourceDirs:this.sharedSourceDirs(agentId,dirs,repoId),repoId};
    if(this.state.detachedAgents?.includes(agentId))a.enrollment=id();
    this.state.agents.push(a);
    beginEnrollment(this,a);
    this.scan({onlyRepoId:repoId,inventoryScan:this.inventoryScan});
    finishEnrollment(this,a);
    if(unifyWith!==undefined)this.setUnifiedRepos([...unifyWith,repoId]);
    this.event(`已接入 ${name}`);return a;
  })}
  sharedRepoIds(repoId){
    const ids=this.state.unifiedRepoIds;
    return ids.includes(repoId)?ids:[repoId];
  }
  // Only access changes. Every skill, category, and job keeps its original repository.
  setUnifiedRepos(repoIds){return this.tx(()=>{
    if(!Array.isArray(repoIds)||repoIds.length===1||new Set(repoIds).size!==repoIds.length)throw Error('请至少选择两个不同的仓库，或取消全部关联');
    const names=repoIds.map(id=>this.repo(id).name);
    const old=this.state.unifiedRepoIds;
    if(repoIds.length===old.length&&repoIds.every(id=>old.includes(id)))return {repoIds:old};
    const codex=this.state.agents.find(a=>a.id==='codex');
    if(codex&&old.includes(codex.repoId)){
      const next=repoIds.includes(codex.repoId)?repoIds:[codex.repoId];
      requireWithdrawnEntries(this.state,codex.id,old.filter(id=>!next.includes(id)));
    }
    const affected=new Set([...old,...repoIds]);
    this.state.unifiedRepoIds=[...repoIds];
    const catalog=this.state.catalog;
    if(catalog&&affected.has(catalog.repoId)){
      const visible=this.sharedRepoIds(catalog.repoId);
      const detached=this.state.repos.filter(r=>affected.has(r.id)&&!visible.includes(r.id));
      for(const skill of this.state.skills){
        if(!detached.some(r=>r.id===skill.repoId))continue;
        delete skill.codexStatus;
        delete skill.lastCodexStatus;
        delete skill.codexConfirmedAt;
        if(skill.awaitingClassification)this.queue(skill);
      }
      catalog.items=catalog.items.filter(item=>!detached.some(r=>within(r.path,item.path)));
    }
    const deferSharing=this.inventoryScan&&this.state.agents.some(a=>a.id==='codex'&&repoIds.includes(a.repoId));
    this.syncLinks(this.state.agents.filter(a=>affected.has(a.repoId)),{deferSharing});
    this.event(repoIds.length?'已统一管理仓库：'+names.join('、'):'已解除仓库关联，恢复独立管理');
    return {repoIds};
  })}
  canShare(agent,skill){
    if(agent.repoId===skill.repoId)return true;
    if(!this.sharedRepoIds(agent.repoId).includes(skill.repoId))return false;
    // Codex needs its own entry to read the enabled flag on the next inventory refresh.
    return agent.id==='codex'||!['disabled','missing'].includes(skill.codexStatus);
  }
  syncLinks(agents=this.state.agents,{deferSharing=false}={}){
    const byAgent=new Map(agents.map(a=>[a.id,a]));
    const bySkill=new Map(this.state.skills.map(s=>[s.id,s]));
    this.state.refs=this.state.refs.filter(r=>{
      const agent=byAgent.get(r.agentId),skill=bySkill.get(r.skillId);
      if(!agent||!skill||this.canShare(agent,skill))return true;
      if(this.sharedRepoIds(agent.repoId).includes(skill.repoId)&&(deferSharing||skill.codexStatus==='pending'||skill.scanError))return true;
      if(r.target!==skill.path||!agent.sourceDirs.some(d=>within(d,r.path)))throw Error('共享引用位置已变化：'+r.path);
      if(exists(r.path))this.unlink(r.path,r.target);
      return false;
    });
    const refsBySkill=Map.groupBy(this.state.refs,r=>r.skillId);
    // Missing entries are still reserved for repair and must not be reused by a namesake.
    const reserved=new Set(this.state.refs.map(r=>r.path));
    for(const entry of this.state.domainEntries??[])reserved.add(entry?.path);
    const skillsByRepo=Map.groupBy(this.state.skills,s=>s.repoId);
    for(const a of agents){
      const root=a.sourceDirs[0];
      if(fs.realpathSync(root)!==root)throw Error('技能源目录位置已变化：'+root);
      const peers=this.sharedRepoIds(a.repoId).filter(id=>id!==a.repoId);
      for(const repoId of [a.repoId,...peers])for(const s of skillsByRepo.get(repoId)??[]){
        if(!this.canShare(a,s)||s.scanError)continue;
        if(a.repoId!==s.repoId&&(deferSharing||s.codexStatus==='pending'))continue;
        const refs=refsBySkill.get(s.id)??[];
        if(refs.some(r=>a.sourceDirs.some(d=>within(d,r.path))))continue;
        this.checkSkillDirectory(s);
        let p=path.join(root,s.slug);
        if(reserved.has(p)||exists(p))p=path.join(root,`${s.slug}--${s.id.slice(0,8)}`);
        if(reserved.has(p))throw Error('共享引用位置已被占用：'+p);
        this.link(p,s.path);
        reserved.add(p);
        const ref={path:p,target:s.path,skillId:s.id,agentId:a.id,backup:null};
        this.state.refs.push(ref);refs.push(ref);refsBySkill.set(s.id,refs);
      }
    }
  }
  scan(options){return scanRepositories(this,options)}
  bindAgent(agentId,repoId){return this.tx(()=>{this.repo(repoId);const a=this.state.agents.find(x=>x.id===agentId);if(!a)throw Error('Agent 未接入');if(a.repoId===repoId)return a;
    requireWithdrawnEntries(this.state,agentId);
    this.sharedSourceDirs(agentId,a.sourceDirs.map(d=>exists(d)?fs.realpathSync.native(d):d));
    this.state.refs=this.state.refs.filter(r=>{
      if(!a.sourceDirs.some(d=>within(d,r.path)))return true;
      this.unlink(r.path,r.target);
      return false;
    });
    for(const b of this.state.batches)if(b.agentId===agentId&&b.status==='running')this.releaseBatch(b,'cancelled');
    if(agentId==='codex'){
      delete this.state.catalog;
      for(const skill of this.state.skills){
        delete skill.codexStatus;
        delete skill.lastCodexStatus;
        delete skill.codexConfirmedAt;
        if(skill.awaitingClassification)this.queue(skill);
      }
    }
    a.repoId=repoId;
    this.syncLinks([a],{deferSharing:agentId==='codex'&&this.inventoryScan});
    return a;
  })}
  releaseBatch(batch,status){
    batch.status=status;
    for(const job of this.state.jobs)if(job.batchId===batch.id&&job.status==='running')job.status='pending';
  }
  batchAgentBound(batch){return this.state.agents.some(a=>a.id===batch.agentId&&a.repoId===batch.repoId)}
  expire(){
    for(const b of this.state.batches){
      if(b.status!=='running')continue;
      if(!this.batchAgentBound(b))this.releaseBatch(b,'cancelled');
      else if(b.expiresAt<=Date.now())this.releaseBatch(b,'expired');
    }
  }
  activeBatch(batchId,lease){
    const b=this.state.batches.find(x=>x.id===batchId);
    return b&&b.lease===lease&&b.status==='running'&&b.expiresAt>Date.now()&&this.batchAgentBound(b)?b:null;
  }
  claim(agentId,sessionId){return this.tx(()=>{
    if(!this.state.preferences.autoClassify)return null;this.expire();const a=this.state.agents.find(x=>x.id===agentId);if(!a)throw Error('Agent 未接入');if(this.state.batches.some(x=>x.repoId===a.repoId&&x.status==='running'))return null;
    const jobs=[],materials=[];
    for (const job of this.state.jobs) {
      if (job.repoId === a.repoId && job.status === 'pending') {
        const skill=this.state.skills.find(s=>s.id===job.skillId);
        if(!canClassify(this,skill)){
          job.status='cancelled';
          if(skill&&!skill.manual)skill.awaitingClassification=true;
          continue;
        }
        try {
          this.checkSkillDirectory(skill);
          this.validateRefs(skill.id);
          const {body}=metadata(skill.path);
          if(digest(skill.path)!==skill.hash)throw Error('文件已变化，请先重新扫描');
          materials.push({id:skill.id,revision:skill.revision,hash:skill.hash,name:skill.name,
            description:skill.description.slice(0,3000),excerpt:body.slice(0,8000)});
          jobs.push(job);
        } catch(error) {
          job.status='cancelled';
          skill.awaitingClassification=true;
          skill.scanError=error.message;
        }
      }
      if (jobs.length === 12) break;
    }
    if (!jobs.length) return null;
    const b={id:id(),lease:id(),agentId,sessionId,repoId:a.repoId,treeVersion:this.repo(a.repoId).treeVersion,status:'running',expiresAt:Date.now()+10*60*1000,skills:materials,categories:this.state.categories.filter(x=>x.repoId===a.repoId)};
    // The agent gets the full reading context once. Rechecking a lease only needs
    // the original IDs, revisions and digests, including after a restart.
    const {skills, categories, ...leaseRecord} = b;
    leaseRecord.skills = skills.map(({id, revision, hash}) => ({id, revision, hash}));
    this.state.batches.push(leaseRecord);
    for(const j of jobs){j.status='running';j.batchId=b.id}return b;
  })}
  applyClassification({batchId,lease,assignments}){return this.tx(()=>{
    if(!this.state.preferences.autoClassify)throw Error('自动分类已暂停');const b=this.activeBatch(batchId,lease);if(!b)throw Error('分类租约失效');
    if(this.repo(b.repoId).treeVersion!==b.treeVersion)throw Error('分类树已经变化，任务失效，请重新领取');
    if(!Array.isArray(assignments)||assignments.length!==b.skills.length||new Set(assignments.map(x=>x.skillId)).size!==b.skills.length)throw Error('结果必须包含批次内每个技能且不得重复');
    for(const a of assignments){const expected=b.skills.find(x=>x.id===a.skillId),s=this.skill(a.skillId);if(!expected||s.repoId!==b.repoId||!canClassify(this,s)||s.revision!==expected.revision||s.hash!==expected.hash||digest(s.path)!==expected.hash)throw Error('技能已经变化或被手动调整，任务失效');this.validateRefs(s.id);if(a.categoryPath!==undefined&&(!Array.isArray(a.categoryPath)||a.categoryPath.length>40))throw Error('分类路径无效')}
    for(const a of assignments){const categoryId=a.categoryPath!==undefined?this.ensureCategories(b.repoId,a.categoryPath):a.categoryId??null;this.moveSkill(a.skillId,categoryId,false)}
    b.status='done';for(const j of this.state.jobs.filter(x=>x.batchId===b.id))j.status='done';this.event(`已自动分类 ${assignments.length} 个技能`);return {count:assignments.length};
  })}
  failBatch(batchId,lease,message='Agent 未完成分类'){return this.tx(()=>{const b=this.activeBatch(batchId,lease);if(!b)throw Error('租约无效');b.status='failed';b.error=String(message).slice(0,1000);for(const j of this.state.jobs.filter(x=>x.batchId===b.id&&x.status==='running')){j.status='failed';j.error=b.error}})}
  retry(repoId){return this.tx(()=>{
    if(repoId!==undefined)this.repo(repoId);
    this.expire();
    for(const job of this.state.jobs){
      if(job.status!=='failed'||(repoId!==undefined&&job.repoId!==repoId))continue;
      const s=this.skill(job.skillId);
      job.status=canClassify(this,s)&&!this.state.jobs.some(j=>j.skillId===s.id&&['pending','running'].includes(j.status))?'pending':'cancelled';
      if(!s.manual&&!canClassify(this,s))s.awaitingClassification=true;
      delete job.error;
    }
    return true;
  })}
  updatePersonal(skillId,patch){
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('个人信息无效');
    for(const [k,v] of Object.entries(patch)){
      if(!['displayName','note','favorite'].includes(k))throw Error('不允许修改该字段');
      if(k==='favorite'?typeof v!=='boolean':typeof v!=='string'||v.length>(k==='note'?2000:120))throw Error('个人信息长度或类型无效');
    }
    const entry=this.state.catalog?.items.find(item=>item.id===skillId);
    if(entry&&Object.keys(patch).some(key=>key!=='favorite'))throw Error('此技能由 Codex 提供，只能修改收藏状态');
    const skill=entry||this.skill(skillId);
    const favorite=()=>this.personal.favorite(skillId,patch.favorite);
    if(Object.keys(patch).length===1&&Object.hasOwn(patch,'favorite')){
      favorite();
      skill.favorite=patch.favorite;
      return structuredClone(skill);
    }
    return this.tx(()=>Object.assign(skill,patch),Object.hasOwn(patch,'favorite')?favorite:undefined);
  }
  recordUsage(skillIds){
    const ids=Array.isArray(skillIds)?skillIds:[skillIds];
    if(!ids.length)throw Error('请至少选择一个技能');
    const available=new Map([...this.state.skills,...(this.state.catalog?.items??[])].map(s=>[s.id,s]));
    const items=Array.from(new Set(ids),id=>available.get(id));
    if(items.includes(undefined))throw Error('技能不存在');
    return this.personal.record(items);
  }
  updatePreferences(patch){return this.tx(()=>{
    const choices={autoDiscover:[true,false],autoClassify:[true,false],theme:['system','light','dark'],textSize:['small','default','large'],density:['compact','comfortable'],shortcut:['default','alternate'],menuBar:[true,false]};
    if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('设置无效');
    for(const [key,value] of Object.entries(patch))if(!choices[key]?.includes(value))throw Error('设置值无效：'+key);
    Object.assign(this.state.preferences,patch);
    if(patch.autoClassify===false)for(const b of this.state.batches)if(b.status==='running')this.releaseBatch(b,'cancelled');
    return this.state.preferences;
  })}
  moveSkills(skillIds,destination=null){return this.tx(()=>{
    const categoryId=typeof destination==='object'&&destination?destination.parentId??null:destination,beforeKey=typeof destination==='object'&&destination?destination.beforeKey??null:null;
    if(!Array.isArray(skillIds)||!skillIds.length||new Set(skillIds).size!==skillIds.length)throw Error('请选择不同的技能');
    const repoId=this.skill(skillIds[0]).repoId;
    for(const skillId of skillIds)if(this.skill(skillId).repoId!==repoId)throw Error('不能跨仓库批量移动');
    validateTarget(this,categoryId,repoId);
    if(beforeKey&&skillIds.some(id=>beforeKey===`skill:${id}`))throw Error('目标排序位置属于已选技能');
    for(const skillId of skillIds)this.moveMenuNode({repoId,kind:'skill',id:skillId,parentId:categoryId,beforeKey});
    return {count:skillIds.length};
  })}
  selectSkills(skillIds,list=this.state.skills){
    if(!Array.isArray(skillIds)||!skillIds.length||new Set(skillIds).size!==skillIds.length)throw Error('请选择不同的技能');
    const byId=new Map(list.map(s=>[s.id,s]));
    const skills=skillIds.map(key=>byId.get(key));
    if(skills.some(s=>!s||s.readOnly))throw Error('技能不存在或只读，请刷新后重试');
    const scope=this.sharedRepoIds(skills[0].repoId);
    if(skills.some(s=>!scope.includes(s.repoId)))throw Error('不能跨未关联的仓库批量操作');
    return skills;
  }
  trashPath(skill){
    if(!/^[a-f0-9-]{36}$/.test(skill.id)||path.basename(skill.slug)!==skill.slug||['','.','..'].includes(skill.slug))throw Error('技能路径无效');
    return path.join(this.root,'trash',skill.id,skill.slug);
  }
  trashSkills(skillIds){return this.tx(()=>{
    const skills=this.selectSkills(skillIds),selected=new Set(skillIds),deletedAt=Date.now();
    const state=this.state;
    const refsBySkill=Map.groupBy(state.refs,r=>r.skillId);
    const queued=new Set(state.jobs.filter(j=>['pending','running'].includes(j.status)).map(j=>j.skillId));
    const removed=skills.map(skill=>{
      const destination=this.trashPath(skill);
      this.checkStoredSkill(skill);
      if(digest(skill.path)!==skill.hash)throw Error('技能文件已变化，请先扫描：'+skill.name);
      const refs=refsBySkill.get(skill.id)??[];
      for(const ref of refs){
        if(ref.target!==skill.path)throw Error('共享引用位置已变化：'+ref.path);
        if(exists(ref.path))this.unlink(ref.path,ref.target);
        else ref.missing=true;
      }
      this.active.siblingRepos.add(skill.repoId);
      syncPreviousLocation(this,skill,skill.path,true);
      this.rename(skill.path,destination);
      const nestedEntries=state.catalog?.items.filter(x=>within(skill.path,x.path))??[];
      return {...skill,originalPath:skill.path,path:destination,deletedAt,refs,nestedEntries,resumeClassification:queued.has(skill.id)};
    });
    const nested=new Set(removed.flatMap(s=>s.nestedEntries));
    if(nested.size)state.catalog.items=state.catalog.items.filter(x=>!nested.has(x));
    state.trash.unshift(...removed);
    state.skills=state.skills.filter(s=>!selected.has(s.id));
    state.refs=state.refs.filter(r=>!selected.has(r.skillId));
    for(const batch of state.batches){
      if(batch.status==='running'&&batch.skills.some(s=>selected.has(s.id)))this.releaseBatch(batch,'cancelled');
    }
    for(const job of state.jobs){
      if(selected.has(job.skillId)&&['pending','running','failed'].includes(job.status))job.status='cancelled';
    }
    for(const repoId of new Set(skills.map(s=>s.repoId)))this.repo(repoId).layoutToken=id();
    this.event(`已将 ${skills.length} 个技能移入回收站`);
    return {count:skills.length};
  })}
  restoreSkills(skillIds){return this.tx(()=>{
    const state=this.state,rows=this.selectSkills(skillIds,state.trash),selected=new Set(skillIds);
    const scope=this.sharedRepoIds(rows[0].repoId),agents=state.agents.filter(a=>scope.includes(a.repoId));
    for(const {originalPath,deletedAt,refs,nestedEntries,resumeClassification,...skill} of rows){
      const repo=this.repo(skill.repoId);
      this.checkSkillDirectory(skill);
      if(skill.path!==this.trashPath(skill)||!within(repo.path,originalPath)||path.basename(originalPath)!==skill.slug)throw Error('回收站中的技能位置已变化：'+skill.name);
      const previousHash=skill.hash,hash=digest(skill.path),changed=hash!==previousHash;
      if(changed){
        const meta=metadata(skill.path);
        Object.assign(skill,{hash,name:meta.name,description:meta.description,metadataNotice:meta.notice});
      }
      const destination=originalPath;
      if(path.resolve(destination)!==destination||repo.path===destination||
         state.skills.some(s=>within(s.path,destination)))throw Error('原位置已由其他技能占用：'+destination);
      if(skill.categoryId&&!state.categories.some(c=>c.id===skill.categoryId&&c.repoId===repo.id))skill.categoryId=null;
      this.active.siblingRepos.add(skill.repoId);
      this.rename(skill.path,destination);
      skill.path=destination;
      syncPreviousLocation(this,skill);
      if(!scope.includes(state.catalog?.repoId))delete skill.codexStatus;
      skill.revision++;
      state.skills.push(skill);
      if(changed)capture(this,skill,'external',{previousHash});
      for(const {missing,...ref} of refs){
        if(!agents.some(a=>this.canShare(a,skill)&&a.sourceDirs.some(d=>within(d,ref.path))))continue;
        if(state.domainEntries?.some(entry=>entry?.path===ref.path))throw Error('请先在技能索引中撤下占用原位置的领域入口：'+ref.path);
        if(exists(ref.path))throw Error('共享引用位置已被占用：'+ref.path);
        if(!missing){
          let parent=path.dirname(ref.path);
          while(!exists(parent))parent=path.dirname(parent);
          if(fs.realpathSync(parent)!==parent)throw Error('共享入口的父目录已变化：'+parent);
          this.link(ref.path,destination);
        }
        state.refs.push({...ref,target:destination});
      }
      if(!changed&&scope.includes(state.catalog?.repoId))restoreNested(state,nestedEntries,originalPath,skill);
      if(resumeClassification)this.queue(skill);
    }
    state.trash=state.trash.filter(s=>!selected.has(s.id));
    this.syncLinks(agents);
    for(const repoId of new Set(rows.map(s=>s.repoId)))this.repo(repoId).layoutToken=id();
    this.event(`已从回收站恢复 ${rows.length} 个技能`);
    return {count:rows.length};
  })}
  layout(repoId){return {
    token:this.repo(repoId).layoutToken||null,
    categories:this.state.categories.filter(c=>c.repoId===repoId).map(c=>({id:c.id,name:c.name,parentId:c.parentId})),
    skills:this.state.skills.filter(s=>s.repoId===repoId).map(s=>({id:s.id,categoryId:s.categoryId})),
    order:structuredClone(Object.fromEntries(Object.entries(this.state.menuOrder).filter(([key])=>JSON.parse(key)[0]===repoId)))
  }}
  organize({method,args}){return this.tx(()=>{
    if(!['moveSkills','moveMenuNode','updateCategory'].includes(method)||!Array.isArray(args)||args.length!==(method==='moveMenuNode'?1:2))throw Error('整理操作无效');
    let repoId,inverse;
    if(method==='moveMenuNode'){
      const n=args[0];repoId=n.repoId;
      if(n.kind==='category'){const c=this.category(n.id);inverse={method:'updateCategory',args:[c.id,{name:c.name,parentId:c.parentId}]}}
      else{const s=this.skill(n.id);inverse={method:'moves',items:[{id:s.id,categoryId:s.categoryId}]}}
    }else if(method==='updateCategory'){
      const c=this.category(args[0]);repoId=c.repoId;inverse={method:'updateCategory',args:[c.id,{name:c.name,parentId:c.parentId}]};
    }else{
      if(!Array.isArray(args[0])||!args[0].length)throw Error('请选择技能');repoId=this.skill(args[0][0]).repoId;
      inverse={method:'moves',items:args[0].map(id=>({id,categoryId:this.skill(id).categoryId}))};
    }
    this.repo(repoId);const before=this.layout(repoId);this[method](...args);const after=this.layout(repoId);
    if(JSON.stringify(before)===JSON.stringify(after))return {undoId:null};
    const record={id:id(),repoId,inverse,before,after,time:Date.now(),label:method==='updateCategory'?'调整分类':method==='moveSkills'?`移动 ${args[0].length} 个技能`:'移动或排序'};
    this.state.organizations.unshift(record);this.state.organizations=this.state.organizations.slice(0,20);this.event(record.label);return {undoId:record.id};
  })}
  undoOrganization(operationId){return this.tx(()=>{
    const op=this.state.organizations.find(o=>o.id===operationId);if(!op||op.undone)throw Error('撤销记录已过期');
    if(JSON.stringify(this.layout(op.repoId))!==JSON.stringify(op.after))throw Error('分类位置已经变化，不能覆盖后续操作；请手动移动');
    if(op.inverse.method==='moves'){
      for(const s of op.inverse.items)this.moveSkill(s.id,s.categoryId,true);
    }
    else this.updateCategory(...op.inverse.args);
    for(const key of Object.keys(this.state.menuOrder))if(JSON.parse(key)[0]===op.repoId)delete this.state.menuOrder[key];
    Object.assign(this.state.menuOrder,structuredClone(op.before.order));this.repo(op.repoId).layoutToken=op.before.token;op.undone=true;this.event('已撤销：'+op.label);return true;
  })}
  installReviewedSkill(repoId,categoryId,slug,body,copyAssets,manifest){
    if(!this.active)throw Error('请在审查事务中创建技能');
    validateTarget(this,categoryId,repoId);validCategory(slug);
    const dir=path.join(this.repo(repoId).path,slug);
    this.safe(dir);
    const file=path.join(dir,'SKILL.md'),meta=parseSkillMetadata(body,file);
    const op={type:'copy',p:dir,identity:null};
    this.record(op);
    fs.mkdirSync(dir,{mode:0o700});
    op.identity=identity(dir);
    this.flushJournal();
    fs.writeFileSync(file,body,{flag:'wx',mode:0o600});
    copyAssets(dir);
    const skill={id:id(),repoId,slug,path:dir,name:meta.name,description:meta.description,categoryId,
      manual:true,revision:1,hash:digest(dir,undefined,manifest),identity:op.identity};
    this.state.skills.push(skill);
    return skill;
  }
  readSkill(skillId){return metadata(this.skill(skillId).path).body}
  readSkillDocument(skillId,editing=false) {
    const skill=this.skill(skillId);
    this.checkSkillDirectory(skill);
    const dir=skill.path;
    const bytes = readBody(dir);
    const body=bytes.toString('utf8');
    if(editing&&bodyVersion(body)!==bodyVersion(bytes))throw Error('正文不是有效的 UTF-8 文本');
    if(!editing)parseSkillMetadata(body,path.join(dir,'SKILL.md'));
    return {body, version:bodyVersion(bytes)};
  }
  editSkill(skillId, body, version, saveRelated, context={source:'manual'}) {
    if (typeof body !== 'string' || Buffer.byteLength(body) > metadataLimit) throw Error('正文无效或过大');
    return this.tx(() => {
      const skill = this.skill(skillId);
      this.checkSkillDirectory(skill);
      const file = path.join(skill.path,'SKILL.md');
      const meta = parseSkillMetadata(body, file);
      this.safe(file);
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw Error('技能正文必须是普通文件');
      if (version !== undefined && (stat.size > metadataLimit || bodyVersion(readBody(skill.path)) !== version)) {
        throw new EditConflict();
      }
      capture(this,skill,'before',context);
      const backup = path.join(this.root,'backups',id(),'SKILL.md');
      const staged=path.join(path.dirname(backup),'pending.md');
      this.mkdir(path.dirname(backup));
      const op={type:'copy',p:staged,identity:null};
      this.record(op);
      const fd=fs.openSync(staged,'wx',stat.mode&0o777);
      try {
        op.identity=identity(staged);
        this.flushJournal();
        fs.writeFileSync(fd,body);
        fs.fchmodSync(fd,stat.mode&0o777);
      }finally{fs.closeSync(fd)}
      this.checkSkillDirectory(skill);
      const original=stat.dev+':'+stat.ino;
      if(identity(file)!==original)throw new EditConflict();
      this.rename(file,backup);
      if(identity(backup)!==original||version!==undefined&&bodyVersion(readBody(path.dirname(backup)))!==version)
        throw new EditConflict();
      this.record({type:'body',p:file,identity:op.identity,original,backup,version:bodyVersion(body)});
      fs.linkSync(staged,file);
      fs.unlinkSync(staged);
      const manifest=new Map();
      Object.assign(skill,{name:meta.name,description:meta.description,metadataNotice:meta.notice,hash:digest(skill.path,undefined,manifest)});
      if(identity(file)!==op.identity||manifest.get('SKILL.md')?.[2]!==bodyVersion(body))throw new EditConflict();
      this.active.siblingRepos.add(skill.repoId);
      delete skill.scanError;
      skill.revision++;
      capture(this,skill,context.source,{...context,manifest});
      return skill;
    },saveRelated);
  }
}
