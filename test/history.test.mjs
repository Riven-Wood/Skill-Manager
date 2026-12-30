import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Manager} from '../src/core.mjs';
import {openReviews} from '../src/review.mjs';
import {applyStructure,restoreStructure} from '../src/structure-storage.mjs';
import {skillHistory} from '../src/history.mjs';

const body=text=>'---\nname: alpha\ndescription: Read documents\n---\n'+text+'\n';

function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-history-')));
  const root=path.join(home,'data'),source=path.join(home,'agent');
  const dir=path.join(source,'alpha'),main=path.join(dir,'SKILL.md'),asset=path.join(dir,'file.txt');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(main,body('original'));
  fs.writeFileSync(asset,'first');
  let m=new Manager({root,home});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  m.connectAgent('first',{sourceDirs:[source]});
  const skillId=m.state.skills[0].id;
  const list=(id=skillId,before)=>skillHistory(m,{op:'list',skillId:id,before});
  const preview=(id,skill=skillId)=>skillHistory(m,{op:'preview',skillId:skill,id});
  const restore=({record,token})=>skillHistory(m,{op:'restore',skillId,id:record.id,token});
  return {home,source,dir,main,asset,skillId,list,preview,restore,get m(){return m},restart(){m.close();m=new Manager({home,root})}};
}

test('versions track identity, review, external files and restore only the selected body across restart',t=>{
  const f=fixture(t),{m,skillId,main,asset}=f;
  m.connectAgent('shared',{sourceDirs:[f.source]});
  const initial=f.list().items[0];
  m.editSkill(skillId,body('second'));
  m.editSkill(skillId,body('third'));
  const category=m.createCategory({repoId:'default',name:'Docs'});
  m.moveSkill(skillId,category.id);
  m.updateCategory(category.id,{name:'Work'});
  m.updatePersonal(skillId,{note:'my note',displayName:'Alias',favorite:true});
  const {handle}=openReviews(m);
  const {id}=handle({op:'create',mode:'regular',skillIds:[skillId]});
  handle({op:'report',id,data:{summary:'明确要求',findings:[
    {skillId,kind:'edit',original:'third',replacement:'reviewed',issue:'含混',reason:'便于核对'}
  ]}});
  handle({op:'apply',id,selected:[handle({op:'get',id}).findings[0].id]});
  assert.equal(f.list().items[0].reviewId,id);
  assert.equal(m.readSkill(skillId),body('reviewed'));
  handle({op:'restore',id});
  fs.writeFileSync(main,body('external'));
  fs.writeFileSync(asset,'update');
  fs.writeFileSync(path.join(f.dir,'new.txt'),'new file');
  m.scan();
  m.scan();
  const items=f.list().items;
  assert.deepEqual(items.map(row=>row.source),['external','reviewRestore','review','manual','manual','initial']);
  assert.ok(!JSON.stringify(items).includes('original'));
  const detected=f.preview(items[0].id);
  assert.deepEqual(detected.changes,[{name:'file.txt',change:'修改'},{name:'new.txt',change:'新增'}]);
  assert.equal(detected.previous.body,body('third'));
  const preview=f.preview(initial.id);
  assert.deepEqual(preview.agents.map(a=>a.id),['first','shared']);
  assert.equal(preview.current,body('external'));
  assert.equal(preview.record.body,body('original'));
  f.restart();
  f.restore(preview);
  f.restart();
  assert.equal(fs.readFileSync(main,'utf8'),body('original'));
  assert.equal(fs.readFileSync(asset,'utf8'),'update');
  assert.equal(fs.readFileSync(path.join(f.dir,'new.txt'),'utf8'),'new file');
  const current=f.m.skill(skillId);
  assert.equal(current.categoryId,category.id);
  assert.equal(current.displayName,'Alias');
  assert.equal(current.note,'my note');
  assert.equal(current.favorite,true);
  const [restored,saved]=f.list().items;
  assert.equal(restored.source,'restore');
  assert.equal(restored.restoredFrom,initial.id);
  assert.equal(saved.source,'beforeRestore');
  assert.equal(f.preview(saved.id).record.body,body('external'));
});

test('stale body, attachment, reference or Agent scope prevents a restore without recording success',t=>{
  const f=fixture(t),{m,skillId}=f;
  const first=f.list().items[0].id;
  m.editSkill(skillId,body('edited'));
  for(const change of [
    ()=>fs.writeFileSync(f.main,body('unscanned')),
    ()=>fs.writeFileSync(f.asset,'changed'),
    ()=>{fs.renameSync(f.asset,path.join(f.home,'old-asset'));fs.writeFileSync(f.asset,'changed')},
    ()=>m.connectAgent('second',{sourceDirs:[f.source]}),
    ()=>fs.unlinkSync(f.dir)
  ]){
    const preview=f.preview(first);
    assert.ok(preview.token);
    change();
    const current=f.list();
    assert.throws(()=>f.restore(preview),/重新比较/);
    assert.deepEqual(f.list(),current);
    assert.equal(m.readSkill(skillId),body('unscanned'));
  }
  assert.equal(f.preview(first).token,undefined);
});

