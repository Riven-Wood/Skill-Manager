import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../src/server.mjs';

async function fixture(t,runner,count=3){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-structure-flow-')));
  const root=path.join(home,'data'),source=path.join(home,'skills');
  const open=()=>startServer({home,root,watch:false,runner});
  let server=await open();
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  const m=server.manager;
  m.updatePreferences({autoClassify:false,autoDiscover:false});
  for(let i=0;i<count;i++){
    const name='unit-'+i,dir=path.join(source,name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 独立测试\n---\n# '+name+'\n执行测试 '+i+'\n');
  }
  m.connectAgent('codex',{sourceDirs:[source]});
  const skillIds=m.state.skills.map(s=>s.id);
  async function review(op,params={}){
    const res=await fetch(server.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':server.token,'content-type':'application/json'},
      body:JSON.stringify({method:'review',args:[{op,...params}]})});
    const data=await res.json();
    if(!res.ok)throw Error(data.error);
    return data.result;
  }
  async function result(id){
    for(let n=0;n<150;n++){
      const r=await review('get',{id});
      if(r.phase!=='review'||r.automation?.status==='failed')return r;
      await delay(20);
    }
    throw Error('未收到分析结果');
  }
  return {review,result,skillIds,source,m,restart:async()=>{await server.close();server=await open()}};
}
const output=name=>({name,description:'核对测试材料',body:'# '+name+'\n逐项检查。'});

test('library comparison reaches the last item, resumes a failed group, and applies only chosen plans',async t=>{
  const calls=[];
  const f=await fixture(t,async({prompt,schema})=>{
    const {skills,kind}=JSON.parse(prompt.split('\n').at(-1));
    calls.push(kind||'catalog');
    if(schema.properties.groups){
      assert.equal(skills.length,81);
      return {data:{summary:'两项候选',groups:[
        {kind:'split',sourceIds:[skills[1].id],reason:'职责独立'},
        {kind:'merge',sourceIds:[skills[0].id,skills.at(-1).id],reason:'工作流程相同'}
      ]}};
    }
    assert.ok(skills.every(s=>s.body.includes('执行测试')));
    if(kind==='merge'&&calls.length===3)throw Error('测试中断');
    return {data:{reason:'已按原文核对',outputs:kind==='split'?[output('part-one'),output('part-two')]:[output('joined')]}};
  },81);
  const {skillIds,review,result,source}=f;
  const before=fs.readdirSync(source);
  const spec={mode:'structure',wholeLibrary:true,skillIds};
  await assert.rejects(review('create',{...spec,skillIds:skillIds.slice(1)}),/清单已变化/);
  await assert.rejects(review('create',{mode:'regular',skillIds}),/50/);
  const {id}=await review('create',spec);
  const failed=await result(id);
  assert.equal(failed.automation.error,'测试中断');
  assert.equal(failed.progress.done,2);
  assert.equal(failed.calls.actual,3);
  assert.equal(failed.calls.completed,2);
  assert.equal(failed.calls.remaining,1);
  await f.restart();
  await review('retry',{id});
  const ready=await result(id);
  assert.equal(ready.phase,'ready',ready.automation?.error);
  assert.deepEqual(calls,['catalog','split','merge','merge']);
  assert.deepEqual(fs.readdirSync(source),before);
  assert.equal(ready.targets.filter(t=>t.body).length,3);
  assert.equal(ready.plans.length,2);
  assert.equal(ready.wholeLibrary,true);
  assert.ok(!ready.groups&&!ready.rollback);
  assert.ok((await review('list',{repoId:'default'}))[0].wholeLibrary);
  await assert.rejects(review('apply',{id,selected:[]}));
  const selected=[ready.plans[1].id];
  assert.equal(ready.calls.planned,3);
  assert.equal(ready.calls.actual,4);
  assert.deepEqual(ready.calls.records.map(r=>r.type),['catalog','draft','draft','draft']);
  await assert.rejects(review('apply',{id,selected}),/引用/);
  const stale=await review('references',{id,selected});
  const other=path.join(source,'unit-2','prompt.txt');
  const text=stale.targets[0].path+'/SKILL.md';
  fs.writeFileSync(other,text);
  await assert.rejects(review('apply',{id,selected,referenceToken:stale.token}),/变化/);
  fs.unlinkSync(other);
  const {token}=await review('references',{id,selected});
  const applied=await review('apply',{id,selected,referenceToken:token});
  const check=await review('references',{id});
  assert.deepEqual(check.targets.map(t=>t.name),stale.targets.map(t=>t.name));
  assert.equal(applied.phase,'applied');
  assert.ok(fs.existsSync(path.join(source,'joined','SKILL.md')));
  assert.ok(!fs.existsSync(path.join(source,'part-one')));
  assert.equal(fs.readdirSync(source).length,80);
  await f.restart();
  assert.equal((await review('restore',{id})).phase,'restored');
  assert.deepEqual(fs.readdirSync(source),before);
});

