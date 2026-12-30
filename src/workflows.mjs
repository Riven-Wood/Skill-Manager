import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {bodyVersion} from './core.mjs';
import {packageAction} from './workflow-package.mjs';
import {validName} from './organization.mjs';
import {resolveCopy} from './selection.mjs';
import {exists,identity,metadataLimit,readBody} from './skill-files.mjs';

const location=(manager,repoId,name)=>path.join(manager.root,'workflows',repoId,validName(name));
const file=dir=>path.join(dir,'SKILL.md');
const key=name=>name.normalize('NFKC').toLowerCase();

function field(value,label,max,optional=false){
  if(value===undefined&&optional)return '';
  if(typeof value!=='string'||(!optional&&!value.trim())||value.length>max||
      !value.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
    throw Error(label+'应为'+(optional?'不超过':'1 至 ')+max+' 个字符的文本');
  return value.trim();
}

function definition(manager,request,current){
  const {repoId}=request;
  const name=field(request.name,'工作流名称',60);
  if((manager.state.workflows??[]).some(w=>w.repoId===repoId&&w!==current&&key(w.name)===key(name)))
    throw Error('当前仓库已有同名工作流，请更换名称');
  const checked=workflowInputs(request);
  return {id:current?.id??randomUUID(),repoId,name,...checked,
    revision:(current?.revision??0)+1,path:location(manager,repoId,name)};
}

export function workflowInputs({goal,steps}){
  goal=field(goal,'工作流目标',1000);
  if(!Array.isArray(steps)||!steps.length||steps.length>50)throw Error('请添加 1 至 50 个步骤');
  const seen=new Set();
  const ordered=steps.map((step,i)=>{
    const label='第 '+(i+1)+' 步';
    if(typeof step?.skillId!=='string'||!step.skillId)throw Error(label+'需要指定技能');
    if(seen.has(step.skillId))throw Error(label+'重复使用了之前的技能');
    seen.add(step.skillId);
    return {skillId:step.skillId,purpose:field(step.purpose,label+'的用途',500,true),
      condition:field(step.condition,label+'的执行条件',500,true)};
  });
  return {goal,steps:ordered};
}

export function describe(text){
  const description=text?.replace(/\s+/g,' ').trim()||'按照本步技能的说明完成任务';
  return description.length>160?Array.from(description).slice(0,160).join('')+'…':description;
}

function guide(manager,flow){
  const {state}=manager;
  const skills=new Map([...state.skills,...(state.catalog?.items??[])].map(s=>[s.id,s]));
  const items=flow.steps.map(({skillId:id,label})=>({
    id,repoId:flow.repoId,name:label||'原技能'
  }));
  const resolved=resolveCopy(manager,{items,repoId:flow.repoId,agents:state.agents,unifiedRepoIds:state.unifiedRepoIds},'workflow');
  const lines=['---','name: '+JSON.stringify(flow.name),'description: '+JSON.stringify(flow.goal),'---','',
    '按顺序判断每步的执行条件。不满足时跳过该步，满足时才打开该步的技能文件，按需读取附件。',
    '把前面步骤的结果作为后续步骤的输入。缺少必要材料时先说明缺口，待补充后再继续。最后根据工作流目标交付结果。'];
  const steps=flow.steps.map(({skillId,purpose,condition},i)=>{
    const skill=resolved[i];
    const label=skill.displayName?.trim()||skill.name;
    lines.push('','## 第 '+(i+1)+' 步　'+label,'',
      '执行条件　'+(condition||'必做'),'',
      '本步任务　'+(purpose||describe(skills.get(skillId).description)),'',
      '技能文件　'+file(skill.path));
    return {skillId,purpose,condition,label};
  });
  const manual=lines.join('\n')+'\n';
  if(Buffer.byteLength(manual)>metadataLimit)throw Error('手册超过 500 KB，请缩短步骤说明');
  return {manual,steps};
}

export function readManual(manager,flow,dir=flow.path){
  const entry=file(dir);
  manager.safe(entry);
  if(flow.path!==location(manager,flow.repoId,flow.name)||!exists(dir)||identity(dir)!==flow.identity)
    throw Error('工作流目录已移动或替换，请恢复原目录后重试');
  if(!exists(entry)||!fs.lstatSync(entry).isFile()||identity(entry)!==flow.fileIdentity)
    throw Error('工作流手册已丢失或替换，请恢复原文件后重试');
  const bytes=readBody(dir);
  if(bodyVersion(bytes)!==flow.hash)throw Error('工作流手册在应用外被修改，请先另存修改并恢复原文件');
  return bytes.toString('utf8');
}

// Only archive the directory when the managed guide is its sole entry.
function archive(manager,flow,keepDirectory){
  const backup=path.join(manager.root,'backups','workflow-'+randomUUID());
  const alone=fs.readdirSync(flow.path).length===1;
  if(!keepDirectory&&alone){
    manager.rename(flow.path,backup);
    readManual(manager,flow,backup);
    if(fs.readdirSync(backup).length!==1)throw Error('工作流目录内容已变化，请重新核对');
  }else{
    manager.rename(file(flow.path),file(backup));
    if(identity(file(backup))!==flow.fileIdentity||bodyVersion(readBody(backup))!==flow.hash)
      throw Error('工作流手册已变化，请重新核对');
  }
}

function install(manager,current,flow,manual){
  const keep=current?.path===flow.path;
  if(current)archive(manager,current,keep);
  manager.safe(flow.path);
  if(!keep&&exists(flow.path))throw Error('工作流文件夹已被占用，请换一个名称');
  manager.mkdir(flow.path);
  const folder=identity(flow.path);
  if(keep&&folder!==current.identity)throw Error('工作流目录已被替换');
  const stage=path.join(flow.path,'.'+randomUUID()+'.md');
  const op={type:'copy',p:stage,identity:null};
  manager.record(op);
  const fd=fs.openSync(stage,'wx',0o600);
  try{
    op.identity=identity(stage);
    manager.flushJournal();
    fs.writeFileSync(fd,manual);
    fs.fsyncSync(fd);
  }finally{fs.closeSync(fd)}
  manager.safe(flow.path);
  if(identity(flow.path)!==folder||identity(stage)!==op.identity)throw Error('工作流文件位置已变化');
  // Publish the complete file exclusively. A concurrent foreign file must win.
  manager.record({type:'copy',p:file(flow.path),identity:op.identity});
  fs.linkSync(stage,file(flow.path));
  fs.unlinkSync(stage);
  const record={...flow,identity:folder,fileIdentity:op.identity,hash:bodyVersion(manual)};
  readManual(manager,record);
  const list=manager.state.workflows??=[];
  if(current)list[list.indexOf(current)]=record;
  else list.push(record);
  return record;
}

export function workflowAction(manager,request){
  const {op,repoId,id,revision}=request??{};
  if(!['save','preview','copy','read','remove'].includes(op))throw Error('工作流操作无效');
  manager.repo(repoId);
  const current=(manager.state.workflows??[]).find(w=>w.repoId===repoId&&w.id===id);
  if(!current&&(id!=null||revision!=null||!['save','preview'].includes(op)))
    throw Error('工作流不存在或仓库已变化，请刷新列表');
  if(current&&current.revision!==revision)throw Error('工作流已更新，请重新打开后再操作');
  if(current?.mode==='deep'){
    if(!['copy','read','remove'].includes(op))throw Error('独立技能包不能直接覆盖，请另建工作流');
    return packageAction(manager,current,op);
  }
  const prior=current&&readManual(manager,current);
  if(op==='read')return {manual:prior,path:current.path};
  if(op==='remove')return manager.tx(()=>{
    archive(manager,current,false);
    manager.state.workflows=manager.state.workflows.filter(w=>w!==current);
    return {removed:true};
  });
  const flow=op==='copy'?current:definition(manager,request,current);
  const {manual,steps}=guide(manager,flow);
  if(op==='preview')return {manual,path:flow.path};
  if(op==='save')return manager.tx(()=>install(manager,current,{...flow,steps},manual));
  if(prior!==manual)manager.tx(()=>install(manager,current,{...flow,steps},manual));
  return {path:flow.path,text:'请先阅读以下工作流总手册，按顺序判断执行条件，仅在执行当前步骤时读取对应技能及所需资料。\n'+file(flow.path)+'\n\n我的任务：'};
}
