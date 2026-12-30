import fs from 'node:fs';
import path from 'node:path';
import {hash,createHash} from 'node:crypto';
import {digest, readBody, within} from './skill-files.mjs';
import {parseSkillMetadata} from './metadata.mjs';

const checksum=value=>hash('sha256',value);
const signature=value=>checksum(JSON.stringify(value));

export function createHistory(db) {
  db.exec(`
    CREATE TABLE history_text (version TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE skill_history (
      id INTEGER PRIMARY KEY, skillId TEXT NOT NULL, time INTEGER NOT NULL,
      source TEXT NOT NULL, hash TEXT, version TEXT, manifest TEXT, issue TEXT,
      context TEXT NOT NULL
    );
    CREATE INDEX history_by_skill ON skill_history(skillId,id DESC);
  `);
}

export function latestSkillSnapshot(manager,skill){
  manager.latestVersion??=manager.db.prepare('SELECT hash,version,issue FROM skill_history WHERE skillId=? ORDER BY id DESC LIMIT 1');
  return manager.active?.historyBySkill?.get(skill.id)??manager.latestVersion.get(skill.id);
}

export function needsHistory(manager,skill){
  const last=latestSkillSnapshot(manager,skill);
  return !last || last.hash!==skill.hash || !!last.issue;
}

function readSnapshot(skill,manifest,observe){
  const files=manifest??new Map();
  const directoryHash=manifest?skill.hash:digest(skill.path,observe,files);
  const bytes=readBody(skill.path);
  const body=bytes.toString('utf8'), version=checksum(bytes);
  if(checksum(body)!==version)throw Error('正文不是有效的 UTF-8 文本');
  const main=files.get('SKILL.md');
  if(main?.[0]==='f'&&main[2]!==version)throw Error('读取期间正文已变化，请重新扫描');
  return {hash:directoryHash,version,body,manifest:JSON.stringify([...files])};
}

function validateBody(body){
  try {parseSkillMetadata(body,'SKILL.md');return null}
  catch(error){return error.message}
}

function assetChanges(oldFiles,newFiles){
  if(!oldFiles||!newFiles)return null;
  const before=new Map(JSON.parse(oldFiles)),after=new Map(JSON.parse(newFiles));
  const changes=[];
  for(const name of new Set([...before.keys(),...after.keys()])){
    if(name==='SKILL.md'||JSON.stringify(before.get(name))===JSON.stringify(after.get(name)))continue;
    changes.push({name,change:!before.has(name)?'新增':!after.has(name)?'移除':'修改'});
  }
  return changes;
}

const stale=()=>Error('技能、共享入口或历史版本已变化，未恢复。请重新比较。');

export function capture(manager,skill,source,details={}){
  const {manifest,previousHash,error,reviewId,planId,relation,restoredFrom,expected}=details;
  const history=manager.active.history??=[];
  const last=latestSkillSnapshot(manager,skill);
  const time=Date.now(),skillId=skill.id;
  let item;
  if(error){
    item={issue:'本次未取得可靠快照。'+error,hash:details.observedHash};
  }else{
    try {
      item=readSnapshot(skill,manifest);
    }catch(problem){
      if(!['initial','external'].includes(source))throw problem;
      item={issue:'本次未取得可靠快照。'+problem.message,hash:skill.hash};
    }
    if(!['before','external'].includes(source)&&item.hash!==skill.hash)throw stale();
    if(source==='before')item.issue=validateBody(item.body);
  }
  const oldHash=previousHash??skill.hash;
  if(!last && oldHash && oldHash!==item.hash){
    history.push({skillId,time,source:'prior',hash:oldHash,context:{},issue:'旧记录仅有目录摘要，无法还原原正文及附属文件。'});
  }
  if(source==='before'){
    if(expected&&item.hash!==expected.hash)throw stale();
    source=details.source==='restore'?'beforeRestore':oldHash!==item.hash?'external':'baseline';
  }else if(source==='external'&&!last&&previousHash===item.hash){
    source='baseline';
  }
  if(['baseline','external'].includes(source)&&last&&(item.hash??null)===(last.hash??null)&&(item.version??null)===(last.version??null)&&
    (item.issue??null)===(last.issue??null))return;
  if(source==='restore'&&(item.version!==expected.targetVersion||assetChanges(expected.manifest,item.manifest).length))throw stale();
  const entry={skillId,time,source,...item,context:{reviewId,planId,relation,restoredFrom}};
  if(source==='healthRepair'||source==='healthUndo')entry.context.batch=details.batch;
  history.push(entry);
  (manager.active.historyBySkill??=new Map()).set(skillId,entry);
}

