import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHook} from 'node:async_hooks';
import {startServer} from '../src/server.mjs';

test('one background scan serves committed reads, then queued edits preserve its imports and manual categories', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-worker-')));
  const server = await startServer({root:path.join(root,'data'), home:root, watch:false, dispatch:false});
  t.after(async () => { await server.close(); fs.rmSync(root,{recursive:true,force:true}); });
  const source = path.join(root,'agent');
  function createSkill(name) {
    const folder = path.join(source,name);
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'SKILL.md'),`---\nname: ${name}\ndescription: test\n---\n正文`);
  }
  createSkill('one');
  const headers = {'x-skillmanager-token':server.token,'content-type':'application/json'};
  const get = async route => (await fetch(server.url + '/api/' + route,{headers})).json();
  const post = (method,args=[]) => fetch(server.url + '/api/action',{
    method:'POST', headers, body:JSON.stringify({method,args})
  });
  server.manager.connectAgent('test',{sourceDirs:[source]});
  const category = server.manager.createCategory({repoId:'default',name:'自定义'});
  const original = server.manager.state.skills[0];
  server.manager.moveSkill(original.id,category.id);
  const dir = server.manager.skill(original.id).path;
  const text = fs.readFileSync(path.join(dir,'SKILL.md'),'utf8');
  const resource = path.join(dir,'large.dat');
  fs.closeSync(fs.openSync(resource,'w'));
  fs.truncateSync(resource,384 * 1024 * 1024);
  createSkill('two');

  // Count real workers, including one that exits before the second response is read.
  let workers = 0;
  const monitor = createHook({init(_id,type){ if(type==='WORKER') workers++; }});
  monitor.enable();
  t.after(() => monitor.disable());
  const first = post('scan');
  let status;
  for (let attempt=0; attempt<40; attempt++) {
    status = await get('state');
    if (status.scanRunning) break;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(status.scanRunning,true);
  assert.equal(status.skills.length,1);
  assert.deepEqual(await get('health'),{ready:true});
  const second = post('scan');
  const rename = post('updatePersonal',[original.id,{displayName:'我命名的技能'}]);
  for (const response of await Promise.all([first,second,rename])) assert.equal(response.status,200,await response.text());
  assert.equal(workers,1);
  status = await get('state');
  assert.equal(status.scanRunning,false);
  assert.equal(status.skills.length,2);
  assert.deepEqual(status.referenceIssues,[]);
  const skill = status.skills.find(s=>s.id===original.id);
  assert.equal(skill.displayName,'我命名的技能');
  assert.equal(skill.categoryId,category.id);
  assert.equal(skill.manual,true);
  assert.equal(fs.readFileSync(path.join(skill.path,'SKILL.md'),'utf8'),text);
});

test('watch registration reconciles a skill even when the native stream omits its first event',async t=>{
  const {EventEmitter}=await import('node:events');
  t.mock.method(fs,'watch',()=>Object.assign(new EventEmitter(),{close(){}}));
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-watch-gap-')));
  const server=await startServer({root:path.join(root,'data'),home:root,watch:true,dispatch:false});
  t.after(async()=>{await server.close();fs.rmSync(root,{recursive:true,force:true});});
  const source=path.join(root,'agent');
  fs.mkdirSync(source);
  const response=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method:'connectAgent',args:['test',{sourceDirs:[source]}]})});
  assert.equal(response.status,200,await response.text());
  const folder=path.join(source,'after-registration');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: new\ndescription: test\n---\nBody');
  const deadline=Date.now()+8000;
  while(!server.manager.state.skills.length && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(server.manager.state.skills.length,1);
  assert.equal(server.manager.state.jobs.length,1);
});
