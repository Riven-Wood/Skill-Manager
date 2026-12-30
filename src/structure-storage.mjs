import {capture} from './history.mjs';
import {taskIssue} from './task-eligibility.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseDocument,stringify} from 'yaml';
import {bodyVersion,digest} from './core.mjs';
import {parseSkillMetadata} from './metadata.mjs';
import {identity} from './skill-files.mjs';
import {checkNewSuite,groupSuites,restoreSuiteMember} from './suite-storage.mjs';

const exists=file=>!!fs.lstatSync(file,{throwIfNoEntry:false});
const key=name=>name.normalize('NFC').toLowerCase();
const text=value=>typeof value==='string'&&value.trim()&&value.isWellFormed()&&!value.includes('\0');

function extraFields(body){
  const header=body.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if(!header)return {};
  const doc=parseDocument(header[1],{uniqueKeys:true});
  if(doc.errors.length||doc.warnings.length||!doc.has('name')||!doc.has('description')){
    throw Error('无法完整保留技能头部配置，请先检查原技能的 YAML。');
  }
  const {name,description,...extra}=doc.toJS({maxAliasCount:50});
  return extra;
}

function documentFor(output,extra){
  const {name,description,body}=output;
  if(!text(name)||name.length>64||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||
     /^(cache|marketplace|skills?-marketplace)$/.test(name))throw Error('新技能名称无效，请重新生成方案。');
  if(!text(description)||description.length>1024||!text(body)||/^\s*---[ \t]*\r?\n/.test(body)){
    throw Error('新技能的说明或正文无效，请重新生成方案。');
  }
  const document='---\n'+stringify({name,description,...extra},{lineWidth:0})+'---\n'+body;
  parseSkillMetadata(document,name+'/SKILL.md');
  if(!isDeepStrictEqual(extraFields(document),extra))throw Error('无法保留原技能的头部配置。');
  return document;
}

function readAsset(file,consume){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    if(!fs.fstatSync(fd).isFile())throw Error('附属文件已变化：'+file);
    const buffer=Buffer.allocUnsafe(65536);
    let n;
    while((n=fs.readSync(fd,buffer)))consume(buffer.subarray(0,n));
  }finally{fs.closeSync(fd)}
}

function fingerprint(file){
  const hash=createHash('sha256');
  readAsset(file,chunk=>hash.update(chunk));
  return hash.digest('hex');
}

function collectAssets(skills){
  const assets=new Map();
  function visit(root,dir=''){
    for(const name of fs.readdirSync(path.join(root,dir))){
      const relative=path.join(dir,name),source=path.join(root,relative);
      const stat=fs.lstatSync(source);
      if(!stat.isDirectory()&&!stat.isFile())throw Error('不支持复制符号链接或特殊文件：'+relative);
      if(relative==='SKILL.md'&&stat.isFile())continue;
      if(key(name)==='skill.md')throw Error('包含嵌套技能或正文文件名冲突，请先单独整理：'+relative);
      const entry={source,relative,dir:stat.isDirectory(),mode:stat.mode&0o777};
      const previous=assets.get(key(relative));
      if(previous){
        if(previous.relative!==relative||previous.dir!==entry.dir||previous.mode!==entry.mode||
           (!entry.dir&&fingerprint(source)!==fingerprint(previous.source))){
          throw Error('合并时附属文件冲突，请先核对：'+relative);
        }
      }else assets.set(key(relative),entry);
      if(entry.dir)visit(root,relative);
    }
  }
  for(const skill of skills)visit(skill.path);
  return assets;
}

function copyAssets(manager,assets,destination){
  for(const {source,relative,dir,mode} of assets.values()){
    const file=path.join(destination,relative);
    manager.safe(source);
    manager.safe(file);
    if(dir){fs.mkdirSync(file,{mode:0o700});continue}
    const fd=fs.openSync(file,'wx',0o600);
    try{
      readAsset(source,chunk=>fs.writeFileSync(fd,chunk));
      fs.fchmodSync(fd,mode);
    }finally{fs.closeSync(fd)}
  }
  for(const {relative,dir,mode} of [...assets.values()].reverse()){
    if(dir)fs.chmodSync(path.join(destination,relative),mode);
  }
}