test('a failed SQLite commit rolls back the file, version and recovery record together',t=>{
  const f=fixture(t),{m,skillId}=f;
  const first=f.list().items[0].id;
  m.editSkill(skillId,body('edited'));
  const preview=f.preview(first);
  const before=f.list();
  m.db.exec("CREATE TRIGGER reject_history BEFORE INSERT ON skill_history BEGIN SELECT RAISE(ABORT,'history failed'); END");
  assert.throws(()=>f.restore(preview),/history failed/);
  f.restart();
  assert.equal(f.m.readSkill(skillId),body('edited'));
  assert.deepEqual(f.list(),before);
});

test('prior digest without a snapshot, format errors and missing text cannot be offered as restorable',t=>{
  const f=fixture(t),{m}=f;
  m.db.exec('DELETE FROM skill_history; DELETE FROM history_text');
  fs.writeFileSync(f.main,body('observed'));
  m.scan();
  const [latest,prior]=f.list().items;
  assert.equal(prior.source,'prior');
  assert.equal(prior.hasBody,false);
  const missing=f.preview(prior.id);
  assert.equal(missing.record.body,null);
  assert.equal(missing.token,undefined);
  assert.throws(()=>f.restore(missing),/重新比较/);
  fs.writeFileSync(f.main,'---\nbad');
  m.scan();
  m.scan();
  assert.equal(f.list().items.length,3);
  assert.equal(f.list().items[0].hasBody,false);
  fs.writeFileSync(f.main,body('repaired'));
  m.scan();
  m.db.prepare('DELETE FROM history_text WHERE body=?').run(body('observed'));
  const lost=f.preview(latest.id);
  assert.equal(lost.token,undefined);
  assert.match(lost.reason,/快照/);
});

test('a split gives each output its own timeline linking to the original and the review group',t=>{
  const f=fixture(t),{m,skillId}=f;
  const {id,path,hash}=m.skill(skillId);
  const review={id:'group',repoId:'default',targets:[{id,path,hash,version:m.readSkillDocument(id).version}],
    plans:[{id:'split',kind:'split',sourceIds:[id],outputs:['first','second'].map(name=>({name,description:'Task',body:'Steps'}))}]};
  m.tx(()=>applyStructure(m,review,['split']));
  const ids=m.state.skills.map(s=>s.id);
  assert.equal(new Set([skillId,...ids]).size,3);
  for(const output of ids){
    const [record]=f.list(output).items;
    assert.equal(record.source,'structureOutput');
    assert.deepEqual(f.preview(record.id,output).compared,[]);
    assert.equal(record.reviewId,'group');
    assert.equal(record.planId,'split');
    assert.deepEqual(record.relation.originals.map(s=>s.id),[skillId]);
    assert.deepEqual(record.relation.outputs.map(s=>s.id),ids);
  }
  m.tx(()=>restoreStructure(m,review));
  assert.deepEqual(f.list().items.map(row=>row.source),['structureRestore','structureOriginal','initial']);
});

test('pagination is stable while new versions arrive, including unsaved external changes before an edit',t=>{
  const f=fixture(t);
  fs.writeFileSync(f.main,body('not yet scanned'));
  for(let i=0;i<40;i++)f.m.editSkill(f.skillId,body(String(i)));
  const page=f.list();
  assert.equal(page.more,true);
  f.m.editSkill(f.skillId,body('next'));
  const tail=f.list(f.skillId,page.items.at(-1).id);
  assert.equal(tail.more,false);
  assert.deepEqual(tail.items.map(item=>item.source),['external','initial']);
  assert.equal(f.preview(tail.items[0].id).record.body,body('not yet scanned'));
});

test('invalid UTF-8 and unreadable body changes stay local to one skill and cannot yield invented snapshots',t=>{
  const f=fixture(t),{m,main}=f;
  const other=path.join(m.repo('default').path,'other');
  fs.mkdirSync(other);
  const file=path.join(other,'SKILL.md');
  fs.writeFileSync(file,body('other'));
  m.scan();
  const second=m.state.skills.find(s=>s.path===other);
  for(const [i,change] of [
    ()=>fs.writeFileSync(main,Buffer.concat([Buffer.from(body('invalid')),Buffer.of(255)])),
    ()=>fs.unlinkSync(main),
    ()=>fs.symlinkSync('/never-follow-this-location',main)
  ].entries()){
    change();
    fs.writeFileSync(file,body('other'+i));
    m.scan();
    const item=f.list().items[0];
    assert.equal(item.hasBody,false);
    assert.ok(item.issue);
    assert.equal(f.preview(item.id).token,undefined);
    assert.equal(m.readSkill(second.id),body('other'+i));
    assert.equal(f.list(second.id).items.length,i+2);
  }
  fs.unlinkSync(main);
  fs.writeFileSync(main,body('fixed'));
  m.scan();
  assert.equal(f.list().items[0].hasBody,true);
  assert.equal(m.repo('default').scanError,undefined);
});

