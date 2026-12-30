import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {startServer} from '../src/server.mjs';
import {readCodexInventory} from '../src/codex-inventory.mjs';
import {savePackage} from '../src/workflow-package.mjs';

const repoId='default';
const exec=promisify(execFile);
async function fixture(t,{native=false}={}){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"sm-stage ' ")));
  const root=path.join(home,'data');
  assert.notEqual(home,os.homedir());
  const source=path.join(home,'.codex','skills');
  const skills=['take','check'].map(name=>{
    const dir=path.join(source,name);
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'SKILL.md');
    fs.writeFileSync(file,'---\nname: '+name+'\ndescription: 复核订单\n---\n读取明细。');
    return {path:file,enabled:true,name,scope:'user',description:'复核订单'};
  });
  let offline=false,reads=0;
  const inventory=async options=>{
    reads++;
    if(offline)throw Error('测试无法联网');
    return native?readCodexInventory(options):{skills,errors:[]};
  };
  const start=()=>startServer({home,root,dispatch:false,watch:false,inventory});
  let app=await start();
  t.after(async()=>{await app.close();fs.rmSync(home,{recursive:true,force:true})});
  const call=async(method,...args)=>{
    const response=await fetch(app.url+'/api/action',{method:'POST',headers:{'content-type':'application/json',
      'x-skillmanager-token':app.token},body:JSON.stringify({method,args})});
    const body=await response.json();
    if(!response.ok)throw Error(body.error);
    return body.result;
  };
  app.manager.updatePreferences({autoDiscover:false,autoClassify:false});
  await call('connectAgent','codex',{sourceDirs:[source]});
  const ids=skills.map(row=>app.manager.state.skills.find(s=>s.name===row.name).id);
  const flow=await call('workflow',{op:'save',repoId,name:'核对任务',goal:'比较数量',steps:ids.map(skillId=>({skillId}))});
  const run=(op,args={})=>call('workflowRun',{op,repoId,...args});
  const create=(which=flow)=>run('create',{workflowId:which.id,workflowRevision:which.revision,task:'仅本次任务可见的测试数据'});
  const step=(v,op,args={})=>run(op,{id:v.id,index:v.current,revision:v.revision,...args});
  const read=v=>run('read',{id:v.id});
  const restart=async()=>{await app.close();app=await start()};
  const execute=async text=>{
    const command=text.split('\n').find(line=>line.startsWith('SKILLMANAGER_ROOT='));
    assert.ok(command?.includes(' stage '));
    assert.ok(!command.includes(app.token));
    return (await exec('/bin/sh',['-c',command],{timeout:30000})).stdout.trim();
  };
  const state=async()=>await (await fetch(app.url+'/api/state',{headers:{'x-skillmanager-token':app.token}})).json();
  return {home,skills,flow,run,step,create,read,restart,execute,state,call,
    get manager(){return app.manager},get reads(){return reads},offline(){offline=true}};
}

