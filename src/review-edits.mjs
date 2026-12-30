import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {bodyVersion} from './core.mjs';
import {parseSkillMetadata} from './metadata.mjs';

const kinds = new Set(['edit','keep','automate','move','verify']);
const text = value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0');
const lf = value => value.replaceAll('\r\n','\n');

function referenceText(target,file) {
  const entry=path.join(target.path,file);
  const actual=fs.realpathSync(entry);
  if (!actual.startsWith(fs.realpathSync(target.path)+path.sep)) throw Error('引用文件指向技能目录外');
  const fd=fs.openSync(actual,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const stat=fs.fstatSync(fd);
    if (!stat.isFile()||stat.size>4*1024*1024) throw Error('仅支持引用不超过 4 MB 的普通文本文件');
    return lf(fs.readFileSync(fd,'utf8'));
  } finally { fs.closeSync(fd); }
}

function headerEnd(body) {
  const header = body.match(/^\uFEFF?(?:---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)|# +[^\r\n]+\r?\n)/);
  if (!header) throw Error('无法识别技能头部，请重新检查文件');
  return header[0].length;
}

// Match the Agent's LF quotes against the snapshot, preserving even mixed line endings outside an edit.
function documentFor(body) {
  const source = body.slice(headerEnd(body));
  const normalized = lf(source);
  const skipped = Array.from(source.matchAll(/\r\n/g), (m,i) => m.index - i);
  function offset(index) {
    let n=0;
    while (n < skipped.length && skipped[n] < index) n++;
    return index+n;
  }
  return {normalized, quote:(start,end)=>source.slice(offset(start),offset(end)), eol:body.match(/\r?\n/)[0]};
}

export function normalizeFindings(review, rawFindings) {
  if (!Array.isArray(rawFindings)) throw Error('findings 必须是数组');
  const targets = new Map(review.targets.map(target=>[target.id,target]));
  const documents = new Map();
  const references = new Map();
  return rawFindings.map((raw,index)=>{
    const fail = reason=>{ throw Error('第 '+(index+1)+' 条建议'+reason); };
    const {skillId,kind,file='SKILL.md',original,replacement,issue,reason}=raw??{};
    const target = targets.get(skillId);
    if (!target || !kinds.has(kind)) fail('的技能或类型无效');
    if (!text(file) || !file.trim() || /[\\\x00-\x1f]/.test(file) || file.split('/').some(p=>!p || p==='.' || p==='..')) fail('的文件名必须为技能内的相对路径');
    if (![original,issue,reason].every(v=>text(v)&&v.trim())) fail('须提供原文、问题和理由');
    if ((kind==='edit'||replacement!==undefined) && !text(replacement)) fail('的替换文本无效，删除请填写空字符串');
    const finding={id:randomUUID(),skillId,kind,file,original,issue,reason};
    if (replacement!==undefined) finding.replacement=replacement;
    if (kind!=='edit') {
      const key=path.join(target.path,file);
      if (!references.has(key)) {
        try {references.set(key,file==='SKILL.md'?lf(target.body):referenceText(target,file))}
        catch(error){fail('的引用文件无法核对。'+error.message)}
      }
      if (!references.get(key).includes(lf(original))) fail('未在 '+file+' 中找到对应原文，请逐字引用');
      return finding;
    }
    if (file!=='SKILL.md') fail('只能修改 SKILL.md 正文，附属文件请提交其他类型的建议');
    if (!documents.has(skillId)) documents.set(skillId,documentFor(target.body));
    const doc=documents.get(skillId);
    const needle=lf(original);
    const start=doc.normalized.indexOf(needle);
    if (start<0) fail('的原文不在 SKILL.md 正文中，请逐字引用并避开头部');
    if (doc.normalized.indexOf(needle,start+1)!==-1) fail('的原文重复，请补充相邻文字以明确位置');
    if (needle===lf(replacement)) fail('没有实际修改，请使用 keep');
    finding.original=doc.quote(start,start+needle.length);
    const eol=finding.original.match(/\r?\n/)?.[0]??doc.eol;
    finding.replacement=lf(replacement).replaceAll('\n',eol);
    return finding;
  });
}

export function buildCandidates(review, selected) {
  if (!Array.isArray(selected) || new Set(selected).size!==selected.length) throw Error('所选建议无效或重复');
  const choices=new Map(review.findings.map(f=>[f.id,f]));
  const edits=selected.map(id=>{
    const f=choices.get(id);
    if (f?.kind!=='edit'||f.file!=='SKILL.md') throw Error('只能采纳本次审查中可修改正文的建议');
    return f;
  });
  const bySkill=Map.groupBy(edits,f=>f.skillId);
  return review.targets.map(target=>{
    const {id,body}=target;
    if (!bySkill.has(id)) return {id,body};
    const from=headerEnd(body);
    const changes=bySkill.get(id).map(f=>({start:body.indexOf(f.original,from),...f})).sort((a,b)=>a.start-b.start);
    let cursor=0, candidate='';
    for (const {start,original,replacement} of changes) {
      if (start<cursor) throw Error('「'+target.name+'」所选建议的原文重叠，请分开选择');
      candidate+=body.slice(cursor,start)+replacement;
      cursor=start+original.length;
    }
    candidate+=body.slice(cursor);
    if (candidate===body) throw Error('「'+target.name+'」所选建议合并后无变化');
    parseSkillMetadata(candidate,path.join(target.path,'SKILL.md'));
    return {id,body:candidate};
  });
}

export function applyEdits(manager, review, selected) {
  const candidates=buildCandidates(review,selected);
  if (!selected.length) throw Error('请至少选择一条可修改正文的建议');
  candidates.forEach(({id,body},i)=>{
    const target=review.targets[i];
    if (body!==target.body) manager.editSkill(id,body,target.version,undefined,{source:'review',reviewId:review.id});
  });
  review.applied=[...selected];
  review.phase='applied';
}

export function restoreEdits(manager, review) {
  const candidates=buildCandidates(review,review.applied);
  candidates.forEach(({id,body},i)=>{
    const target=review.targets[i];
    if (body===target.body) return;
    manager.editSkill(id,target.body,bodyVersion(body),undefined,{source:'reviewRestore',reviewId:review.id});
  });
  review.phase='restored';
}
