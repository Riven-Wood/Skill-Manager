import {taskIssue} from './task-eligibility.mjs';
import path from 'node:path';
import fs from 'node:fs';

export const reserved = name => /^(skills?-marketplace|marketplace|node_modules|cache)$/i.test(name);
export const excluded = name => name.startsWith('.') || reserved(name);
export const excludedSource = dir => dir.split(path.sep).some(name => name==='.system' || reserved(name));

export function validName(name) {
  if (typeof name!=='string'||!name.trim()||name!==name.trim()||/[\\/\x00-\x1f]/.test(name)||
      name.startsWith('.')||name.length>120||/^SKILL\.md$/i.test(name)) throw Error('名称无效');
  return name;
}

export function validCategory(name) {
  validName(name);
  if (reserved(name)) throw Error('扫描会忽略保留目录「'+name+'」，请改用其他分类名称。');
}

export function categoryNames(manager,categoryId,repoId,exclude){
  const names=[],seen=new Set();
  while(categoryId!=null){
    if(categoryId===exclude||seen.has(categoryId))throw Error('不能移动到自身或子分类：目录循环');
    const c=manager.category(categoryId);
    if(c.repoId!==repoId)throw Error('分类不属于当前仓库');
    seen.add(c.id);
    names.unshift(c.name);
    categoryId=c.parentId;
  }
  return names;
}

export function validateTarget(manager,categoryId,repoId,exclude){
  categoryNames(manager,categoryId,repoId,exclude).forEach(validCategory);
}

const inside=(root,file)=>file===root||file.startsWith(root+path.sep);

// A skills/list row does not establish whether the host stored the alias or the
// canonical file in its disable rule. Keep both paths until that can be proven.
export function protectPaths(manager, skills) {
  const {state}=manager;
  const blockers=[];
  for (const skill of skills) {
    const repo=manager.repo(skill.repoId);
    const category=categoryNames(manager,skill.categoryId,skill.repoId).join('/')||'未分类';
    const nested=(state.catalog?.items||[]).filter(s=>inside(skill.path,s.path));
    const affectedIssues=state.catalog?.issues?.filter(i=>inside(skill.path,i.path))||[];
    for (const issue of affectedIssues) {
      if (issue.path===path.join(skill.path,'SKILL.md')||nested.some(n=>inside(n.path,issue.path))) continue;
      blockers.push('「'+skill.name+'」'+repo.name+' / '+category+'：嵌套入口待确认，'+issue.path);
    }
    for (const item of [skill,...nested]) {
      let reason=item.scanError||repo.scanError;
      const status=item.codexStatus;
      if (status==='disabled'||item.keepDisabledPath||item.lastCodexStatus==='disabled'&&status!=='enabled') reason='无法保证 Codex 停用设置在新路径继续生效';
      else if (status==='pending') reason='Codex 启用状态待确认，请先重新扫描';
      if (reason) blockers.push('「'+(item.displayName||item.name)+'」'+repo.name+' / '+category+'：'+reason);
    }
  }
  if (blockers.length) throw Error('未更改任何路径。\n'+blockers.join('\n'));
}

export function relocateNested(state,previous,next) {
  for (const item of state.catalog?.items||[]) {
    if (inside(previous,item.path)) item.path=next+item.path.slice(previous.length);
  }
}

export function restoreNested(state,entries,originalPath,skill) {
  if (!state.catalog) return;
  for (const item of entries||[]) {
    if (item.repoId!==state.catalog.repoId||!inside(originalPath,item.path)) continue;
    const dir=skill.path+item.path.slice(originalPath.length), file=path.join(dir,'SKILL.md');
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if (!stat?.isFile()||fs.realpathSync.native(file)!==file) continue;
    if (state.catalog.items.some(x=>x.id===item.id||x.path===dir)) continue;
    state.catalog.items.push({...item,path:dir,ownerId:skill.id,relativePath:path.relative(skill.path,dir),
      revision:stat.mtimeMs+'-'+stat.size});
  }
}

const blocksOwner=item=>item.keepDisabledPath||['pending','disabled'].includes(item.codexStatus);

export function classificationIndex(state) {
  const blockedOwners=new Set(state.catalog?.items.filter(item=>item.ownerId&&blocksOwner(item)).map(item=>item.ownerId));
  return {blockedOwners,queued:null};
}

export function canClassify(manager,skill,index) {
  if(!skill||skill.manual||taskIssue(manager,skill))return false;
  if(index)return !index.blockedOwners.has(skill.id);
  return !manager.state.catalog?.items.some(item=>item.ownerId===skill.id&&blocksOwner(item));
}

export function stopClassifications(manager,ids,{resume=false}={}) {
  const {state}=manager;
  if (!ids.size) return;
  for (const batch of state.batches) {
    if (batch.status==='running'&&batch.skills.some(s=>ids.has(s.id))) manager.releaseBatch(batch,'cancelled');
  }
  const interrupted=new Set();
  for (const job of state.jobs) {
    if (!ids.has(job.skillId)||!['pending','running','failed'].includes(job.status)) continue;
    if (job.status!=='failed') interrupted.add(job.skillId);
    job.status='cancelled';
  }
  for (const skill of state.skills) {
    if (!ids.has(skill.id)) continue;
    if (resume&&interrupted.has(skill.id)&&!skill.manual) skill.awaitingClassification=true;
    if (!resume||skill.manual) delete skill.awaitingClassification;
  }
}

export function resumeClassifications(manager,skills,index=classificationIndex(manager.state)) {
  const blocked=new Set();
  for (const s of skills) {
    if (!canClassify(manager,s,index)) blocked.add(s.id);
    else if (s.awaitingClassification) manager.queue(s,index);
  }
  stopClassifications(manager,blocked,{resume:true});
}
