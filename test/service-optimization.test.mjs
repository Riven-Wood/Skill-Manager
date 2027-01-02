import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {startServer} from '../src/server.mjs';
import {createLibrary} from '../web/library.mjs';

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sm-service-')));
  const root = path.join(home, 'data');
  const services = [];
  t.after(async () => {
    for (const service of services) await service.close();
    fs.rmSync(home, {recursive:true, force:true});
  });
  async function start(options = {}) {
    const service = await startServer({home, root, watch:false, dispatch:false, ...options});
    services.push(service);
    return service;
  }
  return {home, root, start};
}

test('a failed listen releases the root for the next startup', async t => {
  const {home, root, start} = fixture(t);
  const busy = await start({root:path.join(home,'busy')});
  const port = Number(new URL(busy.url).port);
  await assert.rejects(start({port}), {code:'EADDRINUSE'});
  assert.equal(fs.existsSync(path.join(root,'service.lock')), false);
  await busy.close();
  await start({port});
});

test('failed service publication releases the port and only removes its own temporary files', async t => {
  const {root, start} = fixture(t);
  const first = await start();
  const port = Number(new URL(first.url).port);
  await first.close();
  const discovery = path.join(root, 'service.json');
  fs.mkdirSync(discovery);
  await assert.rejects(start({port}), {code:'EISDIR'});
  assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('service.')), ['service.json']);
  fs.rmdirSync(discovery);
  await start({port});
});

test('repeat closes cannot remove a restarted service descriptor or lock', async t => {
  const {root, start} = fixture(t);
  const first = await start();
  await Promise.all([first.close(), first.close()]);
  const next = await start();
  await first.close();
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'service.json'))).url, next.url);
  await assert.rejects(start(), /服务已在运行/);
});

async function action(service, method, args = []) {
  const response = await fetch(service.url+'/api/action', {
    method:'POST', headers:{'x-skillmanager-token':service.token,'content-type':'application/json'},
    body:JSON.stringify({method,args})
  });
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  return data.result;
}

async function get(service, route = 'state') {
  const response = await fetch(service.url+'/api/'+route, {headers:{'x-skillmanager-token':service.token}});
  assert.equal(response.status, 200);
  return response.json();
}

function stateResponse(service,view,tag){
  const headers={'x-skillmanager-token':service.token};
  if(tag)headers['If-None-Match']=tag;
  return fetch(service.url+'/api/state'+(view?'?view='+view:''),{headers});
}

function install(source, name) {
  const dir = path.join(source,name);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'), `---\nname: ${name}\ndescription: installed\n---\nBody`);
  return dir;
}