function verifyActive(manager,skill,manifest){
  manager.checkStoredSkill(skill);
  const issue=taskIssue(manager,skill);
  if(issue)throw Error('仅支持可用的受管技能。'+issue);
  if(digest(skill.path,undefined,manifest)!==skill.hash)throw Error('技能文件已变化，请先扫描：'+skill.name);
  manager.validateRefs(skill.id);
}

function prepare(manager,plan,repoId,claimed,manifests){
  const {kind,sourceIds,outputs}=plan;
  const skills=manager.selectSkills(sourceIds);
  if(!Array.isArray(outputs)||!(kind==='split'&&skills.length===1&&outputs.length>=2||
      kind==='merge'&&skills.length>=2&&outputs.length===1||
      kind==='suite'&&skills.length>=2&&!outputs.length))throw Error('拆分或整合的技能数量无效。');
  const first=skills[0];
  if(skills.some(s=>s.repoId!==(repoId??first.repoId)))throw Error('仅支持同一仓库内的技能。');
  if(kind==='suite'){
    for(const skill of skills)verifyActive(manager,skill);
    checkNewSuite(manager,first.repoId,plan.suiteName,skills);
    const name='套件/'+key(plan.suiteName);
    if(claimed.has(name))throw Error('所选方案的套件名称重复：'+plan.suiteName);
    claimed.add(name);
    return {skills,suite:{name:plan.suiteName,skillIds:sourceIds}};
  }
  for(const skill of skills){
    const manifest=manifests&&new Map();
    verifyActive(manager,skill,manifest);
    manifests?.set(skill.id,manifest);
  }
  const assets=collectAssets(skills);
  const headers=skills.map(s=>extraFields(manager.readSkill(s.id)));
  if(headers.some(h=>!isDeepStrictEqual(h,headers[0])))throw Error('原技能头部配置不同，合并可能改变工具权限或使用限制，请先核对。');
  const scope=manager.sharedRepoIds(first.repoId);
  const existing=manager.state.skills.filter(s=>scope.includes(s.repoId));
  const base=manager.repo(first.repoId).path;
  const files=outputs.map(output=>{
    const document=documentFor(output,headers[0]),name=output.name;
    if(claimed.has(name)||existing.some(s=>key(s.slug)===name||key(s.name)===name)||exists(path.join(base,name))){
      throw Error('新技能与已有名称或目录冲突：'+name);
    }
    claimed.add(name);
    return {name,document};
  });
  return {skills,assets,files,categoryId:first.categoryId};
}

export function structureWarning(manager,plan){
  try{prepare(manager,plan,null,new Set());return ''}
  catch(error){return error.message}
}