test('the copied local command checks the task, activation, revision and current attempt without disclosing the task',async t=>{
  const f=await fixture(t);
  let run=await f.step(await f.create(),'begin');
  const guide=run.steps[0].guidePath;
  const receipt=await f.step(run,'copy');
  run=await f.read(run);
  assert.equal(receipt.revision,run.revision);
  assert.equal(await f.execute(receipt.text),guide);
  assert.equal((await f.step(run,'copy')).revision,run.revision);
  assert.ok(!receipt.text.includes('仅本次任务可见')&&!receipt.text.includes('SKILL.md'));
  assert.ok(!JSON.stringify(await f.state()).includes('仅本次任务可见'));
  assert.ok(!JSON.stringify(await f.state()).includes(run.id));
  f.skills[0].enabled=false;
  await assert.rejects(f.execute(receipt.text),/停用/);
  await assert.rejects(f.step(run,'write',{text:'复核',stamp:''}),/停用/);
  f.skills[0].enabled=true;
  f.skills[1].enabled=false;
  await f.restart();
  assert.equal(await f.execute(receipt.text),guide);
  const renewed=await f.step(run,'rerun');
  await assert.rejects(f.execute(receipt.text),/失效/);
  const response=await Promise.allSettled([
    f.step(renewed,'write',{stamp:'',text:'人工甲'}),f.step(renewed,'write',{stamp:'',text:'人工乙'})]);
  assert.equal(response.filter(r=>r.status==='fulfilled').length,1);
  assert.match(response.find(r=>r.status==='rejected').reason.message,/更新/);
  const saved=await f.read(renewed);
  const review=await f.step(saved,'review');
  assert.match(review.text,/人工[甲乙]/);
  const next=await f.step(saved,'confirm',{stamp:review.stamp});
  assert.equal(next.current,1);
  assert.match(next.issue,/停用/);
  assert.equal(next.steps[1].canBegin,false);
  f.skills[1].enabled=true;
  const second=await f.step(next,'begin');
  const copied=await f.step(second,'copy');
  fs.writeFileSync(second.steps[0].outputPath,'前序修订');
  await assert.rejects(f.execute(copied.text),/成果|阶段/);
  f.offline();
  const blocked=await f.read(second);
  assert.equal(blocked.changedIndex,0);
  const final=await f.step(blocked,'review',{index:0});
  assert.equal(final.text,'前序修订');
  assert.ok(!final.canConfirm);
  assert.match(final.issue,/Codex/);
});

test('a deep package can finish after its sources are removed, and its separate run survives archival',async t=>{
  const f=await fixture(t),m=f.manager;
  const sources=m.state.skills.map(s=>({...s,body:m.readSkill(s.id)}));
  const packaged=savePackage(m,repoId,{name:'独立复核',mode:'deep',goal:'整理',steps:[{
    sourceIds:sources.map(s=>s.id),title:'执行复核',purpose:'整理',condition:'',body:'核对合计。'
  }]},sources,{passed:true});
  m.trashSkills(sources.map(s=>s.id));
  const before=f.reads;
  f.offline();
  let current=await f.step(await f.create(packaged),'begin');
  const copied=await f.step(current,'copy');
  assert.equal(await f.execute(copied.text),current.steps[0].guidePath);
  const guide=fs.readFileSync(current.steps[0].guidePath,'utf8');
  assert.ok(guide.includes(path.join(packaged.path,'modules/01/SKILL.md')));
  assert.ok(!sources.some(s=>guide.includes(s.path)));
  current=await f.step(await f.read(current),'write',{stamp:'',text:'独立包的交付结果'});
  const report=await f.step(current,'review');
  current=await f.step(current,'confirm',{stamp:report.stamp});
  assert.ok(current.completed);
  await f.call('workflow',{op:'remove',repoId,id:packaged.id,revision:packaged.revision});
  await f.restart();
  assert.equal((await f.run('list')).runs[0].removed,true);
  assert.equal((await f.step(await f.read(current),'review',{index:0})).text,'独立包的交付结果');
  assert.equal(f.reads,before);
});

if(process.env.SM_ISOLATED_CODEX==='1')test('live isolated Codex disable takes effect after copy and before stage confirmation',async t=>{
  const f=await fixture(t,{native:true});
  const v=await f.step(await f.create(),'begin');
  const copied=await f.step(v,'copy');
  assert.equal(await f.execute(copied.text),v.steps[0].guidePath);
  const settings=path.join(f.home,'.codex/config.toml');
  const disable='[[skills.config]]\npath = '+JSON.stringify(fs.realpathSync(f.skills[0].path))+'\nenabled = false\n';
  fs.writeFileSync(settings,disable);
  await assert.rejects(f.execute(copied.text),/停用/);
  fs.writeFileSync(v.steps[0].outputPath,'人工结果');
  const blocked=await f.read(v);
  const preview=await f.step(blocked,'review');
  assert.equal(preview.canConfirm,false);
  assert.match(preview.issue,/停用/);
  await assert.rejects(f.step(blocked,'confirm',{stamp:preview.stamp}),/停用/);
  assert.equal(fs.readFileSync(settings,'utf8'),disable);
});
