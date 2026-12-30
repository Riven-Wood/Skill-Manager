import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {bodyVersion} from './core.mjs';
import {checkSkills} from './health-check.mjs';
import {parseSkillMetadata} from './metadata.mjs';
import {digest} from './skill-files.mjs';

const stale=()=>Error('体检范围、文件、草稿或共享位置已变化。请重新体检后预览。');
const sign=value=>bodyVersion(JSON.stringify(value));

function scopeStamp(manager,skill){
  const refs=manager.state.refs.filter(r=>r.skillId===skill.id).map(r=>[r.agentId,r.path,r.target]);
  return sign([skill.identity,skill.repoId,skill.path,refs]);
}

// Restrict replacements to the link target or a standalone documented path. A
// command argument may intentionally be relative to another working directory.
function referenceOffset(line,reference,after){
  const start=line.indexOf(reference);
  if(start<0||line.lastIndexOf(reference)!==start)return -1;
  if(/(?:示例|举例|例如|输出|保存到|生成|工作目录|命令行|相对路径|\b(?:example|output|generate|cd|cwd|working directory)\b)/i.test(line))return -1;
  const left=line.slice(0,start),right=line.slice(start+reference.length);
  if(left.endsWith('](')&&right.startsWith(')')&&!left.includes('`'))return start;
  if(!left.endsWith('`')||!right.startsWith('`')||left.endsWith('``')||right.startsWith('``'))return -1;
  if(!/^(?:scripts|references|assets|templates|docs|prompts|helpers|shared|tools|data)\//.test(after))return -1;
  return start;
}

function editsFor(body,issues,skip){
  const edits=[];
  const bom=body.startsWith('\uFEFF')?1:0;
  const yaml=body.slice(bom).match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  const header=issues.find(i=>i.kind==='legacy')?.proposedHeader;
  if(header){
    const {before}=header;
    const after=before?header.after:header.after.replaceAll('\n',body.match(/\r?\n/)?.[0]||'\n');
    if(!body.startsWith(before,bom))throw stale();
    edits.push({kind:'header',line:1,before,after,start:bom});
  }
  const refs=Map.groupBy(issues.filter(i=>i.kind==='missing'),i=>i.line);
  if(refs.has(undefined))skip('断开的链接需要核实原文件',refs.get(undefined).length);
  let fence='',offset=0;
  const lines=body.split('\n');
  for(const [index,line] of lines.entries()){
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})/);
    if(marker){
      if(!fence)fence=marker[1];
      else if(marker[1].startsWith(fence)&&!line.slice(marker[0].length).trim())fence='';
    }
    for(const issue of refs.get(index+1)||[]){
      const {reference:before,candidates}=issue;
      if(!candidates?.length){skip('未找到可靠的同名文件');continue}
      if(candidates.length!==1){skip('有多个同名文件');continue}
      const after=candidates[0];
      const start=referenceOffset(line,before,after);
      if(marker||fence||offset<bom+(yaml?.[0].length||0)||start<0||/^(?:\t| {4})/.test(line)){
        skip('命令、示例或引用位置需核对');continue;
      }
      edits.push({kind:'reference',line:issue.line,before,after,start:offset+start});
    }
    offset+=line.length+1;
  }
  edits.sort((a,b)=>a.start-b.start);
  let cursor=0,next='';
  for(const {start,before,after} of edits){
    if(start<cursor||!body.startsWith(before,start))throw stale();
    next+=body.slice(cursor,start)+after;
    cursor=start+before.length;
  }
  return {next:next+body.slice(cursor),edits:edits.map(({start,...edit})=>edit)};
}

