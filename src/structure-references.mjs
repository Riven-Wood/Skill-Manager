import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {inspectEntry,references} from './health-check.mjs';
import {parseSkillMetadata} from './metadata.mjs';
import {readFlags,within} from './skill-files.mjs';

function originals(manager,review,selected,omit) {
  if(review.mode!=='structure'||!['ready','applied','restored'].includes(review.phase))
    throw Error('请在拆分或整合方案中核对引用。');
  if(review.phase!=='ready'&&review.referenceTargets)return review.referenceTargets;
  if(review.phase!=='ready')selected=review.applied;
  if(selected!==undefined&&!Array.isArray(selected))throw Error('请选择拆分或整合方案。');
  const ids=new Set(selected?.length?selected:review.plans.map(p=>p.id));
  const plans=review.plans.filter(p=>ids.has(p.id));
  if(plans.length!==ids.size||!plans.length)throw Error('没有可核对的拆分或整合方案。');
  const sources=new Map(review.targets.map(t=>[t.id,t]));
  const refs=Map.groupBy(manager.state.refs,r=>r.skillId);
  const deleted=new Map(manager.state.trash.map(t=>[t.id,t]));
  return plans.flatMap(plan=>plan.sourceIds.map(id=>{
    const target=sources.get(id);
    const name=parseSkillMetadata(target.body,'SKILL.md').name;
    let entries;
    if(review.phase==='applied'&&plan.kind!=='suite'){
      entries=deleted.get(id)?.refs;
      if(!entries)omit(target.path,'历史记录未保留原共享入口，无法检查对这些入口的引用。');
    }else{
      const skill=manager.skill(id);
      const expected=review.phase==='applied'?review.rollback?.moved?.find(item=>item.id===id)?.path:target.path;
      if(skill.path!==expected||skill.name!==name||manager.readSkillDocument(id).version!==target.version)
        throw Error('原技能已变化，请重新审查。');
      entries=refs.get(id);
      for(const ref of entries||[])inspectEntry(manager,skill,ref,(_kind,file,reason)=>{throw Error(file+' · '+reason)});
    }
    return {id,name,path:target.path,entries:(entries||[]).map(({agentId,path})=>({agentId,path})),
      outputs:plan.outputs.map(output=>output.name),...(plan.kind==='suite'?{suiteName:plan.suiteName}:{})};
  }));
}

const normalized=value=>value.normalize('NFC').toLowerCase();
const literals=values=>[...values].sort((a,b)=>b.length-a.length).map(v=>RegExp.escape(v)).join('|');

