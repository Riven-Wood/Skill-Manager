import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {exists,identity,within,digest,repairFiles} from './skill-files.mjs';
import {protectPaths} from './organization.mjs';
import {requireWithdrawnEntries} from './domain-identity.mjs';

const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const overlap=(a,b)=>within(a,b)||within(b,a);
const entries=(state,agent)=>state.enrollments?.filter(e=>e.agentId===agent.id&&agent.sourceDirs.includes(e.dir))??[];

export function beginEnrollment({state},agent){
  state.enrollments??=[];
  for(const dir of agent.sourceDirs){
    if(entries(state,agent).some(e=>e.dir===dir))continue;
    state.enrollments.push({agentId:agent.id,dir,identity:identity(dir),time:Date.now()});
  }
  if(state.detachedAgents)state.detachedAgents=state.detachedAgents.filter(id=>id!==agent.id);
}

export function finishEnrollment({state},agent){
  const skills=new Map(state.skills.map(s=>[s.id,s]));
  for(const entry of entries(state,agent)){
    if(entry.originals)continue;
    entry.originals=[];
    entry.unconfirmed=state.importIssues.filter(i=>within(entry.dir,i.path)).map(i=>i.path);
    for(const ref of state.refs){
      if(!within(entry.dir,ref.path)||ref.agentId!==agent.id||!ref.backup)continue;
      const {path,skillId,backup}=ref,skill=skills.get(skillId);
      const stat=fs.lstatSync(backup);
      entry.originals.push({path,skillId,name:skill.name,backup,identity:identity(backup),
        hash:skill.hash,mode:stat.mode&0o777,link:stat.isSymbolicLink()?fs.readlinkSync(backup):null});
    }
  }
}

function inspectTree(dir){
  const stat=fs.lstatSync(dir);
  if(!stat.isDirectory())throw Error('技能目录已被替换：'+dir);
  let bytes=0;
  const versions=createHash('sha256');
  const hash=digest(dir,(_,s)=>{
    if(s.isFile())bytes+=s.size;
    versions.update(JSON.stringify([s.dev,s.ino,s.ctimeMs,s.mtimeMs]));
  });
  return {hash,version:versions.digest('hex'),mode:stat.mode&0o777,bytes};
}

function inspectBackup(manager,original){
  const {backup,link}=original;
  if(!within(path.join(manager.root,'backups'),backup))throw Error('备份路径无效');
  manager.safe(path.dirname(backup));
  if(!exists(backup)||identity(backup)!==original.identity)throw Error('首次备份已移走或替换');
  if(link!==null){
    if(!fs.lstatSync(backup).isSymbolicLink()||fs.readlinkSync(backup)!==link)throw Error('原链接已被修改');
    const target=path.isAbsolute(link)?link:path.dirname(original.path)+path.sep+link;
    if(!fs.existsSync(target))throw Error('原链接目标已失效：'+target);
    const source=fs.realpathSync.native(target);
    if(!fs.statSync(path.join(source,'SKILL.md'),{throwIfNoEntry:false})?.isFile())
      throw Error('原链接目标已失效：'+target);
    return {source,link,...inspectTree(source)};
  }
  const tree=inspectTree(backup);
  if(tree.hash!==original.hash||tree.mode!==original.mode)throw Error('首次备份内容或权限已变化');
  return {source:backup,link:null,...tree};
}

function differences(before,after){
  if(before.hash===after.hash&&before.mode===after.mode)return [];
  const a=repairFiles(before.source),b=repairFiles(after.source);
  const changed=[];
  if(before.mode!==after.mode)changed.push('技能目录权限已变更');
  for(const key of new Set([...a.keys(),...b.keys()])){
    if(a.get(key)===b.get(key))continue;
    changed.push((!b.has(key)?'已删除 · ':!a.has(key)?'已新增 · ':'已修改 · ')+key);
  }
  return changed;
}