async function until(predicate) {
  const deadline = Date.now()+8000;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for service state');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('快捷清单只携带面板所需数据，三种视图分别核对条件请求和个人记录',async t=>{
  const {home,start}=fixture(t);
  const source=path.join(home,'.codex/skills');
  install(source,'draft');
  install(source,'old');
  const service=await start();
  const {manager}=service;
  manager.connectAgent('codex',{name:'Codex',sourceDirs:[source]});
  const [draft,old]=['draft','old'].map(name=>manager.state.skills.find(s=>s.name===name));
  const legal=manager.createCategory({repoId:'default',name:'法律'});
  const removed=manager.createCategory({repoId:'default',name:'已删除'});
  manager.moveSkill(draft.id,legal.id);
  manager.moveSkill(old.id,removed.id);
  manager.trashSkills([old.id]);
  manager.updatePersonal(draft.id,{displayName:'合同审核',note:'审查付款条款'});
  const views=['','library','quick'];
  const responses=await Promise.all(views.map(view=>stateResponse(service,view)));
  const tags=responses.map(r=>r.headers.get('etag'));
  assert.equal(new Set(tags).size,3);
  const [full,library,quick]=await Promise.all(responses.map(r=>r.json()));
  assert.ok(full.lastTx&&library.jobs);
  assert.deepEqual(await get(service,'state?view=unknown'),full);
  assert.equal(responses[2].headers.get('cache-control'),'no-store');
  assert.equal((await fetch(service.url+'/api/state?view=quick')).status,403);
  for(const key of ['jobs','sessions','batches','events','organizations','workflows','runtime','background','root','lastTx'])
    assert.equal(quick[key],undefined,key);
  assert.deepEqual(quick.refs,[]);
  assert.equal(quick.skills[0].hash,undefined);
  assert.equal(quick.trash[0].path,undefined);
  assert.equal(quick.profiles.find(p=>p.bundleId==='com.openai.codex').id,'codex');
  assert.deepEqual(quick.preferences,library.preferences);
  const panel=createLibrary(quick,'default','codex',true);
  assert.deepEqual(panel.menuState.categories.map(c=>c.id),[legal.id]);
  for(const query of ['付款','合同审核','draft','法律','installed'])
    assert.equal(panel.results({query,category:legal.id})[0].path,draft.path);
  for(const [i,view] of views.entries()){
    const same=await stateResponse(service,view,tags[i]);
    assert.equal(same.status,304);
    assert.equal(await same.text(),'');
    const different=await stateResponse(service,view,tags[(i+1)%3]);
    assert.equal(different.status,200);
    assert.equal(different.headers.get('etag'),tags[i]);
    await different.json();
  }
  await action(service,'updatePersonal',[draft.id,{favorite:true}]);
  const favorite=await stateResponse(service,'quick',tags[2]);
  assert.equal((await favorite.json()).skills[0].favorite,true);
  const time=await action(service,'recordUsage',[draft.id]);
  const used=await stateResponse(service,'quick',favorite.headers.get('etag'));
  const skill=(await used.json()).skills[0];
  assert.deepEqual([skill.lastUsedAt,skill.useCount],[time,1]);
});

test('未监听文件时，快捷清单能发现单条引用被替换、父目录重定向及恢复',async t=>{
  const {home,start}=fixture(t);
  const source=path.join(home,'skills');
  install(source,'first');
  install(source,'second');
  const service=await start();
  const {manager}=service;
  manager.connectAgent('test',{sourceDirs:[source]});
  const [a,b]=manager.state.refs;
  const original=await stateResponse(service,'quick');
  assert.deepEqual((await original.json()).referenceIssues,[]);
  fs.unlinkSync(b.path);
  fs.symlinkSync(a.target,b.path);
  const changed=await stateResponse(service,'quick',original.headers.get('etag'));
  assert.equal(changed.status,200);
  const data=await changed.json();
  assert.deepEqual(data.refs,[{path:b.path,skillId:b.skillId}]);
  assert.deepEqual(data.referenceIssues.map(i=>i.path),[b.path]);
  assert.equal(data.skills.find(s=>s.id===data.refs[0].skillId).repoId,'default');
  fs.unlinkSync(b.path);
  fs.symlinkSync(b.target,b.path);
  fs.renameSync(source,source+'-moved');
  fs.symlinkSync(source+'-moved',source);
  for(const route of ['state?view=quick','state?view=library','state']){
    const state=await get(service,route);
    assert.deepEqual(state.referenceIssues.map(i=>i.path),[a.path,b.path]);
    assert.ok(state.referenceIssues.every(i=>i.error.includes('父目录')));
  }
  assert.throws(()=>manager.trashSkills([a.skillId]),/父目录/);
  fs.unlinkSync(source);
  fs.renameSync(source+'-moved',source);
  assert.deepEqual((await get(service,'state?view=quick')).referenceIssues,[]);
  assert.equal(fs.readlinkSync(a.path),a.target);
});

