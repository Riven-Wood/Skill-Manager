import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validName} from './organization.mjs';
import {digest,exists,identity,metadata,readBody} from './skill-files.mjs';
import {references} from './health-check.mjs';
import {parseSkillMetadata} from './metadata.mjs';
import {collectAssets,copyAssets,documentFor,extraFields,verifyActive} from './structure-storage.mjs';

const key=name=>name.normalize('NFC').toLowerCase();
const number=i=>String(i+1).padStart(2,'0');
export const moduleFile=i=>'modules/'+number(i)+'/SKILL.md';
const location=(manager,repoId,name)=>path.join(manager.root,'workflows',manager.repo(repoId).id,validName(name));

function checkReferences(body,assets,index){
  const invalid=ref=>{throw Error('第 '+(index+1)+' 步引用的资料缺失或路径不在子技能内：'+ref)};
  for(const line of body.split(/\r?\n/)){
    const context={links:new Set(),args:new Set()};
    for(const ref of references(line,context)){
      if(/^(?:https?:|mailto:|#)/i.test(ref))continue;
      let file;
      try{file=decodeURIComponent(ref.split(/[?#]/,1)[0])}catch{invalid(ref)}
      const local=file.startsWith('./')||/^\$\{?(?:CLAUDE_)?SKILL_DIR\}?\//.test(file);
      file=file.replace(/^\$(?:\{(?:CLAUDE_)?SKILL_DIR\}|(?:CLAUDE_)?SKILL_DIR)\//,'');
      if(/^(?:[~\/]|[\w-]+:)|\\|(?:^|\/)\.\.(?:\/|$)/.test(file))invalid(ref);
      file=path.normalize(file).replace(/\/$/,'');
      if(file==='SKILL.md'||file==='.')continue;
      if((local||context.links.has(ref)||/^(?:scripts|assets|templates|references|prompts|tools)\//.test(file)||/\/SKILL\.md$/i.test(file))&&
        !assets.has(key(file)))invalid(ref);
    }
  }
}

function verifySources(manager,repoId,sources){
  const members=new Map();
  for(const source of sources){
    const skill=manager.skill(source.id);
    if(skill.repoId!==repoId||members.has(skill.id))throw Error('技能重复或不属于当前仓库');
    verifyActive(manager,skill);
    if(source.path!==skill.path||skill.hash!==source.hash||manager.readSkill(skill.id)!==source.body)
      throw Error('来源技能内容或位置已变化，请重新整合：'+skill.name);
    members.set(skill.id,skill);
  }
  return members;
}

function prepare(manager,repoId,plan,sources){
  if(plan.mode!=='deep'||!plan.steps.length||plan.steps.length>50)throw Error('深度整合步骤无效');
  const members=verifySources(manager,repoId,sources),used=new Set();
  const lines=['---','name: '+JSON.stringify(plan.name),'description: '+JSON.stringify(plan.goal),'---','',
    '按以下顺序判断执行条件，跳过不适用的步骤。只在执行当前步骤时打开对应子技能，按需读取附属资料。',
    '下列路径以本手册所在目录为起点。子技能内的相对路径从各自目录解析。',
    '将前面步骤的结果交给后续步骤。缺少必要材料时先说明缺口，待补充后再继续。最后按工作目标交付结果。'];
  const modules=plan.steps.map(({title,purpose,condition,sourceIds,body},i)=>{
    if(!sourceIds.length||new Set(sourceIds).size!==sourceIds.length)throw Error('子技能的来源缺失或重复');
    const inputs=sourceIds.map(id=>{
      if(!members.has(id))throw Error('子技能包含未经选择的来源');
      used.add(id);
      return members.get(id);
    });
    const headers=inputs.map(s=>extraFields(manager.readSkill(s.id)));
    if(headers.some(h=>!isDeepStrictEqual(h,headers[0])))
      throw Error('第 '+(i+1)+' 步来源技能的头部配置不同，无法安全合并。请分开处理。');
    const files=collectAssets(inputs);
    checkReferences(body,files,i);
    const document=documentFor({name:'step-'+number(i),description:purpose,body},headers[0]);
    const relative=moduleFile(i);
    lines.push('','## 第 '+(i+1)+' 步　'+title,'','执行条件　'+(condition||'必做'),'',
      '本步任务　'+purpose,'','技能文件　'+relative);
    const assets=[...files.values()].filter(item=>!item.dir).length;
    return {title,relative,document,assets,files};
  });
  if(used.size!==members.size)throw Error('方案遗漏了已选技能，请重新整合');
  const manual=lines.join('\n')+'\n';
  parseSkillMetadata(manual,'SKILL.md');
  return {manual,modules};
}

export function previewPackage(manager,repoId,plan,sources){
  const {manual,modules}=prepare(manager,repoId,plan,sources);
  return {manual,modules:modules.map(({files,...item})=>item)};
}

export function savePackage(manager,repoId,plan,sources,review){
  if(review?.passed!==true)throw Error('深度整合未通过复核，无法保存。');
  const target=location(manager,repoId,plan.name);
  if((manager.state.workflows??[]).some(w=>w.repoId===repoId&&w.name.normalize('NFKC').toLowerCase()===plan.name.normalize('NFKC').toLowerCase()))
    throw Error('当前仓库已有同名工作流，请更换名称');
  manager.safe(target);
  if(exists(target))throw Error('工作流目录已被占用，请换一个名称');
  const {manual,modules}=prepare(manager,repoId,plan,sources);
  return manager.tx(()=>{
    // Build a private directory first. Publishing is one journaled rename.
    const id=randomUUID(),stage=path.join(path.dirname(target),'.'+id);
    manager.mkdir(path.dirname(target));
    const op={type:'copy',p:stage,identity:null};
    manager.record(op);
    fs.mkdirSync(stage,{mode:0o700});
    op.identity=identity(stage);
    manager.flushJournal();
    const write=(file,text)=>fs.writeFileSync(file,text,{flag:'wx',mode:0o600,flush:true});
    write(path.join(stage,'SKILL.md'),manual);
    fs.mkdirSync(path.join(stage,'modules'),{mode:0o700});
    for(const {relative,document,files} of modules){
      const file=path.join(stage,relative),dir=path.dirname(file);
      fs.mkdirSync(dir,{mode:0o700});
      write(file,document);
      copyAssets(manager,files,dir);
    }
    verifySources(manager,repoId,sources);
    const record={mode:'deep',id,revision:1,repoId,name:plan.name,goal:plan.goal,path:target,
      identity:op.identity,hash:digest(stage),summary:plan.summary,review,
      sources:sources.map(({id,name,hash})=>({id,name,hash})),
      steps:plan.steps.map(({title:label,purpose,condition,sourceIds},i)=>({label,purpose,condition,sourceIds,assets:modules[i].assets}))};
    manager.rename(stage,target);
    checkPackage(manager,record,target);
    (manager.state.workflows??=[]).push(record);
    return record;
  });
}

function checkPackage(manager,record,dir){
  manager.safe(dir);
  if(!exists(dir)||identity(dir)!==record.identity||digest(dir)!==record.hash)
    throw Error('独立工作流文件已移动或发生变化，请核对后恢复原文件。');
}

export function verifiedPackage(manager,record){
  const flow=manager.state.workflows?.find(w=>w.id===record.id&&w.repoId===record.repoId);
  if(flow?.mode!=='deep'||flow.revision!==record.revision||flow.path!==location(manager,flow.repoId,flow.name))
    throw Error('独立工作流已变化，请刷新后重试。');
  checkPackage(manager,flow,flow.path);
  return flow;
}

export function packageAction(manager,record,op){
  const flow=verifiedPackage(manager,record);
  const dir=flow.path;
  if(op==='read'){
    const modules=flow.steps.map(({label:title,assets},i)=>{
      const relative=moduleFile(i),folder=path.dirname(path.join(dir,relative));
      return {title,relative,assets,document:metadata(folder).body};
    });
    return {path:dir,manual:readBody(dir).toString('utf8'),modules};
  }
  if(op==='copy')return {path:dir,text:'请先阅读以下工作流总手册，根据执行条件按需读取包内子技能及其资料。\n'+path.join(dir,'SKILL.md')+'\n\n我的任务：'};
  if(op==='remove')return manager.tx(()=>{
    const backup=path.join(manager.root,'backups','workflow-'+randomUUID());
    manager.rename(dir,backup);
    checkPackage(manager,flow,backup);
    manager.state.workflows=manager.state.workflows.filter(w=>w!==flow);
    return {removed:true};
  });
  throw Error('独立工作流请另存为新的技能包。');
}
