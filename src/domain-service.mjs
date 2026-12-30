import fs from 'node:fs';
import path from 'node:path';
import {hash} from 'node:crypto';
import {localCommand} from './local-command.mjs';
import {skillIndex,indexTarget} from './skill-index.mjs';
import {verifyPublishedIndex} from './index-files.mjs';
import {planEntry,installEntry,inspectEntry,withdrawEntry} from './domain-entries.mjs';
import {overlapsDirectory} from './domain-identity.mjs';

const scopeOf=({repoId,agentId})=>({repoId,agentId});
const details=({id,domainId,domainName,name,path,manual,condition})=>({id,domainId,domainName,name,path,manual,condition});
const records=manager=>manager.state.domainEntries??[];

function validate(request){
  const {op,id}=request;
  if(!['list','preview','install','withdraw','resolve'].includes(op))throw Error('领域入口操作无效');
  if(op!=='resolve'&&(request.agentId!=='codex'||typeof request.repoId!=='string'||!request.repoId))
    throw Error('请选择已接入 Codex 的仓库');
  const keys=['op','repoId','agentId'];
  if(op!=='list'){
    if(op==='resolve'||op==='withdraw'||(op==='preview'&&id)){
      if(typeof id!=='string'||!id)throw Error('请选择已发布的领域入口');
      keys.push('id');
    }else{
      if(typeof request.domainId!=='string'||!request.domainId)throw Error('请选择要发布的领域');
      keys.push('domainId','stamp','revision');
    }
  }
  if(op==='install'||op==='withdraw'){
    if(typeof request.token!=='string'||!request.token)throw Error('请先预览并确认本次操作');
    keys.push('token');
  }
  if(Object.keys(request).some(key=>!keys.includes(key)))throw Error('领域入口参数无效');
}

function directoryFor(manager,scope){
  const {agent}=indexTarget(manager,{op:'get',...scopeOf(scope)});
  if(agent?.id!=='codex')throw Error('请先接入 Codex');
  const home=fs.realpathSync.native(manager.home);
  const standard=['.codex','.agents'].map(name=>path.join(home,name,'skills'));
  const directory=standard.find(dir=>(!scope.directory||dir===scope.directory)&&agent.sourceDirs.includes(dir)&&
    !manager.state.agents.some(a=>a.id!==agent.id&&a.sourceDirs.some(other=>overlapsDirectory(other,dir))));
  if(!directory)throw Error('需要接入 Codex 单独使用的 ~/.codex/skills 或 ~/.agents/skills 目录。请核对 Agent 设置。');
  if(!fs.lstatSync(directory,{throwIfNoEntry:false})?.isDirectory()||fs.realpathSync.native(directory)!==directory)
    throw Error('Codex 加载目录已移动或替换。请先核对目录位置。');
  return directory;
}

function checkInventory(inventory){
  if(!Array.isArray(inventory?.skills))throw Error('无法核对 Codex 清单。请重新扫描后再试。');
  if(inventory.errors?.length)throw Error('Codex 清单不完整，暂不能发布或调用。请检查扫描提示。');
}

function currentGuide(manager,scope,inventory){
  const guide=skillIndex(manager,{op:'get',...scopeOf(scope)},inventory);
  if(!guide.revision)throw Error('请先在技能索引中保存规则并生成专项手册。');
  const directory=verifyPublishedIndex(manager,guide);
  const domains=new Map(guide.domains.filter(d=>d.file).map(d=>[d.id,{domainId:d.id,
    domainName:d.name,manual:path.join(directory,d.file),condition:d.condition??''}]));
  return {domains,revision:guide.revision,stamp:guide.stamp};
}

function publish(manager,request,inventory){
  const directory=directoryFor(manager,request);
  checkInventory(inventory);
  const {repoId,agentId,domainId}=request;
  if(records(manager).some(r=>r.repoId===repoId&&r.agentId===agentId&&r.domainId===domainId))
    throw Error('该领域已发布入口。如需更新适用条件，请先撤下再发布。');
  const guide=currentGuide(manager,request,inventory);
  if(guide.revision!==request.revision||guide.stamp!==request.stamp)
    throw Error('技能或索引已变化。请重新核对当前手册和发布位置。');
  const domain=guide.domains.get(domainId);
  if(!domain)throw Error('当前领域没有可用的专项手册。请检查技能和适用范围。');
  if(!domain.condition.trim())throw Error('请填写并保存领域适用条件，让 Codex 知道何时使用该入口。');
  const name='sm-domain-'+hash('sha256',JSON.stringify([repoId,agentId,domainId])).slice(0,12);
  if(inventory.skills.some(row=>row.name===name))
    throw Error('Codex 已有同名技能，未发布新入口。请保留原技能并核对名称。');
  const command=localCommand(manager.root,'domain');
  const info={repoId,agentId,...domain,directory,name,command};
  if(request.op==='install'){
    installEntry(manager,info,request.token);
    return;
  }
  const plan=planEntry(manager,info);
  return {...domain,name,path:plan.path,token:plan.token,effects:[
    '在 Codex 的加载目录中新建一个入口，保留现有技能及其直接调用方式。',
    '调用时需要打开 Skill Manager。应用会核对入口、技能启用状态和专项手册，核对失败时暂停。',
    '可在这里撤下入口。更改领域名称或适用条件后，请撤下并重新发布。'
  ]};
}