function inspectEntry(manager,agent,mode,ref,original,skills,unknown){
  const target=ref?.path??original.path;
  const skill=skills.get(ref?.skillId),initial=skills.get(original?.skillId);
  const item={path:target,skillId:ref?.skillId,name:skill?.name??original?.name??path.basename(target),
    repo:manager.state.repos.find(r=>r.id===skill?.repoId)?.name,originalName:original?.name,
    origin:unknown?'unknown':original&&(!ref||ref.skillId===original.skillId)?'original':skill?.repoId!==agent.repoId?'shared':'added',
    shared:!!skill&&skill.repoId!==agent.repoId,backup:original?.backup,importBackup:ref?.backup,
    target:ref?.target,action:ref?(mode==='keep'?'copy':'unlink'):'none'};
  if(mode==='restore'&&original)item.action=original.link===null?'restore':'link';
  if(ref?.backup&&ref.backup!==item.backup){
    try{
      if(!within(path.join(manager.root,'backups'),ref.backup))throw Error('备份路径无效');
      manager.safe(path.dirname(ref.backup));
      const stat=fs.lstatSync(ref.backup);
      item.importRecord=stat.isSymbolicLink()?{identity:identity(ref.backup),link:fs.readlinkSync(ref.backup)}:
        inspectTree(ref.backup);
    }catch(e){item.importError='导入备份不可用。'+e.message}
  }
  if(original){
    try{item.before=inspectBackup(manager,original)}
    catch(e){item.backupError=e.message}
  }
  try{
    const parent=path.dirname(target);
    if(fs.realpathSync(parent)!==parent)throw Error('入口父目录已被替换');
    item.parent=identity(parent);
    if(exists(target)){
      const stat=fs.lstatSync(target);
      item.current=stat.isSymbolicLink()?fs.readlinkSync(target):target;
      item.entry=[identity(target),stat.ctimeMs];
      if(!ref)throw Error('首次接入位置已被其他文件占用');
    }
    if(ref){
      if(ref.agentId!==agent.id||!skill||ref.target!==skill.path)throw Error('入口归属或仓库位置已变化');
      manager.checkRef(ref);
      manager.checkSkillDirectory(skill);
      item.latest={source:skill.path,...inspectTree(skill.path),revision:skill.revision};
      if(item.latest.hash!==skill.hash)throw Error('仓库内容已变化，请先重新扫描');
    }
    if(item.before&&item.latest)item.changes=differences(item.before,item.latest);
    if(mode==='restore'&&item.importError)throw Error(item.importError);
    if(mode==='restore'&&(item.backupError||unknown))throw Error(item.backupError||'缺少可靠的首次接入记录');
    if(agent.id==='codex'&&['copy','restore','link'].includes(item.action)){
      const affected=[...new Set([skill,initial].filter(Boolean))];
      if(!affected.length)throw Error('无法确认原技能的 Codex 停用设置');
      try{protectPaths(manager,affected)}catch(e){item.protection=e.message}
    }
  }catch(e){item.error=e.message}
  return item;
}

export function previewDetach(manager,{agentId,mode='keep'}={}){
  if(!['keep','restore','unlink'].includes(mode))throw Error('请选择停止管理的方式');
  const {state}=manager,agent=state.agents.find(a=>a.id===agentId);
  if(!agent)throw Error('该 Agent 已停止管理或尚未接入');
  requireWithdrawnEntries(state,agentId);
  const enrolled=entries(state,agent);
  const roots=agent.sourceDirs.map(dir=>{
    const record=enrolled.find(e=>e.dir===dir);
    const peers=state.agents.filter(a=>a.id!==agentId&&a.sourceDirs.some(other=>overlap(dir,other)||
      (exists(other)&&overlap(dir,fs.realpathSync.native(other))))).map(a=>a.name);
    const root={dir,peers,time:record?.time};
    try{
      root.identity=identity(dir);
      if(fs.realpathSync.native(dir)!==dir||!fs.lstatSync(dir).isDirectory()||
         record&&record.identity!==root.identity)throw Error('加载目录已被替换');
      if(peers.length)throw Error('与 '+peers.join('、')+' 共用加载目录，无法单独停止管理');
      if(mode==='restore'&&!record?.time)throw Error('旧版未记录首次接入清单，无法安全还原');
    }catch(e){root.error=e.message}
    return root;
  });
  const refs=new Map(),originals=new Map(enrolled.flatMap(e=>e.originals.map(row=>[row.path,row])));
  for(const ref of state.refs){
    if(agent.sourceDirs.some(dir=>within(dir,ref.path)))refs.set(ref.path,ref);
    else if(ref.agentId===agentId)throw Error('入口不在当前加载目录内：'+ref.path);
  }
  const skills=new Map(state.skills.map(s=>[s.id,s]));
  const items=[...new Set([...refs.keys(),...originals.keys()])].sort().map(p=>{
    const record=enrolled.find(e=>within(e.dir,p));
    const unknown=!record?.time||record.unconfirmed?.some(d=>within(d,p));
    return inspectEntry(manager,agent,mode,refs.get(p),originals.get(p),skills,unknown);
  });
  const tasks=state.batches.filter(b=>b.agentId===agentId&&b.status==='running')
    .map(b=>({id:b.id,type:'classify',status:b.status,count:b.skills.length}));
  tasks.push(...(manager.detachReviews?.(agentId)??[]));
  const plan={agentId,name:agent.name,repoId:agent.repoId,enrollment:agent.enrollment,mode,roots,items,tasks};
  return {...plan,previewId:fingerprint(plan)};
}

