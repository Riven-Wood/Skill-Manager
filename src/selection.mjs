import fs from 'node:fs';
import path from 'node:path';

const same=(a,b)=>a.length===b.length&&a.every(value=>b.includes(value));
function sameBindings(state,expected,scope) {
  const linked=ids=>ids.some(id=>scope.includes(id))?ids:[];
  const affected=new Set([...scope,...linked(state.unifiedRepoIds),...linked(expected.unifiedRepoIds)]);
  const bindings=agents=>agents.filter(a=>affected.has(a.repoId)).map(a=>a.id+'@'+a.repoId);
  return same(bindings(expected.agents),bindings(state.agents))&&
    same(linked(expected.unifiedRepoIds),linked(state.unifiedRepoIds));
}

export function checkSelection(state,expected,operation) {
  if(!sameBindings(state,expected,expected.items.map(s=>s.repoId)))throw Error('仓库或 Agent 的关联已变化，请重新确认');
  if(operation&&expected.trees){
    const owners=new Set(expected.items.map(s=>s.repoId));
    if(operation.method==='moveMenuNode')owners.add(operation.args[0].repoId);
    if(operation.method==='updateCategory')owners.add(state.categories.find(c=>c.id===operation.args[0])?.repoId);
    if(state.repos.some(repo=>owners.has(repo.id)&&repo.treeVersion!==expected.trees[repo.id]))
      throw Error('目标分类已变化，请重新核对移动位置');
  }
  const available=new Map([...state.skills,...state.trash,...(state.catalog?.items??[])].map(s=>[s.id,s]));
  const categoryId=operation?.method==='updateCategory'?operation.args[0]:
    operation?.method==='moveMenuNode'&&operation.args[0].kind==='category'?operation.args[0].id:null;
  if(categoryId){
    const parents=new Map(state.categories.map(c=>[c.id,c.parentId]));
    const members=state.skills.filter(skill=>{
      for(let id=skill.categoryId;id;id=parents.get(id))if(id===categoryId)return true;
      return false;
    });
    const nested=(state.catalog?.items??[]).filter(item=>members.some(s=>item.path.startsWith(s.path+path.sep)));
    if(!same([...members,...nested].map(s=>s.id),expected.items.map(s=>s.id)))
      throw Error('分类内的技能已变化，请重新核对移动范围');
  }
  const changed=expected.items.filter(item=>{
    const current=available.get(item.id);
    return !current||Object.keys(item).some(k=>current[k]!==item[k]);
  });
  if(changed.length)throw Error('以下技能已变化，请重新确认：'+changed.map(item=>available.get(item.id)?.name||item.name||item.id).join('、'));
}

export function checkInvocation(manager,skill,byId,agentId,repoId) {
  if(skill.readOnly&&agentId&&agentId!=='codex')throw Error('当前 Agent 不可调用');
  const own=agentId&&agentId!=='codex'&&skill.repoId===repoId;
  if(!own&&skill.codexStatus&&skill.codexStatus!=='enabled')
    throw Error(({disabled:'Codex 已停用',missing:'Codex 未识别',pending:'待确认，请重新扫描'})[skill.codexStatus]||'状态未知');
  if(skill.scanError||manager.repo(skill.repoId).scanError)throw Error('上次扫描异常，请重新扫描');
  if(!skill.readOnly)manager.checkSkillDirectory(skill);
  if(skill.ownerId){
    const owner=byId.get(skill.ownerId);
    if(!owner||!skill.path.startsWith(owner.path+path.sep))throw Error('主技能位置已变化');
    manager.checkSkillDirectory(owner);
  }
  const file=path.join(skill.path,'SKILL.md');
  if(fs.realpathSync.native(file)!==file)throw Error('文件指向已变化');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||fs.readSync(fd,Buffer.alloc(1),0,1,0)!==1)throw Error('正文不是有效文件');
  }finally{fs.closeSync(fd)}
}

export function resolveCopy(manager,request,context='copy') {
  const {state}=manager,{items,repoId,agentId}=request;
  if(!Array.isArray(items)||!items.length||new Set(items.map(s=>s.id)).size!==items.length)throw Error('请选择不重复的技能');
  const group=state.unifiedRepoIds;
  const scope=repoId==='unified'||agentId&&group.includes(repoId)?group:[repoId];
  const bound=(!agentId||state.agents.some(a=>a.id===agentId&&a.repoId===repoId))&&sameBindings(state,request,scope);
  const byId=new Map([...state.skills,...(state.catalog?.items??[])].map(s=>[s.id,s]));
  const errors=[],resolved=[];
  for(const [index,item] of items.entries()) {
    const skill=byId.get(item.id);
    try {
      if(!bound)throw Error('仓库或 Agent 关联已变化');
      if(!skill||skill.repoId!==item.repoId||!scope.includes(skill.repoId))throw Error('不在当前技能库或已删除');
      checkInvocation(manager,skill,byId,agentId,repoId);
      const {id,name,displayName,path}=skill;
      resolved.push({id,name,displayName,path});
    }catch(error){
      const message=error.code?'文件不可读或位置已变化，请重新扫描':error.message;
      const step=context==='workflow'?'第 '+(index+1)+' 步':'';
      const name=skill?.displayName?.trim()||skill?.name||item.name||item.id;
      errors.push(step+'「'+name+'」'+message);
    }
  }
  if(errors.length)throw Error((context==='workflow'?'请检查工作流步骤。':'未复制。')+errors.join('，'));
  return resolved;
}
