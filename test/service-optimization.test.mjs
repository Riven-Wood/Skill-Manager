import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {EventEmitter} from 'node:events';
import {startServer} from '../src/server.mjs';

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
  streams.get(source).emit('error', Error('interrupted'));
  assert.match((await get(service)).scanError, /interrupted/);
  t.mock.timers.tick(15000);
  assert.equal((await get(service)).scanError, null);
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