function validate(item){
  if(item.error)throw Error(item.error+' · '+(item.path??item.dir));
  if(item.protection)throw Error(item.protection);
}

function stage(manager,item){
  const op={type:'detach',p:item.path,parent:item.parent,oldTarget:item.target};
  const source=item.action==='copy'?item.latest:item.action==='restore'?item.before:null;
  if(item.action==='link')op.newLink=item.before.link;
  if(source){
    const dir=path.dirname(item.path),id=randomUUID();
    op.temp={path:path.join(dir,'.skill-manager-'+id),recovered:path.join(dir,'.skill-manager-recovered-'+id),
      hash:source.hash,mode:source.mode};
  }
  manager.record(op);
  if(source){
    checkParent(op);
    const tmp=op.temp.path;
    fs.mkdirSync(tmp,{mode:0o700});
    op.temp.identity=identity(tmp);
    manager.flushJournal();
    fs.cpSync(source.source,tmp,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});
    fs.chmodSync(tmp,source.mode);
    if(digest(tmp)!==source.hash)throw Error('正文或附属文件复制校验失败：'+item.path);
  }
  return op;
}

function install(manager,item,op){
  op.started=true;
  manager.flushJournal();
  checkParent(op);
  if(op.oldTarget){
    manager.checkRef(item);
    if(identity(op.p)!==item.entry[0]||fs.lstatSync(op.p).ctimeMs!==item.entry[1])throw Error('共享入口已被替换：'+op.p);
    fs.unlinkSync(op.p);
  }
  if(exists(op.p))throw Error('目标位置已被占用：'+op.p);
  if(op.temp){
    if(identity(op.temp.path)!==op.temp.identity)throw Error('暂存目录已被替换：'+op.temp.path);
    fs.renameSync(op.temp.path,op.p);
  }
  if(op.newLink){
    fs.symlinkSync(op.newLink,op.p,'dir');
    op.linkIdentity=identity(op.p);
    manager.flushJournal();
  }
}

function verify(item,op,restored){
  checkParent(op);
  if(op.newLink){
    if(!fs.statSync(path.join(op.p,'SKILL.md'),{throwIfNoEntry:false})?.isFile()||identity(op.p)!==op.linkIdentity||
       fs.readlinkSync(op.p)!==op.newLink)throw Error('恢复后的链接目标无效：'+op.p);
    const target=fs.realpathSync.native(op.p);
    if(!restored.has(target)){
      const tree=inspectTree(target);
      if(target!==item.before.source||tree.hash!==item.before.hash||tree.version!==item.before.version)
        throw Error('恢复过程中原链接目标发生变化：'+op.p);
    }
  }else if(op.temp){
    const source=item.action==='copy'?item.latest:item.before;
    const current=inspectTree(source.source);
    if(identity(op.p)!==op.temp.identity||digest(op.p)!==source.hash||(fs.lstatSync(op.p).mode&0o777)!==source.mode||
       current.hash!==source.hash||current.version!==source.version)
      throw Error('复制过程中内容发生变化：'+op.p);
  }else if(exists(op.p))throw Error('原入口被占用：'+op.p);
}

function release(manager,agentId){
  const {state}=manager;
  for(const batch of state.batches)if(batch.agentId===agentId&&batch.status==='running')manager.releaseBatch(batch,'cancelled');
  state.sessions=state.sessions.filter(s=>s.agentId!==agentId);
  state.refs=state.refs.filter(r=>r.agentId!==agentId);
  const agent=state.agents.find(a=>a.id===agentId);
  state.enrollments??=[];
  for(const dir of agent.sourceDirs){
    if(!entries(state,agent).some(e=>e.dir===dir))state.enrollments.push({agentId,dir,identity:identity(dir),originals:[]});
  }
  state.agents=state.agents.filter(a=>a.id!==agentId);
  state.importIssues=state.importIssues.filter(i=>i.agentId!==agentId);
  (state.detachedAgents??=[]).push(agentId);
  if(agentId==='codex'){
    const scope=manager.sharedRepoIds(agent.repoId);
    delete state.catalog;
    for(const skill of state.skills){
      if(!scope.includes(skill.repoId))continue;
      delete skill.codexStatus;
      delete skill.lastCodexStatus;
      delete skill.codexConfirmedAt;
      if(skill.awaitingClassification)manager.queue(skill);
    }
  }
}