export function applyStructure(manager,review,selected){
  if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length)throw Error('请勾选不同的拆分或整合方案。');
  const plans=new Map(review.plans.map(plan=>[plan.id,plan]));
  const targets=new Map(review.targets.map(t=>[t.id,t]));
  const claimed=new Set(),seen=new Set(),originals=new Set(),manifests=new Map();
  const work=selected.map(id=>{
    const plan=plans.get(id);
    if(!plan)throw Error('仅可应用本次审查生成的方案。');
    if(plan.warning)throw Error(plan.warning);
    const prepared=prepare(manager,plan,review.repoId,claimed,manifests);
    for(const skill of prepared.skills){
      if(seen.has(skill.id))throw Error('多个方案使用同一技能，请只选其中一个。');
      seen.add(skill.id);
      if(!prepared.suite)originals.add(skill.id);
      const target=targets.get(skill.id);
      if(!target||target.path!==skill.path||target.hash!==skill.hash||target.version!==manager.readSkillDocument(skill.id).version){
        throw Error('原技能与审查时不一致，请重新审查。');
      }
    }
    return {...prepared,plan};
  });
  const created=[],moved=[];
  for(const {files,assets,categoryId,skills,plan,suite} of work){
    if(suite){
      groupSuites(manager,review.repoId,[suite]);
      for(const skill of skills)moved.push({id:skill.id,path:skill.path,identity:skill.identity,
        parentIdentity:identity(path.dirname(targets.get(skill.id).path))});
      continue;
    }
    const outputs=[];
    for(const {name,document} of files){
      const manifest=new Map();
      const skill=manager.installReviewedSkill(review.repoId,categoryId,name,document,dir=>copyAssets(manager,assets,dir),manifest);
      manifests.set(skill.id,manifest);
      outputs.push(skill);
      created.push({id:skill.id,hash:skill.hash,path:skill.path,version:bodyVersion(document)});
    }
    const identify=({id,name})=>({id,name});
    const relation={kind:plan.kind,originals:skills.map(identify),outputs:outputs.map(identify)};
    const context={reviewId:review.id,planId:plan.id,relation};
    for(const skill of [...skills,...outputs]){
      capture(manager,skill,originals.has(skill.id)?'structureOriginal':'structureOutput',
        {...context,manifest:manifests.get(skill.id)});
    }
  }
  if(originals.size){
    manager.trashSkills([...originals]);
    const scope=manager.sharedRepoIds(review.repoId);
    manager.syncLinks(manager.state.agents.filter(a=>scope.includes(a.repoId)));
  }
  review.rollback={created,moved,originals:manager.state.trash.filter(s=>originals.has(s.id)).map(({id,deletedAt})=>({id,deletedAt}))};
  review.applied=[...selected];
  review.phase='applied';
  manager.event(`已应用 ${selected.length} 项拆分或整合方案`+(created.length?`，生成 ${created.length} 个技能`:'')+
    (moved.length?`，将 ${moved.length} 个技能整理为套件`:''));
}

export function restoreStructure(manager,review){
  const {originals,created,moved=[]}=review.rollback;
  const manifests=new Map();
  for(const item of created){
    const skill=manager.skill(item.id);
    verifyActive(manager,skill);
    if(skill.repoId!==review.repoId||skill.hash!==item.hash||skill.path!==item.path||
       manager.readSkillDocument(skill.id).version!==item.version)throw Error('新技能已修改或移动，无法直接恢复。');
  }
  for(const item of originals){
    const saved=manager.state.trash.find(s=>s.id===item.id&&s.deletedAt===item.deletedAt);
    const target=review.targets.find(t=>t.id===item.id);
    if(!saved||saved.repoId!==review.repoId||saved.originalPath!==target.path||saved.path!==manager.trashPath(saved)){
      throw Error('原技能已移出回收站或发生变化，无法直接恢复。');
    }
    manager.checkSkillDirectory(saved);
    const manifest=new Map();
    if(saved.hash!==target.hash||digest(saved.path,undefined,manifest)!==target.hash)throw Error('回收站中的原技能已变化，无法直接恢复。');
    manifests.set(item.id,{manifest,hash:target.hash});
    for(const ref of saved.refs)if(exists(ref.path))throw Error('原共享入口已被占用：'+ref.path);
  }
  const targets=new Map(review.targets.map(t=>[t.id,t]));
  for(const item of moved){
    const skill=manager.skill(item.id),target=targets.get(item.id);
    verifyActive(manager,skill);
    if(!target||skill.repoId!==review.repoId||!skill.suite||skill.path!==item.path||
       skill.identity!==item.identity||skill.hash!==target.hash||manager.readSkillDocument(skill.id).version!==target.version)
      throw Error('套件成员已修改或移动，无法直接恢复。');
    restoreSuiteMember(manager,skill,target.path,item.parentIdentity);
  }
  if(created.length)manager.trashSkills(created.map(s=>s.id));
  if(originals.length)manager.restoreSkills(originals.map(s=>s.id));
  for(const item of originals){
    const skill=manager.skill(item.id),{manifest,hash}=manifests.get(item.id);
    if(skill.hash!==hash)throw Error('原技能在恢复时已变化，请重新核对。');
    capture(manager,skill,'structureRestore',{reviewId:review.id,manifest});
  }
  review.phase='restored';
  manager.event('已恢复拆分或整合前的技能');
}

export {collectAssets,copyAssets,documentFor,extraFields,verifyActive};
