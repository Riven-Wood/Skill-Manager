import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Manager} from '../src/core.mjs';
import {startServer} from '../src/server.mjs';

function temporary(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-rename-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  return {home,root:path.join(home,'data')};
}

test('renaming default and linked repositories keeps physical files, bindings, trash and categories intact after restart',t=>{
  const options=temporary(t);
  let m=new Manager(options);
  t.after(()=>m.close());
  const source=path.join(options.home,'skills');
  for(const name of ['alpha','beta']){
    const dir=path.join(source,'法律',name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: test\n---\nBody`);
  }
  m.connectAgent('one',{sourceDirs:[source]});
  const agent=m.connectAgent('two',{sourceDirs:[path.join(options.home,'other')],independentRepoName:'乙',unifyWith:['default']});
  m.trashSkills([m.state.skills[0].id]);
  const before=m.snapshot();
  const files=[...before.skills,...before.trash].map(x=>path.join(x.path,'SKILL.md')).concat(before.refs.map(r=>r.path));
  const fingerprints=()=>files.map(p=>[fs.lstatSync(p).ino,fs.realpathSync(p),fs.lstatSync(p).mtimeMs]);
  const original=fingerprints();
  assert.deepEqual(m.renameRepo('default','合同组'),{...before.repos[0],name:'合同组'});
  assert.deepEqual(m.renameRepo(agent.repoId,'研究组'),{...before.repos[1],name:'研究组'});
  const changed=m.snapshot();
  assert.equal(changed.events.length,before.events.length+2);
  assert.match(changed.events[0].message,/乙.*研究组/);
  m.renameRepo('default','合同组');
  assert.deepEqual(m.snapshot(),changed);
  m.close();
  m=new Manager(options);
  assert.deepEqual(m.snapshot(),changed);
  assert.deepEqual({...changed,repos:before.repos,events:before.events,lastTx:before.lastTx},before);
  assert.deepEqual(fingerprints(),original);
});

test('creation, independent connection and renaming reject invalid or duplicate repository names without side effects',t=>{
  const options=temporary(t),m=new Manager(options);
  t.after(()=>m.close());
  m.createRepo('合同');
  const old=m.snapshot(),source=path.join(options.home,'skills');
  assert.throws(()=>m.renameRepo('unknown','新名称'),/仓库不存在/);
  for(const name of [undefined,1,null,'','  ','过长'.repeat(61),'a/b',' 甲','.文件','合同']){
    const reason=name==='合同'?/仓库名称已存在/:/仓库名称/;
    assert.throws(()=>m.renameRepo('default',name),reason);
    assert.throws(()=>m.createRepo(name),reason);
    if(name!==undefined)assert.throws(()=>m.connectAgent('test',{sourceDirs:[source],independentRepoName:name}),reason);
  }
  assert.deepEqual(m.snapshot(),old);
  assert.ok(!fs.existsSync(source));
});

test('authenticated rename refreshes the state, with no update for malformed or unauthenticated requests',async t=>{
  const server=await startServer({...temporary(t),watch:false,dispatch:false});
  t.after(()=>server.close());
  const headers={'x-skillmanager-token':server.token,'content-type':'application/json'};
  const post=(args,auth=headers)=>fetch(server.url+'/api/action',{method:'POST',headers:auth,body:JSON.stringify({method:'renameRepo',args})});
  const get=()=>fetch(server.url+'/api/state',{headers});
  const before=await get();
  assert.equal((await post(['default','不应保存'],{})).status,403);
  assert.equal((await post(['default'])).status,400);
  assert.equal((await post(['default','错误','额外参数'])).status,400);
  assert.equal((await get()).headers.get('etag'),before.headers.get('etag'));
  const response=await post(['default','常用技能']);
  assert.equal(response.status,200);
  assert.equal((await response.json()).result.name,'常用技能');
  const current=await get();
  assert.notEqual(current.headers.get('etag'),before.headers.get('etag'));
  assert.equal((await current.json()).repos[0].name,'常用技能');
});
