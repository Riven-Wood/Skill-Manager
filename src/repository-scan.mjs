import {syncPreviousLocation,updateSuite} from './suite-storage.mjs';
import {capture,needsHistory} from './history.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID as id} from 'node:crypto';
import {exists,identity,within,metadata,digest} from './skill-files.mjs';
import {domainIdentities} from './domain-identity.mjs';
import {classificationIndex,excluded,excludedSource,validName,relocateNested,resumeClassifications} from './organization.mjs';

function discover(root,issues,knownPaths,privateRoot){
  const found=[];if(!exists(root))return found;
  if (root !== fs.realpathSync(root)) throw Error('技能源目录位置已变化：' + root);
  if (exists(path.join(root, 'SKILL.md'))) throw Error('请选择包含多个技能的上级目录：' + root);
  function walk(p, parts = []) {
    for (const entry of fs.readdirSync(p, {withFileTypes: true})) {
      if (excluded(entry.name)) continue;
      const child = path.join(p, entry.name);
      if (knownPaths.has(child)) continue;
      try {
        const link = entry.isSymbolicLink();
        if (link && !fs.existsSync(child)) {
          issues.push({path: child, error: '目录链接已断开'});
          continue;
        }
        if (!entry.isDirectory() && !(link && fs.statSync(child).isDirectory())) continue;
        if (link) {
          const target=fs.realpathSync.native(child);
          if (excludedSource(target)||within(privateRoot,target)) continue;
        }
        if (exists(path.join(child, 'SKILL.md'))) found.push({path: child, parts});
        else if (!link) walk(child, [...parts, entry.name]);
        else issues.push({path: child, error: '分类目录是符号链接，已跳过'});
      } catch (error) {
        issues.push({path:child,error:'本次未导入。'+error.message});
      }
    }
  }walk(root);return found;
}

function registerSkill(manager,skill,{awaitInventory,classifications},manifest) {
  updateSuite(manager.repo(skill.repoId),skill);
  if (awaitInventory) skill.codexStatus='pending';
  manager.state.skills.push(skill);
  capture(manager,skill,'initial',{manifest});
  manager.queue(skill,classifications);
}

function initialCategory(manager,repoId,parts) {
  if(parts[0]==='套件')return null;
  let parentId=null,dir=manager.repo(repoId).path;
  for(const name of parts){
    dir=path.join(dir,name);
    const category=manager.state.categories.find(c=>c.repoId===repoId&&c.parentId===parentId&&c.name===name);
    if(!category){
      // Honor deleted or renamed categories even when a new sibling arrives later.
      if(manager.state.skills.some(s=>within(dir,s.path))||manager.state.trash.some(s=>within(dir,s.originalPath)))return null;
      return manager.ensureCategories(repoId,parts);
    }
    parentId=category.id;
  }
  return parentId;
}

function importSkill(manager,a,entry,index,registration){
    let real,meta,hash,slug,sourceIdentity;
    const manifest=new Map();
    try{
      slug=validName(path.basename(entry.path));entry.parts.forEach(validName);
      real=fs.realpathSync(entry.path);sourceIdentity=identity(entry.path);
      if(within(registration.identities.privateRoot,real))return;
      if(within(path.join(manager.root,'trash'),real))throw Error('回收站内的技能不能通过共享引用导入');
      meta=metadata(real);hash=digest(real,undefined,manifest);
      if(registration.identities.matchesBody(manifest.get('SKILL.md')?.[2]))return;
    }catch(error){
      manager.state.importIssues.push({path:entry.path,agentId:a.id,repoId:a.repoId,error:error.message});
      return;
    }
    const linked=index.byPath.get(real),candidates=index.byHash.get(hash)??[];
    let s=linked?.repoId===a.repoId?linked:candidates.find(x=>x.repoId===a.repoId&&!x.scanError&&exists(x.path)&&digest(x.path)===hash);
    if(s)manager.checkSkillDirectory(s);
    else{
      let base=manager.repo(a.repoId).path;
      for(const part of entry.parts){
        base=path.join(base,part);
        manager.safe(base);
        if(index.byPath.has(base)||exists(path.join(base,'SKILL.md')))
          throw Error('导入路径与已有技能目录冲突：'+base);
      }
      manager.mkdir(base);
      const categoryId=initialCategory(manager,a.repoId,entry.parts);
      if(exists(path.join(base,slug)))slug+=`--${id().slice(0,8)}`;
      const target=path.join(base,slug);const op={type:'copy',p:target,identity:null};manager.record(op);fs.mkdirSync(target);op.identity=identity(target);manager.flushJournal();fs.cpSync(real,target,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});
      s={id:id(),repoId:a.repoId,slug,path:target,name:meta.name,description:meta.description,metadataNotice:meta.notice,categoryId,manual:categoryId!==null,revision:1,hash,identity:identity(target)};registerSkill(manager,s,registration,manifest);if(meta.notice)manager.event(`${meta.name}：${meta.notice}`);
      index.byPath.set(target,s);candidates.push(s);index.byHash.set(hash,candidates);
    }
    if(identity(entry.path)!==sourceIdentity||fs.realpathSync(entry.path)!==real||digest(real)!==hash||digest(s.path)!==hash)
      throw Error('导入期间文件已变化，未替换入口：'+entry.path);
    const backup=path.join(manager.root,'backups',id(),path.basename(entry.path));manager.rename(entry.path,backup);manager.link(entry.path,s.path);manager.state.refs.push({path:entry.path,target:s.path,skillId:s.id,agentId:a.id,backup});
    return s;
  }