export function detachAgent(manager,request){
  return manager.tx(()=>{
    const plan=previewDetach(manager,request);
    const {agentId,mode,items,roots}=plan;
    roots.forEach(validate);
    const paths=request.paths;
    const available=new Set(items.filter(i=>i.action==='copy').map(i=>i.path));
    if(paths!==undefined&&(mode!=='keep'||!Array.isArray(paths)||new Set(paths).size!==paths.length||
        paths.some(p=>!available.has(p))||!paths.length&&available.size))throw Error('请选择预览中的技能，或改用仅解除共享入口');
    const selected=new Set(paths??available);
    for(const item of items){
      if(item.action==='copy'&&!selected.has(item.path)){
        item.action='unlink';
        delete item.protection;
      }
      validate(item);
    }
    if(plan.previewId!==request.previewId)throw Error('文件、备份、入口或任务已变化，请重新预览');
    const space=new Map();
    for(const item of items){
      const source=item.action==='copy'?item.latest:item.action==='restore'?item.before:null;
      if(!source)continue;
      const folder=path.dirname(item.path),volume=fs.statSync(folder).dev;
      if(!space.has(volume)){
        const {bavail,bsize}=fs.statfsSync(folder);
        space.set(volume,bavail*bsize);
      }
      space.set(volume,space.get(volume)-source.bytes);
      if(space.get(volume)<0)throw Error('磁盘空间不足，未替换任何入口：'+folder);
    }
    const staged=new Map();
    try{
      for(const item of items)if(item.action!=='none')staged.set(item,stage(manager,item));
    }catch(e){
      if(e.code==='ENOSPC')throw Error('磁盘空间不足，未替换任何入口：'+e.message);
      throw e;
    }
    if([...staged.values()].some(op=>op.temp)&&previewDetach(manager,request).previewId!==plan.previewId)
      throw Error('准备副本时文件、入口或备份已变化，请重新预览');
    for(const [item,op] of staged)install(manager,item,op);
    const restored=new Set(items.filter(i=>i.action==='restore').map(i=>i.path));
    for(const [item,op] of staged)verify(item,op,restored);
    release(manager,agentId);
    const results=items.filter(i=>i.action!=='none').map(({name,path,action,originalName})=>({name:action==='restore'||action==='link'?originalName:name,path,action}));
    manager.event('已停止管理 '+plan.name+'，处理 '+results.length+' 个位置');
    return {agentId,mode,results,roots:roots.map(r=>r.dir)};
  });
}

function checkParent(op){
  const parent=path.dirname(op.p);
  if(fs.realpathSync(parent)!==parent||identity(parent)!==op.parent)throw Error('加载位置已变化：'+parent);
}

export function undoDetach(op){
  try{checkParent(op)}catch(e){return '无法确认加载目录身份，保留当前位置，请核对 '+op.p+'。'+e.message}
  let warning;
  const {p,temp,oldTarget}=op;
  if(op.started&&exists(p)){
    const stat=fs.lstatSync(p);
    const link=stat.isSymbolicLink()?fs.readlinkSync(p):null;
    if(temp&&identity(p)===temp.identity){
      let intact=false;
      try{intact=stat.isDirectory()&&(stat.mode&0o777)===temp.mode&&digest(p)===temp.hash}catch{}
      const destination=intact?temp.path:temp.recovered;
      if(exists(destination))throw Error('撤销时目标已被占用：'+destination);
      fs.renameSync(p,destination);
    }else if(link&&link!==oldTarget&&link===op.newLink&&(!op.linkIdentity||op.linkIdentity===identity(p))){
      fs.unlinkSync(p);
    }else if(!link||link!==oldTarget){
      warning='原入口已被其他程序接管，保留外部内容，请核对共享入口：'+p;
    }
  }
  if(op.started&&oldTarget&&!exists(p))fs.symlinkSync(oldTarget,p,'dir');
  if(temp&&exists(temp.path)){
    if(identity(temp.path)!==temp.identity)return '无法确认临时目录归属，已保留：'+temp.path;
    fs.rmSync(temp.path,{recursive:true});
  }
  if(temp&&exists(temp.recovered)&&identity(temp.recovered)===temp.identity)
    return '已另存退出期间修改的副本：'+temp.recovered;
  return warning;
}
