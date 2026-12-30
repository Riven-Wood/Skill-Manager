import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';
import {version} from '../src/version.mjs';

test('the library view keeps visible jobs and references without transferring private dispatch records',async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-view-')));
  const service=await startServer({home,root:path.join(home,'store'),dispatch:false,watch:false});
  t.after(async()=>{await service.close();fs.rmSync(home,{recursive:true,force:true})});
  const {manager}=service;
  const dir=path.join(home,'agent','draft');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: draft\ndescription: a test\n---\nBody');
  manager.connectAgent('test',{sourceDirs:[path.dirname(dir)]});
  const batch=manager.claim('test','private-session');
  const get=(route,tag)=>fetch(service.url+route,{headers:{'x-skillmanager-token':service.token,...(tag?{'If-None-Match':tag}:{})}});
  const route='/api/state?view=library';
  const library=await get(route);
  assert.equal(library.headers.get('cache-control'),'no-store');
  const data=await library.json();
  assert.deepEqual(data.jobs,[{skillId:batch.skills[0].id,repoId:'default',status:'running'}]);
  assert.equal(data.refs[0].path,dir);
  assert.equal(data.refs[0].skillId,data.skills[0].id);
  assert.equal(data.batches,undefined);
  assert.equal(data.sessions,undefined);
  assert.ok(!JSON.stringify(data).includes(batch.lease));
  const tag=library.headers.get('etag');
  const full=await get('/api/state',tag);
  assert.equal(full.status,200);
  assert.equal((await full.json()).batches[0].lease,batch.lease);
  assert.equal((await get(route,tag)).status,304);
  manager.updatePersonal(data.skills[0].id,{favorite:true});
  const updated=await get(route,tag);
  assert.equal(updated.status,200);
  assert.equal((await updated.json()).skills[0].favorite,true);
});

test('only public UI resources can be revalidated, separately from the launch document and API',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'sm-assets-'));
  const service=await startServer({home,root:path.join(home,'store'),dispatch:false,watch:false});
  t.after(async()=>{await service.close();fs.rmSync(home,{recursive:true,force:true})});
  const get=(route,tag)=>fetch(service.url+route,{headers:tag?{'If-None-Match':tag}:{}});
  const launch=await get('/');
  assert.equal(launch.headers.get('cache-control'),'no-store');
  assert.match(launch.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const script=await get('/app.js');
  const tag=script.headers.get('etag');
  assert.ok(tag);
  assert.match(script.headers.get('cache-control'),/private/);
  assert.equal(await script.text(),fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8'));
  const cached=await get('/app.js',tag);
  assert.equal(cached.status,304);
  assert.equal(await cached.text(),'');
  assert.equal((await get('/menu-order.mjs',tag)).status,200);
  for(const path of ['/package.json','/server.mjs','/src/core.mjs','/constructor','/unknown.js'])
    assert.equal((await get(path)).status,404);
  assert.equal((await get('/api/state?view=library',tag)).status,403);
});