function inspectRepository(manager,repo,registration) {
  const {state}=manager;
  manager.safe(repo.path);
  const known=state.skills.filter(s=>s.repoId===repo.id);
  const prior=new Map(known.map(s=>[s.identity,s]));
  const found=new Map(),reservedDirs=[];
  const issue=(location,error)=>state.importIssues.push({repoId:repo.id,path:location,error});

  function walk(dir,parts=[]) {
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if (!entry.isDirectory()) continue;
      const file=path.join(dir,entry.name);
      const inode=manager.directoryIdentity(file);
      if(!inode)throw Error('扫描期间技能目录已变化：'+file);
      if (excluded(entry.name)&&!prior.has(inode)) {
        if(!entry.name.startsWith('.'))reservedDirs.push(file);
        continue;
      }
      let hasSkill=prior.has(inode);
      if(!hasSkill){
        try {hasSkill=exists(path.join(file,'SKILL.md'))}
        catch(error){
          issue(file,'本次未导入。'+error.message);
          continue;
        }
      }
      if(hasSkill)found.set(inode,{path:file,parts});
      else walk(file,[...parts,entry.name]);
    }
  }
  walk(repo.path);

  // A legacy folder may have been renamed to a reserved name. Probe only
  // known relative paths and identities, never enumerate arbitrary caches.
  const warned=new Set();
  for (const skill of known) {
    let current=found.get(skill.identity);
    if(!current)for(const dir of reservedDirs){
      const suffix=path.relative(path.dirname(dir),skill.path).split(path.sep);
      if(suffix.length<2||suffix[0]==='..')continue;
      const candidate=path.join(dir,...suffix.slice(1));
      if(manager.directoryIdentity(candidate)!==skill.identity)continue;
      current={path:candidate};
      if(!warned.has(dir))issue(dir,'技能位于扫描保留目录。请在磁盘上移出该目录后重新扫描。');
      warned.add(dir);
      break;
    }
    if (!current) throw Error('技能目录丢失或身份冲突：'+skill.path);
    found.delete(skill.identity);
    const oldPath=skill.path;
    if (current.path!==skill.path) {
      manager.validateRefs(skill.id);
      relocateNested(state,skill.path,current.path);
      skill.path=current.path;
      skill.slug=path.basename(current.path);
      updateSuite(repo,skill);
      skill.revision++;
      repo.layoutToken=id();
      manager.retarget(skill);
    }
    manager.checkSkillDirectory(skill);
    syncPreviousLocation(manager,skill,oldPath);
    const previousHash=skill.hash;
    let manifest=needsHistory(manager,skill)?new Map():undefined;
    let hash;
    try {
      hash=digest(skill.path,undefined,manifest);
      if (hash!==previousHash) {
        const meta=metadata(skill.path);
        if(!manifest){
          manifest=new Map();
          if(digest(skill.path,undefined,manifest)!==hash)throw Error('生成历史快照时文件已变化，请重新扫描');
        }
        if(registration.identities.matchesBody(manifest.get('SKILL.md')?.[2]))
          throw Error('当前文件是领域入口的副本。请先恢复原技能正文。');
        manager.checkSkillDirectory(skill);
        Object.assign(skill,{hash,name:meta.name,description:meta.description,metadataNotice:meta.notice});
        skill.revision++;
      }
      delete skill.scanError;
    } catch (error) {
      skill.scanError='本次未更新，保留上次记录。'+error.message;
      issue(skill.path,skill.scanError);
      capture(manager,skill,'external',{error:error.message,previousHash,observedHash:hash});
      continue;
    }
    if(manifest)capture(manager,skill,'external',{manifest,previousHash});
  }

  for (const [inode,entry] of found) {
    let meta,hash;
    const manifest=new Map();
    try {
      meta=metadata(entry.path);
      hash=digest(entry.path,undefined,manifest);
      if(registration.identities.matchesBody(manifest.get('SKILL.md')?.[2]))continue;
    } catch (error) {
      issue(entry.path,'本次未导入。'+error.message);
      continue;
    }
    if (identity(entry.path)!==inode) throw Error('扫描期间技能目录已变化：'+entry.path);
    const categoryId=initialCategory(manager,repo.id,entry.parts);
    const skill={id:id(),repoId:repo.id,slug:path.basename(entry.path),path:entry.path,name:meta.name,
      description:meta.description,metadataNotice:meta.notice,categoryId,
      manual:categoryId!==null,revision:1,hash,identity:inode};
    registerSkill(manager,skill,registration,manifest);
  }
  manager.invalidateTree(repo.id);
}

