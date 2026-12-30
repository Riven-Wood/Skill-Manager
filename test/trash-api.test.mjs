import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import {startServer} from '../src/server.mjs';

async function fixture(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skill-trash-api-')));
  const source=path.join(home,'skills'), root=path.join(home,'data'), moved=path.join(home,'moved');
  fs.mkdirSync(moved);
  for(const name of ['one','two']){
    const dir=path.join(source,name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: test\n---\nBody');
  }
  const start=()=>startServer({root,home,watch:false,dispatch:false});
  let server=await start();
  t.after(async()=>{await server.close();fs.rmSync(home,{force:true,recursive:true})});
  async function request(endpoint,body) {
    const headers={'x-skillmanager-token':server.token,'content-type':'application/json'};
    const response=await fetch(server.url+'/api/'+endpoint,{headers,...body&&{method:'POST',body:JSON.stringify(body)}});
    const json=await response.json();
    if (!response.ok) throw Error(json.error);
    return body?json.result:json;
  }
  const call=(method,...args)=>request('action',{method,args});
  await call('connectAgent','test',{sourceDirs:[source]});
  const ids=(await request('state')).skills.map(s=>s.id);
  const restart=async()=>{await server.close();server=await start()};
  return {call,ids,state:()=>request('state'),restart,moved,source,manager:server.manager};
}

test('trash API separates both stages, restores after restart and keeps failed system moves recoverable',async t=>{
  const {call,ids,state,restart,moved,source}=await fixture(t);
  let runs=0;
  t.mock.method(childProcess,'spawnSync',(program,paths)=>{
    assert.equal(program,'/usr/bin/trash');
    runs++;
    const file=paths[0];
    fs.renameSync(file,path.join(moved,path.basename(file)));
    return {status:paths.length===1?0:1};
  });
  await assert.rejects(call('purgeSkills',ids));
  assert.deepEqual(await call('trashSkills',ids),{count:2});
  assert.equal(runs,0);
  await restart();
  await call('scan');
  const before=await state();
  assert.equal(before.skills.length,0);
  assert.equal(before.trash.length,2);
  await assert.rejects(call('purgeSkills',ids,'extra'));
  await assert.rejects(call('purgeSkills',[...ids,'unknown']));
  assert.equal(runs,0);
  await assert.rejects(call('purgeSkills',ids),/1/);
  await restart();
  const after=await state();
  assert.equal(after.trash.length,1);
  const remaining=after.trash[0];
  assert.equal(remaining.id,ids[1]);
  assert.ok(fs.existsSync(remaining.path));
  await call('restoreSkills',[remaining.id]);
  assert.equal(fs.realpathSync(path.join(source,remaining.slug)),remaining.originalPath);
  await call('trashSkills',[remaining.id]);
  assert.deepEqual(await call('purgeSkills',[remaining.id]),{count:1});
  assert.equal((await state()).trash.length,0);
  assert.deepEqual(fs.readdirSync(moved).sort(),['one','two']);
});

test('system move rejects changes and path replacement, and recovers an interrupted handoff',async t=>{
  const {call,ids,state,restart,moved,manager}=await fixture(t);
  await call('trashSkills',ids);
  const [a,b]=(await state()).trash;
  fs.writeFileSync(path.join(a.path,'new'),'unrelated');
  const mock=t.mock.method(childProcess,'spawnSync',()=>{throw Error('unexpected move')});
  await assert.rejects(call('purgeSkills',ids));
  fs.unlinkSync(path.join(a.path,'new'));
  fs.renameSync(a.path,path.join(moved,'original'));
  fs.symlinkSync(b.path,a.path);
  await assert.rejects(call('purgeSkills',ids));
  assert.equal(mock.mock.callCount(),0);
  fs.unlinkSync(a.path);
  manager.tx(()=>{manager.state.purging=ids});
  await restart();
  assert.deepEqual((await state()).trash.map(x=>x.id),[b.id]);
  await call('restoreSkills',[b.id]);
  assert.ok(fs.existsSync(b.originalPath));
});