test('目录监听中断后恢复，原先的条件请求不会漏掉中断期间发生的变化',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const streams=new Map();
  t.mock.method(fs,'watch',(dir,options,listener)=>{
    const stream=Object.assign(new EventEmitter(),{close(){}});
    streams.set(dir,stream);
    return stream.on('change',listener);
  });
  const {home,start}=fixture(t);
  const source=path.join(home,'skills');
  const link=install(source,'demo');
  const initial=await start();
  initial.manager.connectAgent('test',{sourceDirs:[source]});
  await initial.close();
  const service=await start({watch:true});
  const before=await stateResponse(service,'quick');
  assert.deepEqual((await before.json()).referenceIssues,[]);
  streams.get(source).emit('error',Error('offline'));
  fs.unlinkSync(link);
  t.mock.timers.tick(15000);
  const after=await stateResponse(service,'quick',before.headers.get('etag'));
  assert.equal(after.status,200);
  const data=await after.json();
  assert.equal(data.scanError,null);
  assert.equal(data.referenceIssues[0].path,link);
  fs.symlinkSync(data.skills[0].path,link);
  streams.get(source).emit('change');
  const restored=await stateResponse(service,'quick',after.headers.get('etag'));
  assert.deepEqual((await restored.json()).referenceIssues,[]);
});

test('automatic discovery recovers a missing source and stays stopped after being disabled', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  const watch = fs.watch;
  const streams = new Map();
  t.mock.method(fs, 'watch', (dir, ...args) => {
    const stream = watch(dir, ...args);
    streams.set(dir,stream);
    return stream;
  });
  const {home, start} = fixture(t);
  const source = path.join(home, 'skills');
  const initial = await start();
  await action(initial, 'connectAgent', ['test',{sourceDirs:[source]}]);
  await initial.close();
  fs.rmdirSync(source);
  const service = await start({watch:true});
  assert.match((await get(service)).scanError, /目录监听失败/);
  fs.mkdirSync(source);
  t.mock.timers.tick(15000);
  assert.equal((await get(service)).scanError, null);
  const normal=await stateResponse(service,'quick');
  assert.equal((await normal.json()).scanError,null);
  streams.get(source).emit('error', Error('interrupted'));
  assert.match((await get(service)).scanError, /interrupted/);
  const failed=await stateResponse(service,'quick',normal.headers.get('etag'));
  assert.match((await failed.json()).scanError,/interrupted/);
  t.mock.timers.tick(15000);
  assert.equal((await get(service)).scanError, null);
  const recovered=await stateResponse(service,'quick',failed.headers.get('etag'));
  assert.equal((await recovered.json()).scanError,null);
  const oldStream = streams.get(source);
  fs.renameSync(source,source+'-replaced');
  fs.mkdirSync(source);
  t.mock.timers.tick(15000);
  oldStream.emit('error', Error('late failure'));
  assert.equal((await get(service)).scanError, null);
  await new Promise(resolve => setTimeout(resolve, 1500));
  await until(async () => !(await get(service)).scanRunning);
  install(source, 'after-recovery');
  await until(async () => (await get(service)).skills.length === 1);
  await action(service,'updatePreferences',[{autoDiscover:false}]);
  fs.renameSync(source,source+'-old');
  t.mock.timers.tick(15000);
  assert.equal((await get(service)).scanError, null);
});

test('扫描等待 Codex 清单时，快捷面板只读已提交快照，结束后条件请求返回新清单',async t=>{
  const {home,start}=fixture(t);
  const source=path.join(home,'.codex/skills');
  const file=path.join(install(source,'first'),'SKILL.md');
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const service=await start({inventory:async()=>{
    entered.resolve();
    await resume.promise;
    return {skills:[{name:'first',path:file,scope:'user',enabled:true}]};
  }});
  const before=await stateResponse(service,'quick');
  assert.equal((await before.json()).scanRunning,false);
  const pending=action(service,'connectAgent',['codex',{sourceDirs:[source]}]);
  let during;
  try{
    await Promise.race([entered.promise,pending]);
    during=await stateResponse(service,'quick',before.headers.get('etag'));
    const snapshot=await during.json();
    assert.equal(snapshot.scanRunning,true);
    assert.deepEqual(snapshot.agents,[]);
    assert.deepEqual(snapshot.skills,[]);
    assert.equal(snapshot.jobs,undefined);
    assert.equal((await stateResponse(service,'quick',during.headers.get('etag'))).status,304);
  }finally{
    resume.resolve();
    await pending;
  }
  const after=await stateResponse(service,'quick',during.headers.get('etag'));
  const current=await after.json();
  assert.equal(current.scanRunning,false);
  assert.deepEqual(current.agents.map(a=>a.id),['codex']);
  assert.deepEqual(current.skills.map(s=>s.name),['first']);
});

