import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Manager,bodyVersion} from '../src/core.mjs';
import {editorDocument,saveDraft} from '../src/drafts.mjs';
import {checkSkills} from '../src/health-check.mjs';
import {healthRepair} from '../src/health-repair.mjs';
import {skillHistory} from '../src/history.mjs';

function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-health-repair-')));
  const m=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  function install(name,text,files=['docs/file.md'],description='资料核对'){
    const dir=path.join(m.repo('default').path,name),file=path.join(dir,'SKILL.md');
    const body=['---','name: '+name,'description: '+description,'---',text,''].join('\r\n');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(file,body);
    for(const target of files){
      const entry=path.join(dir,target);
      fs.mkdirSync(path.dirname(entry),{recursive:true});
      fs.writeFileSync(entry,'# intro\n'+name);
    }
    return {body,file,dir,read:()=>fs.readFileSync(file,'utf8'),get id(){return m.state.skills.find(s=>s.name===name).id}};
  }
  const preview=skillIds=>healthRepair(m,{op:'preview',skillIds});
  const apply=(skillIds,token)=>healthRepair(m,{op:'apply',skillIds,token});
  const undo=batchId=>healthRepair(m,{op:'undo',batchId});
  const history=skillId=>skillHistory(m,{op:'list',skillId}).items;
  return {m,install,preview,apply,undo,history};
}

const link='参见 [说明](old/file.md#intro)';

test('one confirmation repairs several skills, with per-skill history, original files and a batch undo',t=>{
  const {m,install,preview,apply,undo,history}=fixture(t);
  const a=install('first',link+'\r\n另见 [附录](old/notes.md)',['docs/file.md','docs/notes.md'],'用途: 测试');
  const b=install('second',link);
  const outside=install('outside',link);
  m.scan();
  const ids=[a.id,b.id],state=structuredClone(m.state);
  const writes=()=>m.db.prepare('SELECT total_changes() AS n').get().n;
  const before=writes(),plan=preview(ids);
  assert.equal(writes(),before);
  assert.deepEqual(m.state,state);
  assert.equal(a.read(),a.body);
  assert.equal(b.read(),b.body);
  assert.deepEqual(plan.changes.map(s=>s.id).sort(),[...ids].sort());
  assert.deepEqual(plan.changes.find(s=>s.id===a.id).edits.map(e=>e.kind).sort(),['header','reference','reference']);
  const result=apply(ids,plan.token);
  assert.equal(result.count,2);
  assert.equal(result.edits,4);
  assert.ok(result.batchId);
  assert.equal(a.read(),a.body.replace('用途: 测试','"用途: 测试"').replaceAll('old/','docs/'));
  assert.equal(b.read(),b.body.replace('old/','docs/'));
  assert.equal(outside.read(),outside.body);
  assert.deepEqual(checkSkills(m,{skillIds:ids}).issues,[]);
  const root=path.join(m.root,'backups');
  const copies=fs.readdirSync(root,{recursive:true}).filter(f=>path.basename(f)==='SKILL.md')
    .map(f=>fs.readFileSync(path.join(root,f),'utf8'));
  for(const skill of [a,b]){
    assert.ok(copies.includes(skill.body));
    const latest=history(skill.id)[0];
    const snapshot=skillHistory(m,{op:'preview',skillId:skill.id,id:latest.id});
    assert.equal(snapshot.record.body,skill.read());
    assert.equal(snapshot.previous.body,skill.body);
  }
  assert.equal(undo(result.batchId).count,2);
  assert.equal(a.read(),a.body);
  assert.equal(b.read(),b.body);
  assert.equal(outside.read(),outside.body);
});

test('unresolved, ambiguous and dynamic references, command examples and unsaved drafts are not rewritten',t=>{
  const {m,install,preview,apply}=fixture(t);
  const clean=install('eligible',link);
  const draft=install('draft',link);
  const skipped=[draft,install('ambiguous',link,['docs/file.md','references/file.md']),
    install('absent',link,[]),install('variable','[说明](${ROOT}/file.md)'),
    install('commands','```sh\r\npython old/convert.py\r\n```\r\n`python old/convert.py`',['scripts/convert.py']),
    install('placeholder','[示例](outputs/.../file.md)')];
  m.scan();
  const saved=saveDraft(m,{skillId:draft.id,id:randomUUID(),revision:0,version:bodyVersion(draft.body),
    original:draft.body,body:'尚未保存的草稿'});
  const ids=m.state.skills.map(s=>s.id),plan=preview(ids);
  assert.deepEqual(plan.changes.map(s=>s.id),[clean.id]);
  assert.ok(plan.skipped.length>0);
  assert.equal(apply(ids,plan.token).count,1);
  assert.equal(clean.read(),clean.body.replace('old/','docs/'));
  for(const skill of skipped)assert.equal(skill.read(),skill.body);
  assert.equal(editorDocument(m,draft.id,saved.id).draft.body,'尚未保存的草稿');
});

test('the confirmation covers its scope, originals and candidate file contents',t=>{
  const {m,install,preview,apply}=fixture(t);
  const a=install('first',link),b=install('second',link);
  m.scan();
  const ids=[a.id,b.id];
  assert.throws(()=>apply(ids,'invalid'));
  assert.throws(()=>apply(ids,preview([a.id]).token));
  const plan=preview(ids);
  fs.writeFileSync(path.join(b.dir,'docs/file.md'),'replacement');
  assert.throws(()=>apply(ids,plan.token));
  assert.equal(a.read(),a.body);
  assert.equal(b.read(),b.body);
  m.scan();
  const renewed=preview(ids);
  fs.appendFileSync(b.file,'外部编辑');
  assert.throws(()=>apply(ids,renewed.token));
  assert.equal(a.read(),a.body);
  assert.equal(b.read(),b.body+'外部编辑');
});

test('a later external edit blocks undo for the entire batch',t=>{
  const {m,install,preview,apply,undo}=fixture(t);
  const a=install('first',link),b=install('second',link);
  m.scan();
  const ids=[a.id,b.id],{batchId}=apply(ids,preview(ids).token);
  fs.appendFileSync(b.file,'外部编辑');
  assert.throws(()=>undo(batchId));
  assert.equal(a.read(),a.body.replace('old/','docs/'));
  assert.equal(b.read(),b.body.replace('old/','docs/')+'外部编辑');
});

test('failure on the second write rolls back files, revisions and history',t=>{
  const {m,install,preview,apply,history}=fixture(t);
  const a=install('first',link),b=install('second',link);
  m.scan();
  const ids=[a.id,b.id],plan=preview(ids),before=structuredClone(m.state),versions=ids.map(history);
  const edit=m.editSkill.bind(m);
  let calls=0;
  m.editSkill=(...args)=>{
    const result=edit(...args);
    if(++calls===2)throw Error('模拟第二次写入中断');
    return result;
  };
  assert.throws(()=>apply(ids,plan.token));
  assert.equal(calls,2);
  m.reloadCommittedState();
  assert.equal(a.read(),a.body);
  assert.equal(b.read(),b.body);
  assert.deepEqual(m.state.skills,before.skills);
  assert.deepEqual(ids.map(history),versions);
});