test('HTTP enforces token, origin, method allowlist and persists classification through service restart',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-http-')),root=path.join(base,'data');let server=await startServer({root,home:base,watch:false,dispatch:false});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const call=async(method,args=[],headers={})=>fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token,...headers},body:JSON.stringify({method,args})});
  assert.equal((await call('createRepo',['bad'],{'x-skillmanager-token':''})).status,403);
  assert.equal((await call('createRepo',['bad'],{Origin:'https://evil.example'})).status,403);
  assert.equal((await call('close')).status,400);
  assert.equal(await new Promise(resolve=>http.get(server.url+'/api/bootstrap',{headers:{Host:'evil.example'}},r=>{r.resume();resolve(r.statusCode)})),403);
  const source=path.join(base,'agent'),skill=path.join(source,'one');fs.mkdirSync(skill,{recursive:true});fs.writeFileSync(path.join(skill,'SKILL.md'),'---\nname: one\ndescription: Contract review\n---\nRead contracts');
  assert.equal((await call('connectAgent',['test',{sourceDirs:[source]}])).status,200);
  const batch=(await (await call('claim',['test','session'])).json()).result;
  assert.equal((await call('applyClassification',[{batchId:batch.id,lease:batch.lease,assignments:[{skillId:batch.skills[0].id,categoryPath:['Law','Contracts']}]}])).status,200);
  assert.equal(fs.realpathSync(skill),path.join(server.manager.repo('default').path,'one'));await server.close();server=await startServer({root,home:base,watch:false,dispatch:false});
  const contracts=server.manager.category(server.manager.snapshot().skills[0].categoryId);
  assert.equal(contracts.name,'Contracts');assert.equal(server.manager.category(contracts.parentId).name,'Law');
  assert.equal(server.manager.snapshot().skills.length,1);assert.equal(server.manager.snapshot().jobs[0].status,'done');
});
test('watcher discovers a new installed user skill without HTTP scan and does not requeue own moves',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-watch-')),server=await startServer({root:path.join(base,'data'),home:base,watch:true,dispatch:false});t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const source=path.join(base,'agent');fs.mkdirSync(source);const connected=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method:'connectAgent',args:['test',{sourceDirs:[source]}]})});
  assert.equal(connected.status,200,await connected.text());
  fs.mkdirSync(path.join(source,'new'));fs.writeFileSync(path.join(source,'new/SKILL.md'),'---\nname: new\ndescription: A new skill\n---\nBody');
  const deadline=Date.now()+18000;while(!server.manager.state.skills.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
  assert.equal(server.manager.state.skills.length,1);assert.equal(server.manager.state.jobs.length,1);
});

test('CLI hook output and result-file submission work against the local service without a model',async t=>{
  const {execFile}=await import('node:child_process');const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-cli-')),root=path.join(base,'data');
  const dir=path.join(base,'.codex/skills/example');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: example\ndescription: A CLI test\n---\nContent');
  const server=await startServer({root,home:base,watch:false,dispatch:false});t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const cli=path.join(import.meta.dirname,'../src/cli.mjs');
  const run=(args,input='')=>new Promise((resolve,reject)=>{const child=execFile(process.execPath,[cli,...args],{env:{...process.env,SKILLMANAGER_ROOT:root}},(err,stdout,stderr)=>err?reject(Error(stderr||err.message)):resolve(stdout));child.stdin.end(input)});
  const output=JSON.parse(await run(['hook','codex'],JSON.stringify({session_id:'test-session',hook_event_name:'SessionStart'})));assert.equal(output.hookSpecificOutput.hookEventName,'SessionStart');
  const batch=JSON.parse(output.hookSpecificOutput.additionalContext.split('\n').find(line=>line.startsWith('{"id"')));
  const file=path.join(base,'result.json');fs.writeFileSync(file,JSON.stringify({batchId:batch.id,lease:batch.lease,assignments:[{skillId:batch.skills[0].id,categoryPath:['工程','测试']}]}));
  assert.equal(JSON.parse(await run(['apply',file])).count,1);assert.equal(fs.realpathSync(dir),path.join(server.manager.repo('default').path,'example'));
  const target=server.manager.category(server.manager.state.skills[0].categoryId);
  assert.equal(target.name,'测试');assert.equal(server.manager.category(target.parentId).name,'工程');
  assert.equal(await run(['hook','codex'],JSON.stringify({session_id:'test-session',hook_event_name:'UserPromptSubmit'})),'');
  const skill=server.manager.state.skills[0];server.manager.editSkill(skill.id,'---\nname: example\ndescription: Edited through manager\n---\nUpdated');assert.ok(fs.readFileSync(path.join(dir,'SKILL.md'),'utf8').includes('Updated'));
  assert.throws(()=>server.manager.editSkill(skill.id,'not valid YAML'),/YAML/);assert.ok(fs.readFileSync(path.join(dir,'SKILL.md'),'utf8').includes('Updated'));
});
test('disabled discovery is respected by hooks and resuming classification redelivers cancelled work',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'sm-prefs-')),source=path.join(base,'.codex/skills');fs.mkdirSync(source,{recursive:true});let deliveries=0;
 const server=await startServer({root:path.join(base,'data'),home:base,watch:false,runner:async({signal})=>{deliveries++;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))}});
 t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
 const call=async(method,args=[])=>{const r=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method,args})});assert.equal(r.status,200,await r.clone().text());return (await r.json()).result};
 await call('connectAgent',['codex',{sourceDirs:[source]}]);await call('updatePreferences',[{autoDiscover:false}]);
 const dir=path.join(source,'new');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: new\ndescription: test\n---\nbody');
 assert.equal(await call('hook',['codex','s']),null);assert.equal(server.manager.state.skills.length,0);
 await call('scan');assert.equal(deliveries,1);assert.equal(await call('claim',['codex','s']),null);
 await call('updatePreferences',[{autoClassify:false}]);await call('updatePreferences',[{autoClassify:true}]);assert.equal(deliveries,2);
});

