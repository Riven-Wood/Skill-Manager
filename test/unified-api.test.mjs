import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {startServer} from '../src/server.mjs';
import {createLibrary} from '../web/library.mjs';

test('unified view, Codex inventory and quick panel share only selected libraries, and unlink after restart',async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-selected-')));
  const root=path.join(home,'data');
  const dirs=['codex','beta','third'].map(id=>path.join(home,id));
  const inventory=async()=>({skills:fs.readdirSync(dirs[0]).map(name=>({name,path:path.join(dirs[0],name,'SKILL.md'),description:name,enabled:true,scope:'user'})),errors:[]});
  const start=()=>startServer({root,home,watch:false,dispatch:false,inventory});
  let server=await start();
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  async function call(method,...args){
    const response=await fetch(server.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':server.token,'content-type':'application/json'},body:JSON.stringify({method,args})});
    const {error,result}=await response.json();
    if(!response.ok)throw Error(error);
    return result;
  }
  const ids=[];
  for(const [n,dir] of dirs.entries()){
    const name=path.basename(dir);
    fs.mkdirSync(path.join(dir,name),{recursive:true});
    fs.writeFileSync(path.join(dir,name,'SKILL.md'),'---\nname: '+name+'\ndescription: skill\n---\n'+name);
    const options={sourceDirs:[dir],name};
    if(n)options.independentRepoName=name;
    ids.push((await call('connectAgent',name,options)).repoId);
  }
  assert.equal(new Set(ids).size,3);
  const selected=ids.slice(0,2);
  await assert.rejects(call('setUnifiedRepos',[ids[1]]));
  assert.deepEqual((await call('setUnifiedRepos',selected)).repoIds,selected);
  const snapshot=()=>server.manager.snapshot();
  const names=(repo,agent='')=>createLibrary(snapshot(),repo,agent).items.map(s=>s.name).sort();
  assert.deepEqual(names('unified'),['beta','codex']);
  assert.deepEqual(names(ids[1]),['beta']);
  assert.deepEqual(names(ids[0],'codex'),['beta','codex']);
  assert.deepEqual(names(ids[1],'beta'),['beta','codex']);
  assert.deepEqual(names(ids[2],'third'),['third']);
  const quick=await (await fetch(server.url+'/api/state?view=quick',{headers:{'x-skillmanager-token':server.token}})).json();
  assert.deepEqual(quick.agents.map(a=>a.id).sort(),['beta','codex','third']);
  for(const agent of quick.agents){
    const panel=createLibrary(quick,agent.repoId,agent.id,true);
    assert.deepEqual(panel.items.map(s=>s.name).sort(),names(agent.repoId,agent.id));
  }
  const fromOther=snapshot().skills.find(s=>s.name==='beta');
  assert.equal(fromOther.codexStatus,'enabled');
  assert.equal(snapshot().catalog.items.length,0);
  assert.deepEqual(fs.readdirSync(dirs[2]),['third']);
  await server.close();server=await start();
  await call('scan');
  assert.deepEqual(names('unified'),['beta','codex']);
  const linked=snapshot().skills.filter(s=>selected.includes(s.repoId)).map(s=>s.id);
  await call('trashSkills',linked);
  assert.equal(createLibrary(snapshot(),'unified').trash.length,2);
  await call('restoreSkills',linked);
  assert.deepEqual(names('unified'),['beta','codex']);
  await call('setUnifiedRepos',[]);
  assert.deepEqual(names(ids[0],'codex'),['codex']);
  assert.deepEqual(names(ids[1],'beta'),['beta']);
  for(const dir of dirs)assert.deepEqual(fs.readdirSync(dir),[path.basename(dir)]);
});