export function flushHistory(manager){
  const items=manager.active.history;
  if(!items?.length)return;
  const text=manager.db.prepare('INSERT OR IGNORE INTO history_text(version,body) VALUES(?,?)');
  const add=manager.db.prepare('INSERT INTO skill_history(skillId,time,source,hash,version,manifest,issue,context) VALUES(?,?,?,?,?,?,?,?)');
  for(const item of items){
    if(item.version)text.run(item.version,item.body);
    add.run(item.skillId,item.time,item.source,item.hash??null,item.version??null,item.manifest??null,item.issue??null,JSON.stringify(item.context));
  }
}

function summary(record){
  const {id,time,source,version,issue,context}=record;
  return {id,time,source,hasBody:!!version,issue,...JSON.parse(context)};
}

function list(db,skillId,before){
  if(before!==undefined&&!Number.isSafeInteger(before))throw Error('历史分页位置无效');
  const rows=db.prepare(`SELECT id,time,source,t.version,issue,context FROM skill_history h LEFT JOIN history_text t ON h.version=t.version
    WHERE skillId=? AND id<? ORDER BY id DESC LIMIT 41`).all(skillId,before??Number.MAX_SAFE_INTEGER);
  return {items:rows.slice(0,40).map(summary),more:rows.length>40};
}

function load(db,skillId,id,previous=false){
  if(!Number.isSafeInteger(id))throw Error('请选择有效的历史记录');
  const row=db.prepare(`SELECT h.*, t.body FROM skill_history h LEFT JOIN history_text t ON h.version=t.version
    WHERE h.skillId=? AND h.id${previous?'<':'='}? ORDER BY h.id DESC LIMIT 1`).get(skillId,id);
  if(!row)return null;
  if(!row.version||row.body===null||checksum(row.body)!==row.version){
    row.issue??='未找到可核实的正文快照，无法恢复。';
    row.body=null;
  }
  return row;
}

function sharing(manager,skill){
  const refs=manager.state.refs.filter(r=>r.skillId===skill.id);
  for(const ref of refs){
    manager.checkRef(ref);
    if(ref.target!==skill.path)throw Error('共享入口与技能位置不一致，请先检查入口。');
  }
  const agents=manager.state.agents.filter(a=>a.sourceDirs.some(dir=>refs.some(r=>within(dir,r.path))))
    .map(({id,name,enrollment})=>({id,name,enrollment}));
  return {agents,refs:refs.map(r=>[r.agentId,r.path,r.target,fs.lstatSync(r.path).ino])};
}

function compare(manager,skill,id){
  const record=load(manager.db,skill.id,id);
  if(!record)throw Error('所选历史记录不属于该技能或已不可用');
  const previous=load(manager.db,skill.id,id,true);
  const result={record:{...summary(record),body:record.body},
    previous:previous&&{...summary(previous),body:previous.body},
    changes:assetChanges(previous?.manifest,record.manifest),file:path.join(skill.path,'SKILL.md')};
  try {
    manager.checkSkillDirectory(skill);
    const stat=fs.lstatSync(result.file);
    const stamps=createHash('sha256');
    const current=readSnapshot(skill,undefined,(_,s)=>{
      stamps.update(JSON.stringify([s.dev,s.ino,s.ctimeMs,s.mtimeMs,s.mode,s.size]));
    });
    result.current=current.body;
    result.compared=assetChanges(record.manifest,current.manifest);
    const shared=sharing(manager,skill);
    result.agents=shared.agents;
    result.reason=record.issue||validateBody(record.body)||
      (!stat.isFile()?'当前正文不是普通文件，无法安全替换。':
      current.version===record.version?'正文与当前版本相同，无需恢复。':'');
    if(!result.reason){
      result.token=signature([skill.id,skill.identity,skill.revision,skill.path,stat.ino,stat.ctimeMs,
        current.hash,current.version,stamps.digest('hex'),record.id,record.version,shared]);
    }
    return {result,current,shared};
  }catch(error){
    result.reason='无法核实当前文件或共享入口。'+error.message;
    return {result};
  }
}

export function skillHistory(manager,{op,skillId,id,token,before}={}){
  const skill=manager.state.skills.find(s=>s.id===skillId&&!s.readOnly);
  if(!skill)throw Error('请选择仍在仓库中的受管技能');
  if(op==='list')return list(manager.db,skillId,before);
  if(op==='preview')return compare(manager,skill,id).result;
  if(op!=='restore')throw Error('不支持的历史操作');
  return manager.tx(()=>{
    const {result,current,shared}=compare(manager,skill,id);
    if(!token||token!==result.token)throw stale();
    manager.editSkill(skillId,result.record.body,current.version,undefined,{
      source:'restore',restoredFrom:id,
      expected:{hash:current.hash,manifest:current.manifest,targetVersion:checksum(result.record.body)}
    });
    if(signature(sharing(manager,skill))!==signature(shared))throw stale();
    manager.event('已恢复技能正文：'+skill.name);
    return {skillId,restoredFrom:id};
  });
}
