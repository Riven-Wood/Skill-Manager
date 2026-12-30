import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Manager} from '../src/core.mjs';
import {openReviews} from '../src/review.mjs';
import {syncCatalog,catalogWarning} from '../src/skill-catalog.mjs';
import {startServer} from '../src/server.mjs';

const task='测试'.repeat(8000);
const sample=data=>({data,session:randomUUID(),model:'mock',evidence:'隔离测试',leak:false});
const report={summary:'已核对',findings:[]};

function files(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-review-guards-')));
  const root=path.join(home,'data'),source=path.join(home,'.codex','skills');
  const skills=['alpha','beta','gamma'].map(name=>{
    const dir=path.join(source,name);
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'SKILL.md');
    fs.writeFileSync(file,'---\nname: '+name+'\ndescription: 测试\n---\n'+name+' 正文。');
    return {name,scope:'user',enabled:true,path:file};
  });
  return {home,root,source,skills,cleanup:()=>fs.rmSync(home,{recursive:true,force:true})};
}

function isolated(t){
  const f=files(t);
  const m=new Manager(f);
  t.after(()=>{m.close();f.cleanup()});
  m.connectAgent('codex',{sourceDirs:[f.source]});
  syncCatalog(m,'default',f);
  const skillIds=m.state.skills.map(s=>s.id);
  const api=openReviews(m,()=>({id:'codex',name:'Codex'}));
  const create=(mode='regular',params={})=>api.handle({op:'create',mode,skillIds,task,rubric:'核对',...params});
  return {...f,api,m,create,skillIds};
}

test('old and current reviews page compact previews, skip unchanged items and retain full detail',t=>{
  const {api,m,create}=isolated(t);
  const records=Array.from({length:31},()=>create('deep'));
  const {id}=records.at(-1);
  const get=id=>api.handle({op:'get',id});
  const old=get(id);
  assert.equal(JSON.parse(m.db.prepare('SELECT summary FROM reviews WHERE id=?').get(id).summary).task.length,120);
  m.db.prepare('UPDATE reviews SET summary=? WHERE id=?').run(JSON.stringify(old),id);
  const page=(number,known)=>api.handle({op:'list',repoId:'default',page:number,known});
  const first=page(1);
  assert.deepEqual([first.total,first.pages,first.ids.length,first.items[0].id],[31,2,30,id]);
  assert.ok(first.items.every(r=>r.task.length===120&&r.targets.length===2&&r.targetCount===3&&!r.rubric));
  assert.equal(page(2).items[0].id,records[0].id);
  assert.equal(get(id).task,task);
  assert.equal(api.handle({op:'get',id,known:'review/queued//'}),null);
  const known=Object.fromEntries(first.ids.map(id=>[id,'review/queued//']));
  assert.deepEqual(page(1,known).items,[]);
  api.handle({op:'cancel',id});
  const next=page(1,known);
  assert.deepEqual(next.items.map(r=>r.id),[id]);
  assert.equal(next.items[0].phase,'cancelled');
  assert.throws(()=>page(-1));
});