function plan(manager,skillIds){
  if(!Array.isArray(skillIds)||!skillIds.length||skillIds.some(id=>typeof id!=='string')||
      new Set(skillIds).size!==skillIds.length)throw Error('请选择有效的体检范围。');
  const report=checkSkills(manager,{skillIds});
  const reasons=new Map(),targets=[];
  const skip=(reason,n=1)=>reasons.set(reason,(reasons.get(reason)||0)+n);
  const issuesById=Map.groupBy(report.issues,i=>i.ids[0]);
  const draft=manager.db.prepare('SELECT 1 FROM drafts WHERE skillId=? LIMIT 1');
  for(const item of report.items){
    const issues=issuesById.get(item.id)||[];
    const eligible=[];
    for(const issue of issues){
      if(issue.kind==='uncertain')skip('路径需结合实际任务判断');
      else if(issue.comparison)skip('重名或重复项，保留所有技能');
      else if(issue.kind==='entry')skip('共享入口需单独预览修复');
      else if(issue.kind==='legacy'||issue.kind==='missing')eligible.push(issue);
      else skip('文件或格式需要人工处理');
    }
    if(!eligible.length)continue;
    if(item.readOnly||item.blocked){skip('只读、未启用或状态异常',eligible.length);continue}
    if(draft.get(item.id)){skip('已有未提交的草稿',eligible.length);continue}
    if(!item.signature||!item.parsed||issues.some(i=>['unreadable','entry','format'].includes(i.kind))){
      skip('无法完整核对文件或共享入口',eligible.length);continue;
    }
    const skill=manager.skill(item.id);
    const file=path.join(skill.path,'SKILL.md');
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||!item.signature.endsWith('-'+skill.hash)){
      skip('文件状态异常或需要先扫描',eligible.length);continue;
    }
    const {body,version}=manager.readSkillDocument(item.id,true);
    if(version!==item.version)throw stale();
    const {edits,next}=editsFor(body,eligible,skip);
    if(!edits.length)continue;
    const before=parseSkillMetadata(body,file);
    let after;
    try{after=parseSkillMetadata(next,file)}catch{skip('修改后格式无法验证',edits.length);continue}
    if(after.notice||after.name!==before.name||after.description!==before.description){
      skip('名称或用途可能变化',edits.length);continue;
    }
    const change={id:item.id,name:skill.displayName||item.name,repository:item.repository,path:item.path,edits};
    targets.push({change,next,version,hash:skill.hash,revision:skill.revision,scope:scopeStamp(manager,skill)});
  }
  const token=sign([skillIds,targets.map(({next,...t})=>t)]);
  return {targets,preview:{token,changes:targets.map(t=>t.change),skipped:Array.from(reasons,([reason,count])=>({reason,count}))}};
}

function batchRows(db,batchId){
  return db.prepare(`SELECT id,skillId,hash,version,context FROM skill_history
    WHERE source='healthRepair' AND json_extract(context,'$.batch.id')=? ORDER BY id`).all(batchId);
}

export function recentRepair(db,items){
  const last=db.prepare(`SELECT source,time,context FROM skill_history
    WHERE source IN ('healthRepair','healthUndo') ORDER BY id DESC LIMIT 1`).get();
  if(last?.source!=='healthRepair')return null;
  const {id:batchId,count}=JSON.parse(last.context).batch;
  const ids=new Set(items.map(i=>i.id));
  const rows=batchRows(db,batchId);
  if(rows.length!==count||rows.some(row=>!ids.has(row.skillId)))return null;
  return {batchId,count,time:last.time};
}

function undo(manager,batchId){
  if(typeof batchId!=='string'||!batchId)throw Error('请选择要撤销的修复。');
  const rows=batchRows(manager.db,batchId);
  if(!rows.length||rows.length!==JSON.parse(rows[0].context).batch.count)throw Error('修复记录不完整，无法整批撤销。');
  const latest=manager.db.prepare('SELECT MAX(id) AS id FROM skill_history WHERE skillId=?');
  const prior=manager.db.prepare('SELECT body FROM history_text WHERE version=?');
  const draft=manager.db.prepare('SELECT 1 FROM drafts WHERE skillId=? LIMIT 1');
  return manager.tx(()=>{
    for(const row of rows){
      const {batch}=JSON.parse(row.context);
      const skill=manager.skill(row.skillId);
      const body=prior.get(batch.original)?.body;
      if(latest.get(skill.id).id!==row.id||draft.get(skill.id)||skill.readOnly||scopeStamp(manager,skill)!==batch.scope||
         body==null||bodyVersion(body)!==batch.original||skill.hash!==row.hash||digest(skill.path)!==row.hash)
        throw Error('「'+skill.name+'」的版本、草稿或共享位置已变化，未撤销本批修复。');
      manager.validateRefs(skill.id);
      manager.editSkill(skill.id,body,row.version,undefined,{source:'healthUndo',batch:{id:batchId},expected:{hash:row.hash}});
    }
    manager.event('已撤销技能库体检修复，共 '+rows.length+' 个技能');
    return {count:rows.length};
  });
}

export function healthRepair(manager,{op,skillIds,token,batchId}={}){
  if(op==='undo')return undo(manager,batchId);
  if(!['preview','apply'].includes(op))throw Error('未知的体检修复操作。');
  const {targets,preview}=plan(manager,skillIds);
  if(op==='preview')return preview;
  if(!token||token!==preview.token)throw stale();
  if(!targets.length)throw Error('当前没有可批量修复的项目。');
  return manager.tx(()=>{
    const id=randomUUID(),count=targets.length;
    let edits=0;
    for(const target of targets){
      const {change,version,next,scope,hash}=target;
      manager.validateRefs(change.id);
      manager.editSkill(change.id,next,version,undefined,{
        source:'healthRepair',batch:{id,count,original:version,scope},expected:{hash}
      });
      edits+=change.edits.length;
    }
    manager.event(`技能库体检已修复 ${count} 个技能，共 ${edits} 处`);
    return {batchId:id,count,edits};
  });
}