function status(manager,entry,inventory,guide,issue){
  const inspected=inspectEntry(manager,entry);
  if(inspected.issue||!inspected.owned)return {status:'入口异常',issue:inspected.issue||'无法核对已发布的入口链接。'};
  try{directoryFor(manager,entry)}catch(error){return {status:'入口异常',issue:error.message}}
  if(entry.commandHash!==hash('sha256',localCommand(manager.root,'domain')))
    return {status:'待更新',issue:'Skill Manager 的位置已变化，请撤下入口并从当前位置重新发布。'};
  if(!inventory?.skills||inventory.errors?.length)return {status:'待核对',issue};
  const file=path.join(entry.target,'SKILL.md');
  const rows=inventory.skills.filter(row=>{
    if(row.scope!=='user'||row.pluginId)return false;
    if(row.path===file||row.path===path.join(entry.path,'SKILL.md'))return true;
    if(row.name!==entry.name)return false;
    try{return fs.realpathSync.native(row.path)===file}catch{return false}
  });
  if(!rows.length)return {status:'未识别',issue:'Codex 未识别该入口，请核对加载目录并重新扫描。'};
  if(rows.some(row=>row.enabled!==true))return {status:'已停用',issue:'Codex 已停用该入口，请检查启用设置。'};
  if(rows.some(row=>row.name!==entry.name))return {status:'待核对',issue:'Codex 返回的入口名称不一致，请重新扫描。'};
  if(issue)return {status:'待更新',issue};
  const domain=guide.domains.get(entry.domainId);
  if(!domain||domain.manual!==entry.manual)return {status:'待更新',issue:'原领域没有对应的专项手册，请核对或撤下入口。'};
  if(domain.domainName!==entry.domainName||domain.condition!==entry.condition)
    return {status:'待更新',issue:'领域名称或适用条件已变更，请撤下后重新发布。'};
  return {status:'可使用',issue:''};
}

function list(manager,scope,entries,inventory){
  let guide,issue='';
  try{
    directoryFor(manager,scope);
    checkInventory(inventory);
    if(entries.length)guide=currentGuide(manager,scope,inventory);
  }catch(error){issue=error.message}
  return {issue,entries:entries.map(entry=>({...details(entry),...status(manager,entry,inventory,guide,issue)}))};
}

export function domainEntry(manager,request,inventory){
  validate(request);
  const {op,repoId,agentId,id}=request;
  const visible=records(manager).filter(r=>(repoId===undefined||r.repoId===repoId)&&(agentId===undefined||r.agentId===agentId));
  if(op==='list')return list(manager,request,visible,inventory);
  if(!id)return publish(manager,request,inventory);
  const entry=visible.find(r=>r.id===id);
  if(!entry)throw Error('该入口已撤下或不存在，请重新核查。');
  if(op==='resolve'){
    const [current]=list(manager,entry,[entry],inventory).entries;
    if(current.status!=='可使用')throw Error(current.issue||'当前入口不可用，请重新核对。');
    return current.manual;
  }
  if(op==='withdraw')return withdrawEntry(manager,entry,request.token);
  const inspected=inspectEntry(manager,entry);
  if(!inspected.token)throw Error(inspected.issue||'无法核对登记位置，请先恢复原目录。');
  const effects=[inspected.owned?'撤下原入口链接，保留入口文件备份和其他文件。':
    '原链接已缺失或由外部接管。保留当前位置的内容，取消该入口的登记。',
    '撤下后，原有技能仍可直接调用，已保存的索引和手册会保留。'];
  if(inspected.issue)effects.unshift(inspected.issue);
  return {...details(entry),effects,token:inspected.token};
}
