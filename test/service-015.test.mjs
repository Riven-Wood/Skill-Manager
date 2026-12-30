import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test from 'node:test';
import {startServer} from '../src/server.mjs';

async function fixture(t,options={}){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-015-service-')));
  const root=path.join(home,'db'),source=path.join(home,'.codex/skills');
  const file=path.join(source,'demo/SKILL.md');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'---\nname: demo\ndescription: Test\n---\noriginal [附录](missing.md)');
  const config={home,root,watch:false,dispatch:false,...options};
  let server=await startServer(config);
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  const action=async(method,...args)=>{
    const response=await fetch(server.url+'/api/action',{method:'POST',
      headers:{'x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data.result;
  };
  await action('updatePreferences',{autoDiscover:false,autoClassify:false});
  const connect=()=>action('connectAgent','codex',{sourceDirs:[source]});
  await connect();
  const skillId=server.manager.state.skills[0].id;
  return {action,connect,skillId,source,file,get m(){return server.manager},
    async restart(){await server.close();server=await startServer(config)}};
}

test('访达仅可定位已知外部技能、扫描异常目录和身份未变的退出目录',async t=>{
  let reads=0,entries=[];
  const f=await fixture(t,{inventory:async()=>{reads++;return {skills:entries}}});
  const {action,source}=f;
  const external=path.join(f.m.home,'external'),bad=path.join(source,'bad');
  fs.mkdirSync(external);
  fs.mkdirSync(bad);
  fs.writeFileSync(path.join(external,'SKILL.md'),'# 外部技能');
  fs.writeFileSync(path.join(bad,'SKILL.md'),'---\nname: [');
  entries=[f.file,path.join(external,'SKILL.md')].map(file=>({path:file,scope:'user',name:'demo',enabled:true}));
  await action('scan');
  const locate=dir=>action('revealFolder',dir);
  const denied=dir=>assert.rejects(locate(dir),/^Error: 无法定位该文件夹$/);
  const before=reads,changes=()=>f.m.db.prepare('SELECT total_changes() n').get().n;
  const count=changes();
  assert.equal(await locate(external),true);
  assert.equal(await locate(bad),true);
  for(const dir of [source,external+'/../external',f.m.home,external+'/SKILL.md','../bad',null])await denied(dir);
  fs.renameSync(bad,bad+'-saved');
  fs.symlinkSync(external,bad);
  await denied(bad);
  assert.equal(changes(),count);
  assert.equal(reads,before);
  const request={agentId:'codex',mode:'unlink'};
  const {previewId}=await action('previewDetach',request);
  await action('detachAgent',{...request,previewId});
  assert.equal(await locate(source),true);
  await denied(external);
  fs.renameSync(source,source+'-saved');
  fs.mkdirSync(source);
  await denied(source);
  fs.rmdirSync(source);
  fs.renameSync(source+'-saved',source);
  await f.connect();
  await denied(source);
});

test('退出预览只读，提交后旧租约和 Hook 在重启、重新接入后失效',async t=>{
  const f=await fixture(t);
  const {action,skillId}=f;
  await action('updatePreferences',{autoClassify:true});
  const batch=await action('claim','codex','old');
  const last=f.m.state.lastTx;
  const request={agentId:'codex',mode:'keep'};
  const plan=await action('previewDetach',request);
  assert.equal(f.m.state.lastTx,last);
  assert.equal(plan.tasks[0].id,batch.id);
  assert.equal(plan.items[0].origin,'original');
  await action('detachAgent',{...request,previewId:plan.previewId});
  await f.restart();
  assert.equal(await action('hook','codex','new'),null);
  await action('scan');
  assert.equal(f.m.state.agents.length,0);
  assert.ok(fs.lstatSync(path.dirname(f.file)).isDirectory());
  await f.connect();
  await assert.rejects(action('applyClassification',{batchId:batch.id,lease:batch.lease,
    assignments:[{skillId,categoryPath:['old']}]}),/失效/);
  assert.equal(f.m.state.categories.length,0);
});

test('停止管理与取消排队和运行中的审查共同提交，迟到的模型结果不能覆盖取消状态',async t=>{
  const gate=Promise.withResolvers();
  t.after(()=>gate.resolve());
  const calls=[];
  const f=await fixture(t,{dispatch:true,runner:({signal})=>{calls.push(signal);return gate.promise}});
  const {action,skillId}=f;
  const create=()=>action('review',{op:'create',mode:'regular',skillIds:[skillId]});
  const first=await create(),second=await create();
  const request={agentId:'codex',mode:'unlink'};
  const plan=await action('previewDetach',request);
  assert.deepEqual(plan.tasks.map(task=>task.id),[first.id,second.id]);
  assert.deepEqual(plan.tasks.map(task=>task.status),['running','queued']);
  const commit=()=>action('detachAgent',{...request,previewId:plan.previewId});
  f.m.db.exec("CREATE TRIGGER refuse_cancel BEFORE UPDATE ON reviews BEGIN SELECT RAISE(ABORT,'cancel rejected'); END");
  await assert.rejects(commit(),/cancel rejected/);
  assert.ok(fs.lstatSync(path.dirname(f.file)).isSymbolicLink());
  assert.equal(f.m.state.agents.length,1);
  assert.equal(calls[0].aborted,false);
  f.m.db.exec('DROP TRIGGER refuse_cancel');
  const fresh=await action('previewDetach',request);
  await action('detachAgent',{...request,previewId:fresh.previewId});
  assert.ok(calls[0].aborted);
  gate.resolve({data:{summary:'late',findings:[]}});
  await wait(30);
  await f.restart();
  await f.connect();
  for(const {id} of [first,second]){
    const record=await action('review',{op:'get',id});
    assert.equal(record.phase,'cancelled');
    assert.equal(record.summary,undefined);
  }
  assert.equal(calls.length,1);
});

test('退出时重新核实停用状态，本地检查和历史列表不调用模型或宿主清单',async t=>{
  let reads=0,models=0,enabled=true,entry;
  const f=await fixture(t,{dispatch:true,runner:async()=>{models++;throw Error('unexpected')},
    inventory:async()=>{reads++;return {skills:entry?[{scope:'user',enabled,path:entry,name:'demo'}]:[]}}});
  const {action,skillId,file}=f;
  entry=file;
  await action('scan');
  const before=reads,revision=f.m.state.lastTx;
  const report=await action('checkSkills',{repoId:'default'});
  assert.ok(report.issues.some(i=>i.kind==='missing'));
  const {items}=await action('skillHistory',{op:'list',skillId});
  assert.equal(items.length,1);
  assert.equal(reads,before);
  const request={agentId:'codex',mode:'keep'};
  const plan=await action('previewDetach',request);
  enabled=false;
  await assert.rejects(action('detachAgent',{...request,previewId:plan.previewId}),/停用/);
  assert.equal(f.m.state.lastTx,revision);
  assert.equal(models,0);
  assert.ok(fs.lstatSync(path.dirname(file)).isSymbolicLink());
});

if(process.env.SM_ISOLATED_CODEX==='1')test('隔离 Codex 清单中的停用规则阻止退出时复制或还原原始目录',async t=>{
  const {readCodexInventory}=await import('../src/codex-inventory.mjs');
  const f=await fixture(t,{inventory:readCodexInventory});
  const {m,skillId,action}=f;
  assert.notEqual(m.home,os.homedir());
  const file=path.join(m.skill(skillId).path,'SKILL.md');
  for(const location of [file,f.file]){
    const config='[[skills.config]]\npath = '+JSON.stringify(location)+'\nenabled = false\n';
    const settings=path.join(m.home,'.codex/config.toml');
    fs.writeFileSync(settings,config);
    for(const mode of ['keep','restore']){
      const plan=await action('previewDetach',{agentId:'codex',mode});
      assert.match(plan.items[0].protection,/停用/);
      await assert.rejects(action('detachAgent',{agentId:'codex',mode,previewId:plan.previewId}),/停用/);
      assert.equal(fs.realpathSync(f.file),file);
    }
    assert.equal(fs.readFileSync(settings,'utf8'),config);
  }
});

test('停止管理撤销原目录监听，重启只继续监听其他 Agent 的加载目录',async t=>{
  const current=new Set(),watch=fs.watch;
  t.mock.method(fs,'watch',(dir,...args)=>{
    const stream=watch(dir,...args);
    current.add(dir);
    stream.once('close',()=>current.delete(dir));
    return stream;
  });
  const f=await fixture(t,{watch:true});
  const peer=path.join(f.m.home,'peer');
  await f.action('connectAgent','peer',{sourceDirs:[peer]});
  await f.action('updatePreferences',{autoDiscover:true});
  assert.ok(current.has(f.source)&&current.has(peer));
  const plan=await f.action('previewDetach',{agentId:'codex',mode:'keep'});
  await f.action('detachAgent',{agentId:'codex',mode:'keep',previewId:plan.previewId});
  assert.ok(!current.has(f.source)&&current.has(peer));
  fs.writeFileSync(f.file,'independent');
  await f.restart();
  await f.action('scan');
  assert.ok(!current.has(f.source)&&current.has(peer));
  assert.equal(fs.readFileSync(f.file,'utf8'),'independent');
  assert.match(fs.readFileSync(path.join(peer,'demo/SKILL.md'),'utf8'),/original/);
});

test('退出后重新接入相同 Agent，旧审查方案仍不可应用',async t=>{
  const f=await fixture(t,{dispatch:true,runner:async()=>({data:{summary:'test',findings:[{skillId:f.skillId,
    kind:'edit',issue:'test',reason:'test',original:'original',replacement:'changed'}]}})});
  const {action,skillId}=f;
  const {id}=await action('review',{op:'create',mode:'regular',skillIds:[skillId]});
  let result;
  for(let i=0;i<100;i++){
    result=await action('review',{op:'get',id});
    if(result.phase==='ready')break;
    await wait(10);
  }
  assert.equal(result.phase,'ready');
  const plan=await action('previewDetach',{agentId:'codex',mode:'keep'});
  await action('detachAgent',{agentId:'codex',mode:'keep',previewId:plan.previewId});
  await f.connect();
  await assert.rejects(action('review',{op:'apply',id,selected:[result.findings[0].id]}),/重新选择/);
  assert.match(fs.readFileSync(f.file,'utf8'),/original/);
});
