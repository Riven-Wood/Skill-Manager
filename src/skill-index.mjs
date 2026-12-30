import {hash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {readBody,within} from './skill-files.mjs';
import {latestSkillSnapshot} from './history.mjs';
import {checkInvocation} from './selection.mjs';
import {syncCatalog} from './skill-catalog.mjs';
import {buildIndex} from './index-guide.mjs';
import {readIndex,publishIndex,indexDocuments} from './index-files.mjs';
import {domainIdentities} from './domain-identity.mjs';

export function indexTarget(manager,{repoId,agentId,op}){
  if(!['get','preview','save','copy'].includes(op))throw Error('索引操作无效');
  manager.repo(repoId);
  const group=manager.sharedRepoIds(repoId);
  const agents=manager.state.agents.filter(a=>group.includes(a.repoId));
  if(!agents.length&&agentId==='')return {};
  const agent=agents.find(a=>a.id===agentId);
  if(!agent)throw Error('仓库与 Agent 的关联已变化，请重新选择索引范围');
  const codex=agent.id==='codex'||agent.repoId!==repoId?agents.find(a=>a.id==='codex'):null;
  return {agent,codex};
}

function sources(manager,codex,inventory){
  const {state,root,home,personal}=manager;
  if(!codex)return state;
  if(!inventory){
    if(manager.inventoryScan)throw Error('请重新读取 Codex 清单');
    return state;
  }
  const view={...state,skills:state.skills.map(s=>({...s})),catalog:structuredClone(state.catalog)};
  syncCatalog({state:view,root,home,personal,sharedRepoIds:id=>manager.sharedRepoIds(id)},
    codex.repoId,inventory,{inspectOnly:true});
  return view;
}

function categoryLookup(categories){
  const byId=new Map(categories.map(c=>[c.id,c]));
  const paths=new Map();
  return skill=>{
    if(skill.readOnly)return {domainId:'readonly',categoryPath:'只读技能'};
    if(!skill.categoryId)return {domainId:'uncategorized',categoryPath:'未分类'};
    if(!paths.has(skill.categoryId)){
      const chain=[];
      for(let id=skill.categoryId;id;){
        const current=byId.get(id);
        if(!current||chain.length>=categories.length)throw Error('分类层级已变化，请检查当前仓库');
        chain.push(current);
        id=current.parentId;
      }
      const domainId=chain.at(-1).id;
      paths.set(skill.categoryId,{domainId,categoryPath:chain.reverse().map(c=>c.name).join(' / ')});
    }
    return paths.get(skill.categoryId);
  };
}

function readOnlyEntries(manager,state,agent,repoId,owners,warnings,identities){
  if(agent?.id!=='codex'||state.catalog?.repoId!==agent.repoId||!state.catalog.items.length)return [];
  const reserved=new Set();
  for(const ref of state.refs){
    if(!agent.sourceDirs.some(dir=>within(dir,ref.path)))continue;
    reserved.add(ref.path);
    try{
      const current=fs.realpathSync.native(ref.path);
      if(current!==ref.target)reserved.add(current);
    }catch(error){
      if(!['ENOENT','ENOTDIR','ELOOP'].includes(error.code))throw error;
    }
  }
  const result=[];
  let conflicts=0;
  for(const item of state.catalog.items){
    if(item.repoId!==repoId||identities.matchesDir(item.path))continue;
    const owner=owners.get(item.ownerId);
    if(item.ownerId||within(manager.root,item.path)){
      if(!owner||!within(owner.path,item.path)){conflicts++;continue}
    }else{
      let dir=item.path;
      while(dir!==path.dirname(dir)&&!reserved.has(dir))dir=path.dirname(dir);
      if(reserved.has(dir)){conflicts++;continue}
    }
    const stat=fs.lstatSync(item.path,{bigint:true,throwIfNoEntry:false});
    const key=stat?[stat.dev,stat.ino,stat.birthtimeNs].join(':'):'missing';
    const id='readonly-'+hash('sha256',JSON.stringify([item.id,key]));
    result.push({...item,id});
  }
  if(conflicts)warnings.push('已忽略 '+conflicts+' 个无法确认归属的入口，请检查共享位置并重新扫描。');
  return result;
}

function checkEntry(manager,agent,skill,refs,byId){
  checkInvocation(manager,skill,byId,agent?.id,agent?.repoId);
  if(agent?.id==='codex'&&!skill.codexStatus)throw Error('Codex 启用状态待确认，请重新扫描');
  const owner=skill.ownerId?byId.get(skill.ownerId):skill;
  if(owner!==skill)checkInvocation(manager,owner,byId,agent?.id,agent?.repoId);
  if(agent&&!owner.readOnly){
    const entries=refs.get(owner.id);
    if(!entries?.length)throw Error('当前 Agent 缺少共享入口，请先扫描');
    for(const ref of entries){
      if(ref.target!==owner.path)throw Error('共享入口的目标已变化，请先修复');
      manager.checkRef(ref);
    }
  }
  const version=hash('sha256',readBody(skill.path));
  if(!skill.readOnly){
    const last=latestSkillSnapshot(manager,skill);
    if(!last?.version||last.issue||last.version!==version)
      throw Error('正文有变化或尚未建立可靠快照，请先扫描');
  }
  return version;
}

function collect(manager,repoId,{agent,codex},inventory){
  const repo=manager.repo(repoId);
  const state=sources(manager,codex,inventory);
  const warnings=[];
  if(codex&&state.catalog?.warning)warnings.push(state.catalog.warning);
  const categories=state.categories.filter(c=>c.repoId===repoId);
  const category=categoryLookup(categories);
  const domains=categories.filter(c=>!c.parentId).map(({id,name})=>({id,name}));
  const identities=domainIdentities(manager);
  const managed=state.skills.filter(s=>s.repoId===repoId&&!identities.matchesDir(s.path));
  const byId=new Map(managed.map(s=>[s.id,s]));
  const external=readOnlyEntries(manager,state,agent,repoId,byId,warnings,identities);
  if(managed.some(s=>!s.categoryId))domains.push({id:'uncategorized',name:'未分类'});
  if(external.length)domains.push({id:'readonly',name:'只读技能'});
  const refs=Map.groupBy(state.refs.filter(r=>agent?.sourceDirs.some(dir=>within(dir,r.path))),r=>r.skillId);
  const versions=[];
  const skills=[...managed,...external].map(s=>{
    let issue='';
    try{
      const version=checkEntry(manager,agent,s,refs,byId);
      versions.push([s.id,version,s.revision,s.hash]);
    }catch(error){
      issue=error.code?'无法读取技能文件或入口，请重新扫描':error.message;
    }
    const source=s.readOnly?(s.pluginName?'插件 · '+s.pluginName:'外部只读技能'):'受管技能';
    return {id:s.id,name:s.name,displayName:s.displayName||'',description:s.description||'',
      ...category(s),path:s.path,readOnly:!!s.readOnly,source,issue};
  });
  const scope={repoId,repoName:repo.name,agentId:agent?.id??'',agentName:agent?.name??'本机',domains,skills};
  const stamp=hash('sha256',JSON.stringify([scope,versions,agent,codex?.repoId,codex?.enrollment,manager.sharedRepoIds(repoId)]));
  return {scope,stamp,warnings};
}

function ruleLabels(scope,guide,previous){
  const names=new Map([...scope.skills,...guide.domains].map(s=>[s.id,s.displayName||s.name]));
  const used=new Set(guide.settings.domains.map(d=>d.id));
  for(const rule of guide.settings.rules){
    used.add(rule.id);
    for(const id of rule.extraDomainIds)used.add(id);
    for(const link of rule.links)used.add(link.id);
  }
  return Object.fromEntries([...used].map(id=>{
    const name=names.get(id)??(Object.hasOwn(previous,id)?previous[id]:undefined);
    if(name===undefined)throw Error('选择规则包含当前范围之外的技能或领域，请重新核对');
    return [id,name];
  }));
}

export function skillIndex(manager,request,inventory){
  const target=indexTarget(manager,request);
  const {repoId,agentId,op}=request;
  const saved=readIndex(manager,repoId,agentId);
  const editing=op==='preview'||op==='save';
  if(editing&&(!Array.isArray(request.settings?.rules)||!Array.isArray(request.settings?.domains)))
    throw Error('请提供完整的索引设置');
  if(!editing&&request.settings!==undefined)throw Error('请先保存修改后的规则，再复制引导语');
  if(op!=='get'&&request.revision!==saved.revision)throw Error('索引版本已变化，请重新读取后再操作');
  const {scope,stamp,warnings}=collect(manager,repoId,target,inventory);
  const changed=op!=='get'&&request.stamp!==stamp;
  if(changed&&op!=='preview')throw Error('技能、文件或可用范围已变化。请点击“核对预览”，保留当前规则并重新核对。');
  const previous=saved.labels??{};
  const visible=new Set([...scope.skills,...scope.domains].map(item=>item.id));
  scope.formerNames=Object.fromEntries(Object.entries(previous).filter(([id])=>!visible.has(id)));
  const guide=buildIndex(scope,editing?request.settings:saved.settings);
  const labels=ruleLabels(scope,guide,previous);
  guide.warnings.unshift(...warnings);
  const result={...scope,...guide,stamp,changed,revision:saved.revision,path:saved.path};
  if(op==='get'||op==='preview')return result;
  if(op==='copy'&&!guide.count)throw Error('没有可用技能，请检查当前范围和排除原因');
  const files=indexDocuments(guide);
  const published=publishIndex(manager,{repoId,agentId,revision:saved.revision,settings:guide.settings,files,labels});
  Object.assign(result,published);
  if(op==='copy')result.text='请先阅读以下技能总索引，根据任务只查阅相关的专项手册，选定技能后再读取对应的 SKILL.md 和必要的附属资料。文件不可用时请说明原因，不要改用同名文件。\n'+published.path+'\n\n我的任务：';
  return result;
}