test('queue checks all modes, the whole library and every group even when another group becomes unavailable',t=>{
  const f=isolated(t);
  const {api,m,create,skillIds}=f;
  const get=id=>api.handle({op:'get',id});
  const records=['regular','deep','structure'].map(mode=>create(mode));
  f.skills[0].enabled=false;
  f.skills[1].enabled=false;
  syncCatalog(m,'default',f);
  assert.equal(api.take(),null);
  for(const {id} of records){
    const item=get(id);
    assert.equal(item.automation.status,'paused');
    assert.equal(item.targets.length,3);
    assert.match(item.automation.error,/alpha.*停用/s);
    assert.match(item.automation.error,/beta.*停用/s);
    assert.throws(()=>api.handle({op:'retry',id}),/停用/);
  }
  for(const mode of ['regular','deep','structure'])assert.throws(()=>create(mode),/停用/);
  const partial=create('structure',{skillIds:[skillIds[2]],wholeLibrary:true});
  f.skills.forEach(s=>s.enabled=true);
  syncCatalog(m,'default',f);
  assert.equal(api.take(),null);
  assert.match(get(partial.id).automation.error,/新增可用技能/);
  const review=create('structure');
  const first=api.take();
  api.finish(first,sample({summary:'检查',groups:[{kind:'split',reason:'可独立执行',sourceIds:[skillIds[0]]}]}));
  const next=api.take();
  assert.ok(next.prompt.includes('alpha 正文'));
  f.skills[2].enabled=false;
  syncCatalog(m,'default',f);
  api.finish(next,sample({reason:'不处理',outputs:[]}));
  assert.match(get(review.id).automation.error,/gamma.*停用/);
  catalogWarning(m,'default','清单超时');
  assert.throws(()=>create(),/待确认/);
});

test('恢复范围后重试同一项审查，旧预检结果不能触发新一轮调用',async t=>{
  const f=isolated(t);
  const {api,m,create}=f;
  const {id}=create();
  const stale=await api.precheck();
  f.skills[0].enabled=false;
  syncCatalog(m,'default',f);
  api.reconcile();
  assert.equal(api.handle({op:'get',id}).automation.status,'paused');
  f.skills[0].enabled=true;
  syncCatalog(m,'default',f);
  api.handle({op:'retry',id});
  assert.equal(api.take(stale),null);
  assert.equal(api.handle({op:'get',id}).calls.actual,0);
  assert.equal(api.take(await api.precheck()).id,id);
});

test('a file change during preflight or a disabled target at apply blocks the entire review',async t=>{
  const f=isolated(t);
  const {api,create,skillIds,m}=f;
  const extra=path.join(path.dirname(f.skills[2].path),'rule.md');
  fs.writeFileSync(extra,'原始');
  m.scan();
  const stale=create();
  const preflight=await api.precheck();
  fs.writeFileSync(extra,'更新');
  assert.equal(api.take(preflight),null);
  assert.match(api.handle({op:'get',id:stale.id}).automation.error,/变化/);
  m.scan();
  const {id}=create();
  api.finish(api.take(),sample({summary:'修改',findings:[{kind:'edit',skillId:skillIds[0],file:'SKILL.md',original:'alpha 正文。',replacement:'另一正文。',issue:'问题',reason:'原因'}]}));
  const ready=api.handle({op:'get',id});
  assert.equal(ready.phase,'ready');
  f.skills[1].enabled=false;
  syncCatalog(m,'default',f);
  assert.throws(()=>api.handle({op:'apply',id,selected:[ready.findings[0].id]}),/beta.*停用/);
  assert.match(fs.readFileSync(f.skills[0].path,'utf8'),/alpha 正文/);
});

