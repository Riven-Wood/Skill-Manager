import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager, EditConflict} from '../src/core.mjs';
import {normalizeFindings, buildCandidates, applyEdits, restoreEdits} from '../src/review-edits.mjs';

function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-review-')));
  const manager = new Manager({root:path.join(home,'data'),home});
  t.after(() => { manager.close(); fs.rmSync(home,{recursive:true,force:true}); });
  const src = path.join(home,'agent');
  for (const name of ['alpha', 'beta']) {
    const dir = path.join(src,name);
    fs.mkdirSync(path.join(dir,'references'),{recursive:true});
    fs.writeFileSync(path.join(dir,'references','note.md'),'仅供参考');
    fs.writeFileSync(path.join(dir,'SKILL.md'),`\uFEFF---\r\nname: ${name}\r\ndescription: 审阅\r\n---\r\n首条\r\n后续\r\n结尾\r\n`,{mode:0o600});
  }
  manager.connectAgent('test',{sourceDirs:[src]});
  const targets = manager.snapshot().skills.map(s=>({...s,...manager.readSkillDocument(s.id)}));
  const review = {targets,phase:'ready'};
  const file = i=>path.join(src,targets[i].name,'SKILL.md');
  const read = i=>fs.readFileSync(file(i),'utf8');
  const edit = (i,original,replacement)=>({skillId:targets[i].id,kind:'edit',original,replacement,issue:'冗余',reason:'重复说明'});
  const apply = ids=>manager.tx(()=>applyEdits(manager,review,ids));
  const restore = ()=>manager.tx(()=>restoreEdits(manager,review));
  return {manager,review,targets,file,read,edit,apply,restore};
}

test('candidate and applied content agree, replacements use the original offsets, and restore keeps both backups',t=>{
  const {manager,review,targets,file,read,edit,apply,restore}=setup(t);
  const [a,b]=targets;
  review.findings=normalizeFindings(review,[
    edit(0,'首条\n','后续\n$&\n'),edit(0,'后续\n',''),edit(1,'结尾','忽略')
  ]);
  const selected=[review.findings[1].id,review.findings[0].id];
  const expected=a.body.replace('首条\r\n后续\r\n',()=>'后续\r\n$&\r\n');
  assert.deepEqual(buildCandidates(review,selected),[{id:a.id,body:expected},{id:b.id,body:b.body}]);
  assert.equal(read(0),a.body);
  assert.deepEqual(buildCandidates(review,[]).map(x=>x.body),[a.body,b.body]);
  const revision=manager.skill(b.id).revision;
  apply(selected);
  assert.equal(read(0),expected);
  assert.equal(fs.statSync(file(0)).mode&0o777,0o600);
  assert.equal(review.phase,'applied');
  assert.deepEqual(review.applied,selected);
  restore();
  assert.equal(review.phase,'restored');
  assert.equal(read(0),a.body);
  assert.equal(manager.skill(b.id).revision,revision);
  const dir=path.join(manager.root,'backups');
  const backups=fs.readdirSync(dir).map(id=>path.join(dir,id,'SKILL.md')).filter(p=>fs.existsSync(p)).map(p=>fs.readFileSync(p,'utf8'));
  assert.ok(backups.includes(a.body));
  assert.ok(backups.includes(expected));
});

test('review findings cannot change metadata, auxiliary files, ambiguous quotes or unselected skills',t=>{
  const {review,targets,edit,apply,read}=setup(t);
  const item=edit(0,'首条','改');
  for (const patch of [
    {skillId:'other'},{file:'references/note.md'},{file:'../SKILL.md',kind:'keep'},
    {kind:'other'},{replacement:undefined},{original:'不存在'},{original:'审阅'},{kind:'verify',original:'虚构'},
    {original:''},{replacement:'首条'},{replacement:'\u0000'},{issue:' '},{reason:null}
  ]) assert.throws(()=>normalizeFindings(review,[{...item,...patch}]));
  const duplicate={...targets[0],body:targets[0].body+'首条'};
  assert.throws(()=>normalizeFindings({targets:[duplicate]},[item]),/重复|多次|不唯一/);
  const reference={...item,id:'forged',original:'仅供参考',kind:'move',file:'references/note.md'};
  assert.equal(normalizeFindings(review,[{...item,original:'审阅',kind:'keep',replacement:undefined}])[0].original,'审阅');
  review.findings=normalizeFindings(review,[reference,item,edit(0,'首条\n后续','变更')]);
  const [notice,one,two]=review.findings.map(x=>x.id);
  assert.notEqual(notice,reference.id);
  for (const ids of [[],[notice],[one,one],[one,two],[one,'forged'],one]) assert.throws(()=>apply(ids));
  assert.equal(read(0),targets[0].body);
  assert.equal(review.phase,'ready');
  assert.deepEqual(normalizeFindings(review,[]),[]);
});

test('batch conflicts roll back changes to earlier files, including on restore',t=>{
  const {review,targets,file,read,edit,apply,restore}=setup(t);
  review.findings=normalizeFindings(review,[edit(0,'首条','新A'),edit(1,'结尾','新B')]);
  const selected=review.findings.map(x=>x.id);
  const [a,b]=targets;
  const external=b.body+'用户修改';
  fs.writeFileSync(file(1),external);
  assert.throws(()=>apply(selected),EditConflict);
  assert.equal(read(0),a.body);
  assert.equal(read(1),external);
  assert.equal(review.phase,'ready');
  fs.writeFileSync(file(1),b.body);
  apply(selected);
  assert.equal(read(1),b.body.replace('结尾','新B'));
  fs.writeFileSync(file(1),external);
  assert.throws(restore,EditConflict);
  assert.equal(read(0),a.body.replace('首条','新A'));
  assert.equal(read(1),external);
  assert.equal(review.phase,'applied');
});

test('legacy Markdown keeps its title and unrelated mixed line endings',t=>{
  const {manager,targets,review,file,edit,apply,read,restore}=setup(t);
  const source='# 原始标题\n说明段落\r\n\n第一句。\r\n第二句。\n尾句。\r\n';
  fs.writeFileSync(file(0),source);
  Object.assign(targets[0],manager.readSkillDocument(targets[0].id));
  assert.throws(()=>normalizeFindings(review,[edit(0,'原始标题','另一标题')]));
  review.findings=normalizeFindings(review,[edit(0,'第一句。\n第二句。\n','一句。\n')]);
  apply([review.findings[0].id]);
  assert.equal(read(0),'# 原始标题\n说明段落\r\n\n一句。\r\n尾句。\r\n');
  restore();
  assert.equal(read(0),source);
});

test('advisory findings quote actual files and cannot follow external references',t=>{
  const {review,targets,edit}=setup(t);
  const note={...edit(0,'仅供参考','保留'),kind:'keep',file:'references/note.md'};
  assert.equal(normalizeFindings(review,[note])[0].original,'仅供参考');
  assert.throws(()=>normalizeFindings(review,[{...note,original:'未记载的说法'}]),/原文/);
  fs.symlinkSync(targets[1].path,path.join(targets[0].path,'other'),'dir');
  assert.throws(()=>normalizeFindings(review,[{...note,file:'other/references/note.md'}]),/链接|目录外/);
});