test('offline hook discovery serves committed reads and queues edits without redispatch', async t => {
  const {home, start} = fixture(t);
  const service = await start({dispatch:false});
  const source = path.join(home, '.codex/skills');
  install(source, 'one');
  const pending = action(service, 'connectAgent', ['codex',{sourceDirs:[source]}]);
  let during;
  await until(async () => (during = await get(service)).scanRunning || during.agents.length);
  await pending;
  assert.equal(during.scanRunning, true);
  assert.deepEqual(during.agents, []);
  const original = (await get(service)).skills[0];
  install(source, 'two');
  const request = action(service, 'hook', ['codex','session']);
  await until(async () => (during = await get(service)).scanRunning || during.sessions.length);
  assert.deepEqual(await get(service,'health'), {ready:true});
  const rename = action(service, 'updatePersonal', [original.id,{displayName:'手动名称'}]);
  const [batch] = await Promise.all([request, rename]);
  assert.equal(during.scanRunning, true);
  assert.equal(during.skills.length, 1);
  assert.deepEqual(batch.skills.map(item => item.name).sort(), ['one','two']);
  const after = await get(service);
  assert.equal(after.skills.find(item => item.id === original.id).displayName, '手动名称');
  assert.equal(after.scanRunning, false);
  assert.equal(after.background.active,null);
});

test('first hook enrollment performs discovery while the service stays readable', async t => {
  const {home, start} = fixture(t);
  const service = await start();
  install(path.join(home,'.codex/skills'), 'first');
  const request = action(service,'hook',['codex','session']);
  let during;
  await until(async () => (during = await get(service)).scanRunning || during.sessions.length);
  const batch = await request;
  assert.equal(during.scanRunning, true);
  assert.deepEqual(during.agents, []);
  assert.equal(batch.skills[0].name, 'first');
  assert.equal((await get(service)).agents.length, 1);
});

test('a queued automatic scan observes a preceding pause, while manual scans still import', async t => {
  t.mock.timers.enable({apis:['setInterval']});
  t.mock.method(fs,'watch', () => Object.assign(new EventEmitter(), {close() {}}));
  const {home, start} = fixture(t);
  const source = path.join(home,'.codex/skills');
  const initial = await start();
  await action(initial,'connectAgent',['codex',{sourceDirs:[source]}]);
  await initial.close();
  const service = await start({watch:true});
  const hook = action(service,'hook',['codex','previous']);
  await until(async () => (await get(service)).scanRunning);
  const pause = action(service,'updatePreferences',[{autoDiscover:false}]);
  await get(service,'health');
  t.mock.timers.tick(15000);
  await Promise.all([hook,pause]);
  const fresh = install(source,'late');
  await action(service,'register',['codex','current']);
  assert.equal(fs.lstatSync(fresh).isSymbolicLink(), false);
  assert.equal((await action(service,'scan')).skills, 1);
  assert.equal(fs.lstatSync(fresh).isSymbolicLink(), true);
});

test('pending watcher events cannot postpone the periodic full scan indefinitely', async t => {
  t.mock.timers.enable({apis:['setInterval','Date'],now:Date.now()});
  const {home,start}=fixture(t);
  const source=path.join(home,'skills');
  const service=await start({watch:true});
  await action(service,'connectAgent',['local',{sourceDirs:[source]}]);
  install(source,'pending');
  t.mock.timers.tick(300000);
  const state=await get(service);
  assert.ok(state.scanRunning || state.skills.some(s=>s.name==='pending'));
  t.mock.timers.reset();
  await until(async()=> (await get(service)).skills.some(s=>s.name==='pending'));
});
