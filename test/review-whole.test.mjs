import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {createBackground} from '../src/background.mjs';
import {openReviews} from '../src/review.mjs';

function fixture(t,count,padding=''){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-whole-')));
  const m=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const source=path.join(home,'skills');
  for(let i=0;i<count;i++){
    const name='unit-'+i,dir=path.join(source,name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 测试\n---\n原文\n'+padding);
  }
  m.connectAgent('codex',{sourceDirs:[source]});
  const open=()=>openReviews(m,()=>m.state.agents.find(a=>a.id==='codex'));
  const spec={repoId:'default',mode:'regular',wholeLibrary:true,skillIds:m.state.skills.map(s=>s.id),
    revisions:Object.fromEntries(m.state.skills.map(s=>[s.id,s.revision]))};
  return {m,open,spec};
}

const ids=task=>JSON.parse(task.prompt.split('\n').at(-1)).skills.map(s=>s.id);
const result=(summary,skillId)=>({data:{summary,findings:[{
  kind:'edit',skillId,original:'原文',replacement:'改写',issue:'表述',reason:'明确'
}]}});

test('整库优化按批续办、拒绝跨批建议，汇总后可选用和恢复不同批次的修改',t=>{
  const {m,open,spec}=fixture(t,51);
  let api=open();
  const act=(op,params={})=>api.handle({op,...params});
  assert.deepEqual(act('estimate',spec),{batches:2});
  assert.throws(()=>act('create',{...spec,expectedBatches:1}),/批次/);
  assert.throws(()=>act('create',{...spec,wholeLibrary:false}),/50/);
  assert.throws(()=>act('create',{...spec,mode:'deep'}),/审查方式/);
  assert.throws(()=>act('estimate',{...spec,skillIds:spec.skillIds.slice(1)}),/清单/);
  assert.throws(()=>act('estimate',{...spec,revisions:{}}),/变化/);
  assert.equal(act('list',{repoId:'default'}).length,0);
  const {id,calls}=act('create',{...spec,expectedBatches:2});
  const get=()=>act('get',{id});
  assert.equal(calls.planned,2);
  assert.equal(calls.remaining,2);
  const first=api.take(),a=spec.skillIds[0],b=spec.skillIds.at(-1);
  assert.deepEqual(ids(first),spec.skillIds.slice(0,50));
  api.finish(first,result('前批',a));
  const partial=get();
  assert.deepEqual(partial.progress,{done:1,total:2});
  assert.equal(partial.calls.remaining,1);
  assert.equal(partial.phase,'review');
  assert.throws(()=>act('apply',{id,selected:[partial.findings[0].id]}),/阶段/);
  assert.deepEqual(ids(api.take()),[b]);
  api=open();
  api.recover();
  const second=api.take();
  assert.deepEqual(ids(second),[b]);
  api.finish(second,result('跨批错误',a));
  const failed=get();
  assert.equal(failed.automation.status,'failed');
  assert.deepEqual(failed.findings,partial.findings);
  assert.equal(failed.summary,partial.summary);
  assert.equal(failed.progress.done,1);
  act('retry',{id});
  const retry=api.take();
  assert.deepEqual(ids(retry),[b]);
  api.finish(retry,result('后批',b));
  const ready=get();
  assert.equal(ready.phase,'ready');
  assert.deepEqual(ready.findings.map(f=>f.skillId),[a,b]);
  assert.match(ready.summary,/前批.*后批/s);
  assert.equal(ready.calls.remaining,0);
  assert.equal(ready.calls.completed,2);
  assert.deepEqual(ready.calls.records.map(r=>[r.caseIndex,r.status]),[[0,'done'],[1,'interrupted'],[1,'failed'],[1,'done']]);
  assert.equal(act('list',{repoId:'default'}).length,1);
  act('apply',{id,selected:ready.findings.map(f=>f.id)});
  for(const skillId of [a,b])assert.match(m.readSkill(skillId),/改写/);
  act('restore',{id});
  for(const skillId of [a,b])assert.match(m.readSkill(skillId),/原文/);
});

test('整库优化按 UTF-8 大小分批，单个大文件独立审查，超出自选上限仍可建单',t=>{
  const {open,spec}=fixture(t,15,'测'.repeat(100000));
  const api=open();
  assert.deepEqual(api.handle({op:'estimate',...spec}),{batches:15});
  assert.throws(()=>api.handle({op:'create',...spec,wholeLibrary:false}),/4 MB/);
  const {id,progress}=api.handle({op:'create',...spec});
  assert.deepEqual(progress,{done:0,total:15});
  assert.equal(ids(api.take()).length,1);
  const cancelled=api.handle({op:'cancel',id});
  assert.equal(cancelled.calls.remaining,0);
  assert.equal(api.take(),null);
});

function queue(manager,runner){
  manager.updatePreferences({autoClassify:false});
  let tail=Promise.resolve();
  const write=operation=>{
    const pending=tail.then(()=>operation());
    tail=pending.catch(()=>{});
    return pending;
  };
  const background=createBackground({manager,runner,dispatch:true,write});
  const review=(op,args)=>write(()=>background.review({op,...args})).then(result=>{
    if(op!=='get')background.wake();
    return result;
  });
  return {background,review};
}

test('取消正在预检的整库审查不占用调用次数，后续任务照常执行',async t=>{
  const {m,spec}=fixture(t,3);
  const started=[];
  const {background,review}=queue(m,task=>{
    started.push(ids(task));
    return {data:{summary:'已核对',findings:[]}};
  });
  try{
    const first=await background.review({op:'create',...spec});
    const second=await background.review({op:'create',mode:'regular',skillIds:[spec.skillIds[1]]});
    background.start();
    const cancelled=await review('cancel',{id:first.id});
    assert.equal(cancelled.calls.actual,0);
    await t.waitFor(async()=>assert.equal((await review('get',{id:second.id})).phase,'ready'),{timeout:5000});
    assert.deepEqual(started,[[spec.skillIds[1]]]);
    assert.equal((await review('get',{id:first.id})).phase,'cancelled');
  }finally{await background.stop()}
});

test('重试后又取消较早的任务，不会让正在预检的另一项审查失败',{timeout:10000},async t=>{
  const {m,open,spec}=fixture(t,3);
  const old=open();
  const first=old.handle({op:'create',mode:'regular',skillIds:[spec.skillIds[0]]});
  old.finish(old.take(),null,Error('临时失败'));
  const started=[];
  const {background,review}=queue(m,task=>{
    started.push(ids(task));
    return {data:{summary:'已完成',findings:[]}};
  });
  const second=await background.review({op:'create',...spec});
  try{
    const cancelled=Promise.withResolvers();
    process.once('worker',()=>cancelled.resolve(
      review('retry',{id:first.id}).then(()=>review('cancel',{id:first.id}))));
    background.start();
    assert.equal((await cancelled.promise).phase,'cancelled');
    await t.waitFor(async()=>assert.equal((await review('get',{id:second.id})).phase,'ready'),{timeout:4000});
    assert.deepEqual(started,[spec.skillIds]);
  }finally{await background.stop()}
});

test('结果回写前复核文件时取消，保留已提交的调用并丢弃迟到报告',{timeout:10000},async t=>{
  const {m,spec}=fixture(t,3);
  const cancelled=Promise.withResolvers();
  const {background,review}=queue(m,()=>{
    process.once('worker',()=>cancelled.resolve(review('cancel',{id})));
    return {data:{summary:'迟到报告',findings:[]}};
  });
  const {id}=await background.review({op:'create',...spec});
  try{
    background.start();
    const stopped=await cancelled.promise;
    assert.equal(stopped.phase,'cancelled');
    assert.deepEqual(stopped.calls.records.map(r=>r.status),['cancelled']);
    await t.waitFor(()=>assert.equal(background.state().active,null),{timeout:5000});
    assert.equal((await review('get',{id})).summary,undefined);
  }finally{await background.stop()}
});