async function service(t,runner,{automatic=false,failure=false}={}){
  const f=files(t);
  const data={skills:f.skills,errors:[],failure};
  const inventory=async()=>{
    if(data.failure)throw Error('清单超时');
    return data;
  };
  const start=()=>startServer({...f,watch:false,runner,inventory});
  let server=await start();
  t.after(async()=>{await server.close();f.cleanup()});
  const call=async(method,...args)=>{
    const res=await fetch(server.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
    const json=await res.json();
    if(!res.ok)throw Error(json.error);
    return json.result;
  };
  await call('updatePreferences',{autoClassify:automatic,autoDiscover:false});
  await call('connectAgent','codex',{sourceDirs:[f.source]});
  const skillIds=server.manager.state.skills.map(s=>s.id);
  const review=(op,params)=>call('review',{op,...params});
  const create=mode=>review('create',{mode,skillIds,task:'测试',rubric:'核对'});
  const get=id=>review('get',{id});
  return {data,call,create,get,review,skillIds,manager:()=>server.manager,restart:async()=>{await server.close();server=await start()}};
}
async function waitFor(read){
  const deadline=Date.now()+7000;
  while(Date.now()<deadline){
    const value=await read();
    if(value)return value;
    await delay(20);
  }
  throw Error('等待任务状态变化超时');
}

test('initial timeout prevents dispatch, partial inventory dispatches only explicit enabled skills, recovery is idempotent',async t=>{
  const calls=[];
  const f=await service(t,async({prompt})=>{
    const {skills}=JSON.parse(prompt.split('\n').at(-1));
    calls.push(...skills.map(s=>s.name));
    return sample({assignments:skills.map(s=>({skillId:s.id,categoryId:'',categoryPath:['用途']}))});
  },{automatic:true,failure:true});
  assert.ok(f.manager().state.skills.every(s=>s.codexStatus==='pending'));
  await assert.rejects(f.create('regular'),/待确认/);
  await f.restart();
  assert.deepEqual(calls,[]);
  f.data.failure=false;
  const all=f.data.skills;
  f.data.skills=all.slice(0,2);
  f.data.errors=[{path:all[1].path,message:'单项错误'}];
  await f.call('scan');
  await waitFor(()=>f.manager().state.jobs.some(j=>j.status==='done'));
  assert.deepEqual(calls,['alpha']);
  f.data.skills=all;
  f.data.errors=[];
  await f.call('scan');
  await waitFor(()=>f.manager().state.jobs.filter(j=>j.status==='done').length===3);
  await f.call('scan');
  assert.deepEqual(calls.sort(),['alpha','beta','gamma']);
});

test('a disabled target stops the live request and queued comparison and rejects late material',async t=>{
  const hold=Promise.withResolvers();
  let calls=0,aborted=false;
  const f=await service(t,async({signal})=>{
    calls++;
    signal.addEventListener('abort',()=>{aborted=true;hold.resolve()},{once:true});
    await hold.promise;
    return sample(report);
  });
  const a=await f.create('regular'),b=await f.create('deep');
  await waitFor(()=>calls===1);
  f.data.skills[1].enabled=false;
  await f.call('scan');
  await waitFor(()=>aborted);
  for(const {id} of [a,b]){
    const r=await f.get(id);
    assert.equal(r.automation.status,'paused');
    assert.match(r.automation.error,/beta.*停用/);
    assert.equal(r.summary,undefined);
    assert.equal(r.targets.length,3);
  }
  assert.equal(calls,1);
});

test('a fresh inventory gates every deep-validation response and retry reuses accepted samples',async t=>{
  let n=0,judge=0;
  const f=await service(t,async({schema,prompt})=>{
    if(schema.properties.findings)return sample(report);
    if(schema.properties.output){
      if(++n===3)f.data.failure=true;
      return sample({output:'样本'+n});
    }
    judge++;
    const outputs=JSON.parse(prompt.split('\n').at(-1));
    return sample({scores:outputs.map(({id})=>({id,score:80,pass:true,reason:'通过'}))});
  });
  const {id}=await f.create('deep');
  await waitFor(async()=> (await f.get(id)).automation?.status==='paused');
  assert.equal((await f.get(id)).progress.done,2);
  assert.equal(n,3);
  await assert.rejects(f.review('retry',{id}),/待确认/);
  f.data.failure=false;
  await f.review('retry',{id});
  await waitFor(async()=> (await f.get(id)).phase==='ready');
  assert.equal(n,7);
  assert.equal(judge,1);
});

test('a restarted service does not dispatch an orphaned review before checking Codex again',async t=>{
  let calls=0;
  const f=await service(t,async({signal})=>{
    calls++;
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return sample(report);
  });
  const {id}=await f.create('regular');
  await waitFor(()=>calls===1);
  f.data.skills[0].enabled=false;
  await f.restart();
  await waitFor(async()=> (await f.get(id)).automation?.status==='paused');
  assert.equal(calls,1);
  assert.match((await f.get(id)).automation.error,/alpha.*停用/);
});
