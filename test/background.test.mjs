import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../src/server.mjs';

const wait=async read=>{
  const end=Date.now()+5000;
  for(;;) {
    const value=await read();
    if(value)return value;
    if(Date.now()>end)throw Error('任务等待超时');
    await delay(10);
  }
};
const sample=data=>({data,model:'local',session:randomUUID(),evidence:'独立测试',leak:false});
const packet=prompt=>JSON.parse(prompt.split('\n').at(-1));
const noEdits={summary:'已检查正文',findings:[]};
async function fixture(t,runner){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-bg-')));
  const root=path.join(home,'data');
  const open=()=>startServer({home,root,watch:false,runner});
  let server=await open();
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  const action=async(method,...args)=>{
    const response=await fetch(server.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':server.token,'content-type':'application/json'},body:JSON.stringify({method,args})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data.result;
  };
  await action('updatePreferences',{autoClassify:false});
  const source=path.join(home,'notes');
  const dir=path.join(source,'draft');
  fs.mkdirSync(path.join(dir,'references'),{recursive:true});
  fs.writeFileSync(path.join(dir,'references','rules.md'),'应当保留经办人');
  fs.writeFileSync(path.join(dir,'references','other.md'),'不相关文件');
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: draft\ndescription: 校对\n---\n审阅 [附录](references/rules.md)。\n保留姓名。\n保留姓名和期限。');
  await action('connectAgent','codex',{sourceDirs:[source]});
  const skillId=server.manager.state.skills[0].id;
  const review=(op,params)=>action('review',{op,...params});
  const create=async(mode='regular')=>(await review('create',{mode,skillIds:[skillId],task:'整理几条笔记',rubric:'硬性规则X'})).id;
  const get=id=>review('get',{id});
  const until=(id,condition)=>wait(async()=>{const v=await get(id);if(condition(v))return v});
  return {action,review,create,get,until,skillId,dir,manager:()=>server.manager,restart:async()=>{await server.close();server=await open()}};
}

test('independent audit and comparison preserve the choice gate, resume after failure and blind the judge',async t=>{
  const sessions=new Set();
  let executions=0,judge=0;
  const f=await fixture(t,async({schema,prompt,model})=>{
    const raw=packet(prompt);
    const finish=data=>{const result=sample(data);sessions.add(result.session);return result};
    if(schema.properties.findings){
      assert.ok(!prompt.includes('硬性规则X')&&!prompt.includes('不相关文件'));
      assert.equal(raw.skills[0].files[0].content,'应当保留经办人');
      return finish({summary:'一条重复要求',findings:[{skillId:f.skillId,kind:'edit',file:'SKILL.md',original:'保留姓名。',replacement:'',issue:'重复',reason:'后一条涵盖此项'}]});
    }
    if(schema.properties.output) {
      assert.ok(!prompt.includes('硬性规则X'));
      if(executions>0)assert.equal(model,'local');
      if(++executions===3)throw Error('连接失败');
      return finish({output:'结果 '+executions});
    }
    judge++;
    assert.ok(prompt.includes('硬性规则X')&&!prompt.includes('保留姓名'));
    assert.ok([...sessions].every(id=>!prompt.includes(id)));
    assert.equal(raw.length,9);
    return finish({scores:raw.map(({id})=>({id,score:80,pass:true,reason:'通过'}))});
  });
  const id=await f.create('deep');
  const draft=await f.until(id,r=>r.phase==='select');
  assert.equal(executions,0);
  const selected=[draft.findings[0].id];
  await f.review('start',{id,selected});
  const failed=await f.until(id,r=>r.automation?.status==='failed');
  assert.equal(failed.progress.done,2);
  assert.match(failed.automation.error,/连接失败/);
  await f.restart();
  assert.equal((await f.get(id)).automation.status,'failed');
  await f.review('retry',{id});
  const done=await f.until(id,r=>r.phase==='ready');
  assert.equal(executions,10);
  assert.equal(judge,1);
  assert.equal(sessions.size,11);
  assert.equal(done.result.groups.length,3);
  assert.equal(done.calls.planned,11);
  assert.equal(done.calls.actual,12);
  assert.equal(done.calls.completed,11);
  assert.equal(done.calls.remaining,0);
  const file=path.join(f.dir,'SKILL.md'),original=fs.readFileSync(file,'utf8');
  assert.ok(original.includes('保留姓名。'));
  await f.review('apply',{id,selected});
  assert.ok(!fs.readFileSync(file,'utf8').includes('保留姓名。'));
  await f.review('restore',{id});
  assert.equal(fs.readFileSync(file,'utf8'),original);
});

test('running reviews are resumed at startup and reject external reports, late writes and cross-repository delivery',async t=>{
  let calls=0;
  const f=await fixture(t,async({signal})=>{
    calls++;
    if(calls!==2)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return sample(noEdits);
  });
  let id=await f.create();
  await wait(()=>calls===1);
  await assert.rejects(f.review('report',{id,data:noEdits}),/后台/);
  await f.restart();
  const regular=await f.until(id,r=>r.phase==='ready');
  assert.equal(regular.calls.planned,1);
  assert.deepEqual(regular.calls.records.map(c=>c.status),['interrupted','done']);
  id=await f.create();
  await wait(()=>calls===3);
  await f.review('cancel',{id});
  assert.equal((await f.get(id)).phase,'cancelled');
  id=await f.create();
  await wait(()=>calls===4);
  const repo=await f.action('createRepo','其他仓库');
  await f.action('bindAgent','codex',repo.id);
  const paused=await f.until(id,r=>r.automation?.status==='paused');
  assert.match(paused.automation.error,/Codex.*关联/);
  await assert.rejects(f.review('retry',{id}),/Codex/);
  assert.equal(calls,4);
});

test('classification of pending jobs survives shutdown, and user moves prevail over a late result',async t=>{
  let tries=0,resume;
  const f=await fixture(t,async({signal,prompt})=>{
    const {skills}=packet(prompt);
    assert.equal(skills.length,1);
    tries++;
    await new Promise(resolve=>{resume=resolve;signal.addEventListener('abort',resolve,{once:true})});
    return sample({assignments:[{skillId:skills[0].id,categoryId:'',categoryPath:['不应创建']}]});
  });
  await f.action('updatePreferences',{autoClassify:true});
  await wait(()=>tries===1);
  await f.restart();
  await wait(()=>tries===2);
  const c=await f.action('createCategory',{repoId:'default',name:'手动'});
  await f.action('moveSkill',f.skillId,c.id);
  resume();
  await wait(()=>f.manager().state.batches.at(-1).status!=='running');
  assert.equal(f.manager().skill(f.skillId).categoryId,c.id);
  assert.equal(f.manager().state.categories.length,1);
  assert.equal(f.manager().state.jobs[0].status,'cancelled');
});

test('templates belong to one repository, support independent copies and never replace submitted conditions',async t=>{
  let calls=0;
  const f=await fixture(t,async({prompt,schema})=>{
    calls++;
    if(schema.properties.findings)return sample(noEdits);
    if(schema.properties.output)return sample({output:packet(prompt).材料});
    return sample({scores:packet(prompt).map(({id,output})=>({id,score:83,pass:true,reason:output}))});
  });
  const {review,skillId}=f;
  const repoId='default',other=(await f.action('createRepo','另一个仓库')).id;
  const save=template=>review('saveTemplate',{repoId,template});
  const input={name:'校对',task:'核对文本',material:'  原文\n第二行',rubric:'引文准确',standard:'无遗漏'};
  await assert.rejects(save({...input,name:' '}));
  const original=await save(input);
  const copy=await save({...input,material:'副本'});
  assert.notEqual(copy.id,original.id);
  assert.deepEqual(await review('templates',{repoId:other}),[]);
  await assert.rejects(review('deleteTemplate',{repoId:other,...original}));
  await assert.rejects(review('saveTemplate',{repoId:other,template:copy}));
  await f.restart();
  assert.deepEqual(await review('templates',{repoId}),[copy,original]);
  assert.equal(calls,0);
  const created=await review('create',{mode:'deep',skillIds:[skillId],repoId,cases:[{...original,result:{fake:true}}]});
  const {id}=created;
  assert.deepEqual(created.calls.initial,[8,11]);
  const updated=await save({...original,rubric:'另一评分规则'});
  await assert.rejects(save(original));
  await review('deleteTemplate',{repoId,...updated});
  const ready=await f.until(id,r=>r.phase==='ready');
  assert.equal(calls,8);
  assert.equal(ready.calls.planned,8);
  assert.equal(ready.calls.actual,8);
  assert.equal(ready.calls.remaining,0);
  for(const [key,value] of Object.entries(input))assert.equal(ready.cases[0][key],value);
  assert.equal(ready.result.groups[0].samples[0].reason,input.material);
  assert.deepEqual(await review('templates',{repoId}),[copy]);
  const detail=f.manager().readSkillDocument(skillId);
  await f.action('editSkill',skillId,detail.body+'\n第二版',detail.version);
  const second=await review('create',{mode:'deep',skillIds:[skillId],repoId,cases:[copy]});
  assert.notEqual(second.targets[0].version,ready.targets[0].version);
  const next=await f.until(second.id,r=>r.phase==='ready');
  assert.equal(next.cases[0].material,'副本');
  assert.deepEqual(await f.get(id),ready);
});

test('one audit serves a suite, preserves independent successful tasks on failure and resumes only missing calls',async t=>{
  const log=[];
  let failed=false;
  const f=await fixture(t,async({schema,prompt})=>{
    const input=packet(prompt);
    if(schema.properties.findings){
      log.push('audit');
      assert.doesNotMatch(prompt,/材料甲|材料乙/);
      return sample(noEdits);
    }
    if(schema.properties.output){
      const name=input.任务;
      assert.equal(input.材料,'材料'+name);
      log.push(name);
      if(name==='甲'&&log.length===4&&!failed){failed=true;throw Error('模拟运行失败')}
      return sample({output:'材料'+name});
    }
    const name=input[0].output.at(-1);
    log.push('judge'+name);
    assert.ok(input.every(s=>s.output==='材料'+name));
    assert.ok(prompt.includes('规则'+name)&&prompt.includes('标准'+name));
    assert.ok(!prompt.includes(name==='甲'?'乙':'甲'));
    return sample({scores:input.map(({id})=>({id,score:70,pass:true,reason:'核对完成'}))});
  });
  const cases=['甲','乙'].map(name=>({name,task:name,material:'材料'+name,rubric:'规则'+name,standard:'标准'+name}));
  const {id,calls}=await f.review('create',{mode:'deep',skillIds:[f.skillId],cases});
  assert.deepEqual(calls.initial,[15,21]);
  const partial=await f.until(id,r=>r.automation?.status==='failed');
  assert.deepEqual(partial.totals.incomplete,[0]);
  assert.equal(partial.calls.actual,11);
  assert.equal(partial.calls.completed,10);
  assert.equal(partial.calls.remaining,5);
  assert.equal(partial.cases[0].progress.done,2);
  assert.equal(partial.cases[1].result.groups.length,2);
  await f.restart();
  await f.review('retry',{id});
  const ready=await f.until(id,r=>r.phase==='ready');
  assert.deepEqual(ready.cases[1],partial.cases[1]);
  assert.deepEqual(log.slice(11),['甲','甲','甲','甲','judge甲']);
  assert.equal(ready.calls.planned,15);
  assert.equal(ready.calls.completed,15);
  assert.equal(ready.calls.actual,log.length);
  assert.equal(ready.calls.records.filter(c=>c.status==='failed').length,1);
  assert.equal(ready.calls.remaining,0);
  assert.deepEqual(ready.totals.original,{improved:0,regressed:0,undecided:2});
});

test('cancellation retains all submitted calls and prevents queued or late calls',async t=>{
  let count=0;
  const f=await fixture(t,async({signal})=>{
    if(++count===1)return sample(noEdits);
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return sample({output:'迟到结果'});
  });
  const id=await f.create('deep');
  await wait(()=>count===2);
  const queued=await f.create();
  assert.equal((await f.review('cancel',{id:queued})).calls.actual,0);
  const cancelled=await f.review('cancel',{id});
  assert.equal(cancelled.calls.actual,2);
  assert.deepEqual(cancelled.calls.records.map(c=>c.status),['done','cancelled']);
  await f.restart();
  assert.deepEqual(await f.get(id),cancelled);
  assert.equal(count,2);
});
