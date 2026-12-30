import fs from 'node:fs';
import path from 'node:path';
import {digest,exists,identity,within} from './skill-files.mjs';
import {excluded,relocateNested,validCategory} from './organization.mjs';

export function updateSuite(repo,skill){
  const parts=path.relative(repo.path,skill.path).split(path.sep);
  if(parts.length===3&&parts[0]==='套件'&&!excluded(parts[1]))skill.suite=parts[1];
  else delete skill.suite;
}

// Codex may store the pre-migration canonical path as the key of a disable rule.
export function syncPreviousLocation(manager,skill,previous=skill.path,remove=false){
  const entry=skill.previousLocation;
  if(!entry)return;
  const repo=manager.repo(skill.repoId),parent=path.dirname(entry.path);
  if(!within(repo.path,parent)||path.resolve(entry.path)!==entry.path||entry.path===skill.path)
    throw Error('原技能位置无效：'+entry.path);
  manager.safe(parent);
  if(identity(parent)!==entry.parentIdentity)throw Error('原技能位置的父目录已变化：'+parent);
  if(exists(entry.path)){
    manager.checkRef({path:entry.path,target:previous});
    if(previous===skill.path&&!remove)return;
    manager.unlink(entry.path,previous);
  }
  if(!remove)manager.link(entry.path,skill.path);
}

function rebaseChecks(state,from,to){
  for(const review of Object.values(state.healthResolutions??{})){
    for(const record of review.records)for(const check of record.checks??[]){
      if(check.target&&within(from,check.target)){
        const target=to+check.target.slice(from.length);
        if(path.isAbsolute(check.file)&&fs.realpathSync.native(check.file)===target)check.target=target;
      }
    }
  }
}

function moveMember(manager,repo,skill,target){
  const from=skill.path;
  manager.rename(from,target);
  relocateNested(manager.state,from,target);
  skill.path=target;
  skill.revision++;
  updateSuite(repo,skill);
  manager.retarget(skill);
  syncPreviousLocation(manager,skill,from);
  rebaseChecks(manager.state,from,target);
  manager.active.siblingRepos.add(repo.id);
}

function nestedEntries(manager,skill){
  const nested=(manager.state.catalog?.items??[]).filter(s=>within(skill.path,s.path));
  if(nested.some(s=>s.codexStatus==='pending')||manager.state.catalog?.issues?.some(i=>within(skill.path,i.path)))
    throw Error('技能包含待确认的入口：'+skill.name);
  return nested;
}

function checkNestedForReview(manager,skill){
  if(nestedEntries(manager,skill).some(item=>item.codexStatus==='disabled'||item.keepDisabledPath))
    throw Error('套件成员含有已停用的嵌套技能，无法确认原有停用设置，暂不能移动：'+skill.name);
}

// Review plans can only create a new group, not add members to an unrelated suite.
export function checkNewSuite(manager,repoId,name,skills){
  validCategory(name);
  const base=path.join(manager.repo(repoId).path,'套件');
  const folder=path.join(base,name);
  manager.safe(folder);
  if(exists(path.join(base,'SKILL.md')))throw Error('套件目录与现有技能冲突：'+base);
  const key=value=>value.normalize('NFC').toLowerCase();
  const occupied=exists(base)&&fs.readdirSync(base).some(entry=>{
    if(key(entry)!==key(name))return false;
    const dir=path.join(base,entry);
    return entry.normalize('NFC')!==name.normalize('NFC')||!fs.lstatSync(dir).isDirectory()||fs.readdirSync(dir).length>0;
  });
  if(occupied||manager.state.skills.some(s=>s.repoId===repoId&&s.suite&&key(s.suite)===key(name)))
    throw Error('套件名称已被占用：'+name);
  const slugs=new Set();
  for(const skill of skills){
    if(skill.suite||skill.previousLocation||within(base,skill.path))throw Error('技能已属于套件：'+skill.name);
    if(slugs.has(key(skill.slug)))throw Error('套件内的技能目录重名：'+skill.slug);
    slugs.add(key(skill.slug));
    checkNestedForReview(manager,skill);
  }
}

// An explicit storage migration. Ordinary categorization never invokes it.
export function groupSuites(manager,repoId,suites){
  return manager.tx(()=>{
    const repo=manager.repo(repoId),base=path.join(repo.path,'套件');
    const work=[],seen=new Set(),destinations=new Set();
    if(repo.scanError)throw Error('仓库扫描异常，请先重新扫描');
    for(const {name,skillIds} of suites){
      validCategory(name);
      const dir=path.join(base,name);
      manager.safe(dir);
      if([base,dir].some(d=>exists(path.join(d,'SKILL.md'))))throw Error('套件目录与现有技能冲突：'+dir);
      for(const id of skillIds){
        const skill=manager.skill(id);
        if(seen.has(id)||skill.repoId!==repoId||skill.scanError||skill.codexStatus==='pending')
          throw Error('技能重复、跨仓库或待确认：'+skill.name);
        seen.add(id);
        manager.checkStoredSkill(skill);
        const target=path.join(dir,skill.slug);
        if(skill.path===target){updateSuite(repo,skill);continue}
        const key=target.normalize('NFC').toLowerCase();
        if(destinations.has(key)||exists(target))throw Error('套件位置已被占用：'+target);
        destinations.add(key);
        const nested=nestedEntries(manager,skill);
        manager.validateRefs(id);
        if(digest(skill.path)!==skill.hash)throw Error('技能内容已变化：'+skill.name);
        const preserve=[skill,...nested].some(s=>s.keepDisabledPath||s.codexStatus==='disabled'||s.lastCodexStatus==='disabled');
        if(skill.previousLocation||skill.suite)throw Error('技能已属于另一套件：'+skill.name);
        work.push({skill,target,preserve});
      }
    }
    for(const {skill,target,preserve} of work){
      if(preserve)skill.previousLocation={path:skill.path,parentIdentity:identity(path.dirname(skill.path))};
      moveMember(manager,repo,skill,target);
    }
    if(work.length){
      manager.event('已按套件整理 '+work.length+' 个技能，保留原分类。');
    }
    return work.length;
  });
}

export function restoreSuiteMember(manager,skill,target,parentIdentity){
  const repo=manager.repo(skill.repoId),parent=path.dirname(target);
  if(!within(repo.path,parent)||path.resolve(target)!==target||path.basename(target)!==skill.slug||
     manager.state.skills.some(s=>within(s.path,target)))throw Error('无法恢复到原技能位置：'+target);
  manager.safe(parent);
  if(identity(parent)!==parentIdentity)throw Error('原技能位置的父目录已变化：'+parent);
  checkNestedForReview(manager,skill);
  // A sibling reference or a preserved disable rule may now occupy the old path.
  if(skill.previousLocation){
    if(skill.previousLocation.path!==target)throw Error('原技能位置已变化：'+target);
    syncPreviousLocation(manager,skill,skill.path,true);
    delete skill.previousLocation;
  }else if(exists(target)){
    const managed=repo.siblingLinks?.some(link=>link.path===target&&link.parentIdentity===parentIdentity&&
      link.skillId===skill.id&&link.target===skill.path);
    if(!managed)throw Error('原技能位置已被占用：'+target);
    manager.unlink(target,skill.path);
  }
  moveMember(manager,repo,skill,target);
}