test('a merge keeps the identities of both source skills and the new skill separate',t=>{
  const f=fixture(t),{m}=f;
  const other=path.join(m.repo('default').path,'beta');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other,'SKILL.md'),body('beta').replace('name: alpha','name: beta'));
  m.scan();
  const targets=m.state.skills.map(({id,path,hash})=>({id,path,hash,version:m.readSkillDocument(id).version}));
  const sourceIds=targets.map(s=>s.id);
  const review={id:'merge-group',repoId:'default',targets,
    plans:[{id:'merge-1',kind:'merge',sourceIds,outputs:[{name:'combined',description:'Task',body:'Steps'}]}]};
  m.tx(()=>applyStructure(m,review,['merge-1']));
  const output=m.state.skills[0].id;
  assert.ok(!sourceIds.includes(output));
  const record=f.list(output).items[0];
  assert.deepEqual(record.relation.originals.map(s=>s.id),sourceIds);
  assert.equal(record.relation.outputs[0].id,output);
  assert.equal(record.reviewId,review.id);
  m.tx(()=>restoreStructure(m,review));
  for(const id of sourceIds){
    const [restored,retired]=f.list(id).items;
    assert.equal(restored.source,'structureRestore');
    assert.equal(retired.relation.outputs[0].id,output);
  }
});

test('恢复写入后进程中断，重启保留原正文和历史，重复恢复日志也安全',async t=>{
  const {spawnSync}=await import('node:child_process');
  const f=fixture(t),{m,skillId}=f;
  const first=f.list().items[0].id;
  m.editSkill(skillId,body('edited'));
  const before=f.list();
  const request={op:'restore',skillId,id:first,token:f.preview(first).token};
  const script=`
    import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url))};
    import {skillHistory} from ${JSON.stringify(new URL('../src/history.mjs',import.meta.url))};
    const m=new Manager(${JSON.stringify({root:m.root,home:m.home})});
    m.save=()=>process.exit(88);
    skillHistory(m,${JSON.stringify(request)});
  `;
  m.close();
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',env:{HOME:f.home}});
  assert.equal(result.status,88,result.stderr);
  assert.equal(fs.readFileSync(f.main,'utf8'),body('original'));
  const pending=fs.readFileSync(m.journal);
  f.restart();
  assert.equal(f.m.readSkill(skillId),body('edited'));
  assert.deepEqual(f.list(),before);
  fs.writeFileSync(m.journal,pending);
  f.restart();
  assert.equal(f.m.readSkill(skillId),body('edited'));
  assert.deepEqual(f.list(),before);
});

test('写回前有人修改新正文，回滚保留外部修改和原有历史',t=>{
  const f=fixture(t),{m,skillId}=f;
  const first=f.list().items[0].id;
  m.editSkill(skillId,body('edited'));
  const preview=f.preview(first),before=f.list();
  t.mock.method(m,'save',()=>{
    fs.writeFileSync(f.main,body('independent'));
    throw Error('commit refused');
  });
  assert.throws(()=>f.restore(preview),/recovered\.md/);
  f.restart();
  assert.equal(f.m.readSkill(skillId),body('edited'));
  const event=f.m.state.events.find(e=>e.message.includes('recovered.md'));
  assert.equal(fs.readFileSync(event.message.split('：').at(-1),'utf8'),body('independent'));
  assert.deepEqual(f.list(),before);
});

test('收藏和使用不改写已分离的任务、整理、备份及历史记录',t=>{
  const f=fixture(t),{m,skillId}=f;
  const category=m.createCategory({repoId:'default',name:'Folder'});
  m.organize({method:'moveSkills',args:[[skillId],category.id]});
  const stored=JSON.parse(m.db.prepare('SELECT json FROM state').get().json);
  for(const key of ['jobs','batches','organizations','enrollments'])assert.ok(!(key in stored));
  const before=structuredClone(m.state);
  const history=f.list();
  for(const table of ['state','collections','skill_history','history_text']){
    m.db.exec("CREATE TEMP TRIGGER no_write_"+table+" BEFORE UPDATE ON "+table+" BEGIN SELECT RAISE(ABORT,'unrelated write'); END");
  }
  const count=m.db.prepare('SELECT total_changes() n').get().n;
  m.recordUsage([skillId]);
  m.updatePersonal(skillId,{favorite:true});
  assert.equal(m.db.prepare('SELECT total_changes() n').get().n-count,2);
  f.restart();
  assert.deepEqual(f.list(),history);
  for(const key of ['jobs','batches','organizations','enrollments'])assert.deepEqual(f.m.state[key],before[key]);
  assert.equal(f.m.skill(skillId).favorite,true);
  assert.equal(f.m.skill(skillId).useCount,1);
});