test('repair API previews changes and clears scan failure only after explicit repair',async t=>{
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-http-repair-'))),source=path.join(base,'agent'),external=path.join(base,'external');
 for(const dir of [path.join(source,'one'),external]){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: one\ndescription: test\n---\nbody')}
 const server=await startServer({root:path.join(base,'data'),home:base,watch:false,dispatch:false});t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
 const call=async(method,args)=>fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
 await call('connectAgent',['test',{sourceDirs:[source]}]);const ref=server.manager.state.refs[0];fs.unlinkSync(ref.path);fs.symlinkSync(external,ref.path);
 const scan=await call('scan',[]);
 assert.equal(scan.status,200);
 const {summary}= (await scan.json()).result;
 assert.equal(summary.error,1);
 assert.match(summary.changes[0].reason,/引用.*替换/);
 assert.ok(server.manager.repo('default').scanError);
 const preview=(await (await call('previewReferenceRepair',[{repoId:'default'}])).json()).result;
 assert.equal(fs.readlinkSync(ref.path),external);const response=await call('repairReferences',[{previewId:preview.id,paths:[ref.path]}]);assert.equal(response.status,200,await response.clone().text());assert.equal((await response.json()).result.scanError,null);
 const state=await (await fetch(server.url+'/api/state',{headers:{'x-skillmanager-token':server.token}})).json();assert.equal(state.scanError,null);assert.equal(state.referenceIssues.length,0);assert.equal(state.importIssues.length,0);assert.equal(state.repos[0].scanError,undefined);assert.ok(state.runtime.cli.endsWith('/src/cli.mjs'));
});

test('private health probe and conditional library refresh', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'sm-conditional-'));
  const server = await startServer({root, home:root, watch:false});
  t.after(async () => {await server.close(); fs.rmSync(root,{recursive:true,force:true});});
  const headers = {'x-skillmanager-token':server.token};
  for (const route of ['bootstrap','health','state']) {
    assert.equal((await fetch(server.url+'/api/'+route)).status,403);
  }
  const health = await fetch(server.url+'/api/health',{headers});
  assert.equal(health.headers.get('x-skillmanager-version'),version);
  assert.deepEqual(await health.json(),{ready:true});
  const get = options => fetch(server.url+'/api/state',{headers:{...headers,...options}});
  const first = await get();
  const tag = first.headers.get('etag');
  assert.ok(tag);
  await first.json();
  let snapshots = 0;
  const snapshot = server.manager.publicState.bind(server.manager);
  server.manager.publicState = () => {snapshots++;return snapshot();};
  const conditional = {'If-None-Match':tag};
  const same = await get(conditional);
  assert.equal(same.status,304);
  assert.equal(await same.text(),'');
  assert.equal(snapshots,0);
  server.manager.createRepo('研究');
  const changed = await get(conditional);
  assert.equal(changed.status,200);
  assert.notEqual(changed.headers.get('etag'),tag);
  assert.ok((await changed.json()).repos.some(r=>r.name==='研究'));
});