function matcher(targets,home) {
  const paths=new Map();
  for(const target of targets)for(const {path:dir} of [target,...target.entries])
    paths.set(dir.normalize('NFC'),target.id);
  const names=Map.groupBy(targets,t=>normalized(t.name));
  const namePattern=new RegExp('(?<![a-z0-9_-])(?:'+literals(names.keys())+')(?![a-z0-9_-])','giu');
  // Unquoted macOS paths can contain spaces. Match the known prefix before
  // splitting surrounding prose, then resolve any trailing components.
  const roots=[...paths.keys()];
  for(const dir of paths.keys())if(within(home,dir))roots.push('~/'+path.relative(home,dir));
  const prefix=new RegExp('(?<![a-z0-9_./:-])(?:'+literals(roots)+')(?=$|[/\\s#\u0060"\'，。；：、（）)\\],;])(?:/[^\\s\u0060"\'，。；、）)<>\\]]*)?','gu');
  return function match(source,file,line,add){
    const refs=references(line);
    for(const m of line.matchAll(prefix))refs.add(m[0]);
    for(const m of line.matchAll(/(?:^|[\s"'=(（：])((?:file:\/\/|[\w.-]+\/|\{[^\s]+?\}\/)[^\s，。；、："`')）<>\]]+)/gu))refs.add(m[1]);
    for(const m of line.matchAll(/\b(?:path\.(?:join|resolve)|Path)\s*\([^)]*?SKILL\.md[^)]*\)/gi))add('dynamic',m[0],[]);
    const matched=new Set();
    for(const raw of refs){
      if(/^(?:https?:|\/\/|mailto:|data:|#)/i.test(raw))continue;
      let value;
      try{
        value=raw.startsWith('file://')?fileURLToPath(raw):decodeURIComponent(raw.split('#')[0]);
      }catch{add('dynamic',raw,[]);continue}
      if(value.startsWith('~/'))value=path.join(home,value.slice(2));
      if(/[\x00${}*?<>|\\]/.test(value)){
        add('dynamic',raw,[]);
        continue;
      }
      const absolute=path.resolve(path.dirname(file),value).normalize('NFC');
      // Relative links inside the source's own directory move with its files.
      if(!path.isAbsolute(value)&&within(source.path.normalize('NFC'),absolute))continue;
      for(let dir=absolute;dir!=='/';dir=path.dirname(dir)){
        const id=paths.get(dir);
        if(!id)continue;
        add('path',raw,[id]);
        matched.add(id);
        break;
      }
    }
    for(const match of line.matchAll(namePattern)){
      const ids=names.get(normalized(match[0]))?.map(t=>t.id).filter(id=>id!==source.id&&!matched.has(id));
      if(ids?.length)add('name',match[0],ids);
    }
  };
}

function readLines(file,buffer,accept) {
  const fd=fs.openSync(file,readFlags);
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile())throw Error('文件类型已变化');
    const decoder=new TextDecoder('utf-8',{fatal:true});
    const digest=createHash('sha256');
    let tail='',line=0;
    for(let left=stat.size;left>0;){
      const n=fs.readSync(fd,buffer,0,Math.min(left,buffer.length));
      if(!n)throw Error('读取期间文件已变化');
      left-=n;
      const chunk=buffer.subarray(0,n);
      if(chunk.includes(0))throw Error('二进制或非 UTF-8 文本');
      digest.update(chunk);
      const block=tail+decoder.decode(chunk,{stream:left>0});
      const end=left?block.lastIndexOf('\n')+1:block.length;
      tail=block.slice(end);
      if(tail.length>16*1024*1024)throw Error('单行过长，请手动核对');
      if(!end)continue;
      const lines=block.slice(0,end).split(/\r\n?|\n/);
      if(left)lines.pop();
      for(const text of lines)accept(text.normalize('NFC'),++line);
    }
    return digest.digest('hex');
  }finally{fs.closeSync(fd)}
}

const stamp=stat=>[stat.dev,stat.ino,stat.ctimeMs,stat.size,stat.mode].join('/');

export function structureReferences(manager,review,selected) {
  const omitted=[],hits=[],checked=new Map();
  const omit=(file,reason)=>omitted.push({file,reason});
  const targets=originals(manager,review,selected,omit);
  const match=matcher(targets,manager.home);
  const hash=createHash('sha256');
  let files=0,skills=0;
  const buffer=Buffer.allocUnsafe(256*1024);
  function inspect(source,file){
    const before=hits.length;
    function inspectLine(line,number){
      if(!line)return;
      const seen=new Set();
      match(source,file,line,(kind,raw,ids)=>{
        const key=kind+raw;
        if(seen.has(key))return;
        seen.add(key);
        const index=Math.max(0,line.indexOf(raw)-70);
        const snippet=(index?'…':'')+line.slice(index,index+240).toWellFormed()+(index+240<line.length?'…':'');
        hits.push({kind,file,line:number,reference:raw.slice(0,512).toWellFormed(),snippet,ids});
      });
    }
    try{
      const digest=readLines(file,buffer,inspectLine);
      files++;
      if(before!==hits.length)hash.update(JSON.stringify([file,digest]));
    }catch(error){
      hits.length=before;
      omit(file,error.code==='ERR_ENCODING_INVALID_ENCODED_DATA'?'非 UTF-8 文本':error.message);
    }
  }
  function visit(source,file){
    let stat;
    try{stat=fs.lstatSync(file)}
    catch(error){omit(file,error.message);return}
    checked.set(file,stamp(stat));
    if(stat.isFile())return inspect(source,file);
    if(!stat.isDirectory()){omit(file,'未跟随符号链接或读取特殊文件');return}
    let names;
    try{
      if(fs.realpathSync(file)!==file)throw Error('目录实际位置已变化');
      names=fs.readdirSync(file).sort();
    }catch(error){omit(file,error.message);return}
    for(const name of names)visit(source,path.join(file,name));
  }
  for(const source of manager.state.skills){
    if(source.readOnly)continue;
    try{manager.checkSkillDirectory(source)}
    catch(error){omit(source.path,error.message);continue}
    skills++;
    visit(source,source.path);
  }
  for(const [file,previous] of checked){
    if(stamp(fs.lstatSync(file))!==previous)throw Error('核对期间文件已变化，请重新检查引用。'+file);
  }
  const report={phase:review.phase,targets,hits,omitted,skills,files};
  const token=hash.update(JSON.stringify([review.id,report])).digest('hex');
  return {...report,token};
}