function scanGroup(manager,scope,inventoryScan) {
  const {state}=manager;
  const agents=state.agents.filter(a=>scope.includes(a.repoId));
  const codex=inventoryScan&&agents.find(a=>a.id==='codex');
  const registration={awaitInventory:!!codex,classifications:classificationIndex(state),identities:domainIdentities(manager)};
  for (const repoId of scope) {
    const repo=manager.repo(repoId);
    delete repo.scanError;
    inspectRepository(manager,repo,registration);
    manager.active.siblingRepos.add(repoId);
    (manager.active.scannedRepos??=new Set()).add(repoId);
  }
  const visited=new Set(),knownPaths=new Set(state.refs.map(r=>r.path));
  let index;
  for (const agent of agents) for (const root of agent.sourceDirs) {
    if (visited.has(root)) continue;
    visited.add(root);
    const issues=[];
    const entries=discover(root,issues,knownPaths,registration.identities.privateRoot);
    state.importIssues.push(...issues.map(issue=>({...issue,repoId:agent.repoId,agentId:agent.id})));
    for (const entry of entries) {
      index??={byPath:new Map(state.skills.map(s=>[s.path,s])),byHash:Map.groupBy(state.skills,s=>s.hash)};
      if (importSkill(manager,agent,entry,index,registration)) knownPaths.add(entry.path);
    }
  }
  for (const ref of state.refs) {
    if (!agents.some(a=>a.id===ref.agentId)) continue;
    if (codex&&codex.sourceDirs.some(dir=>within(dir,ref.path))&&!exists(ref.path)) continue;
    manager.checkRef(ref);
  }
  const skills=state.skills.filter(s=>scope.includes(s.repoId));
  if (codex) for (const skill of skills) skill.codexStatus??='pending';
  resumeClassifications(manager,skills,registration.classifications);
  manager.syncLinks(agents,{deferSharing:!!codex});
}

export function scanRepositories(manager,{inventoryScan=false,onlyRepoId,reportFailures=false}={}) {
  const nested=!!manager.active;
  const remaining=new Set(onlyRepoId?[onlyRepoId]:manager.state.repos.map(r=>r.id));
  while (remaining.size) {
    const scope=manager.sharedRepoIds(remaining.values().next().value);
    for (const id of scope) remaining.delete(id);
    const reset=()=>{manager.state.importIssues=manager.state.importIssues.filter(x=>x.repoId&&!scope.includes(x.repoId))};
    try {
      manager.tx(()=>{
        reset();
        scanGroup(manager,scope,inventoryScan);
      });
    } catch (error) {
      // An enrollment owns its enclosing transaction. Never continue if
      // rollback itself failed, or if a caller expects a single atomic scan.
      if (nested||exists(manager.journal)||(!reportFailures&&manager.state.repos.length===1)) throw error;
      manager.tx(()=>{
        reset();
        for (const repoId of scope) {
          const repo=manager.repo(repoId);
          repo.scanError='该仓库本次未更新。'+error.message;
          manager.state.importIssues.push({repoId,path:repo.path,error:repo.scanError});
        }
        resumeClassifications(manager,manager.state.skills.filter(s=>scope.includes(s.repoId)));
      });
    }
  }
  return {skills:manager.state.skills.length,issues:manager.state.importIssues};
}