test('structure actions exclude inactive skills, reject unrelated targets and stale sources',async t=>{
  const f=await fixture(t,async({prompt})=>{
    const {skills,kind}=JSON.parse(prompt.split('\n').at(-1));
    return {data:kind?{reason:'两种独立用途',outputs:[output('split-a'),output('split-b')]}:
      {summary:'一项候选',groups:[{kind:'split',reason:'拆分',sourceIds:[skills[0].id]}]}};
  });
  const {review,skillIds,m,source}=f;
  const blocked=m.skill(skillIds[2]);
  m.tx(()=>{blocked.codexStatus='disabled'});
  await assert.rejects(review('create',{mode:'structure',skillIds}),/启用/);
  const {id}=await review('create',{mode:'structure',skillIds:skillIds.slice(0,2),wholeLibrary:true});
  const r=await f.result(id);
  assert.equal(r.phase,'ready',r.automation?.error);
  await assert.rejects(review('apply',{id,selected:['unknown']}));
  const s=m.skill(skillIds[0]),doc=m.readSkillDocument(s.id);
  m.editSkill(s.id,doc.body+'新内容',doc.version);
  await assert.rejects(review('apply',{id,selected:[r.plans[0].id]}),/变化|不一致/);
  assert.equal(fs.readdirSync(source).length,3);
  assert.equal(m.state.trash.length,0);
  assert.equal((await review('get',{id})).phase,'ready');
});

test('an oversized group is reported separately and never counted as a full-text submission',async t=>{
  let calls=0;
  const f=await fixture(t,async({prompt})=>{
    calls++;
    const {skills,kind}=JSON.parse(prompt.split('\n').at(-1));
    if(kind)return {data:{reason:'无需调整',outputs:[]}};
    return {data:{summary:'按用途分析',groups:[
      {kind:'merge',reason:'核对',sourceIds:skills.slice(0,2).map(s=>s.id)},
      {kind:'split',reason:'核对',sourceIds:[skills[2].id]}
    ]}};
  });
  for(const id of f.skillIds.slice(0,2)){
    const {body,version}=f.m.readSkillDocument(id);
    f.m.editSkill(id,body+'X'.repeat(270000),version);
  }
  const {id}=await f.review('create',{mode:'structure',skillIds:f.skillIds});
  const r=await f.result(id);
  assert.equal(r.phase,'ready',r.automation?.error);
  assert.equal(r.calls.actual,2);
  assert.equal(r.calls.planned,2);
  assert.equal(calls,2);
  assert.equal(r.calls.skipped.length,1);
  assert.equal(r.calls.skipped[0].names.length,2);
});

test('intent is checked before dispatch and survives reload in both detail and review history',async t=>{
  const f=await fixture(t,async({schema,prompt})=>{
    const {skills,kind}=JSON.parse(prompt.split('\n').at(-1));
    if(kind)return {data:{reason:'分工与调用关系',suiteName:'材料核验'}};
    assert.deepEqual(schema.properties.groups.items.properties.kind.enum,['suite']);
    return {data:{summary:'一组候选',groups:[{kind:'suite',reason:'互补',sourceIds:skills.map(s=>s.id)}]}};
  });
  const {review,skillIds}=f;
  for(const structureIntent of ['auto','merge','suite','other',null,['split']]){
    await assert.rejects(review('create',{mode:'structure',structureIntent,skillIds:[skillIds[0]]}));
  }
  await assert.rejects(review('create',{mode:'regular',structureIntent:'merge',skillIds}));
  const {id}=await review('create',{mode:'structure',structureIntent:'suite',skillIds});
  const ready=await f.result(id);
  assert.equal(ready.phase,'ready',ready.automation?.error);
  assert.equal(ready.plans[0].suiteName,'材料核验');
  await f.restart();
  assert.equal((await review('get',{id})).structureIntent,'suite');
  assert.equal((await review('list',{repoId:'default'}))[0].structureIntent,'suite');
});
