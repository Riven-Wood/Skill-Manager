import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';

test('HTTP repository creation cannot expose the internal repository ID path argument',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-integration-review-'));
  const server=await startServer({root:path.join(base,'data'),home:base,watch:false,dispatch:false});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const response=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method:'createRepo',args:['Escape','../../outside']})});
  assert.equal(response.status,400);
  assert.equal(fs.existsSync(path.join(base,'outside')),false);
});

test('manual move endpoint cannot be downgraded to an automatic move by an extra argument',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-integration-review-'));
  const server=await startServer({root:path.join(base,'data'),home:base,watch:false,dispatch:false});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const source=path.join(base,'source'),skill=path.join(source,'test');fs.mkdirSync(skill,{recursive:true});fs.writeFileSync(path.join(skill,'SKILL.md'),'---\nname: test\ndescription: sample\n---\nBody');
  server.manager.connectAgent('test',{sourceDirs:[source]});
  const category=server.manager.createCategory({repoId:server.manager.defaultRepoId,name:'Manual'}),id=server.manager.state.skills[0].id;
  const response=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method:'moveSkill',args:[id,category.id,false]})});
  assert.ok(response.status===400||server.manager.state.skills[0].manual===true);
});

async function until(predicate) {
  const deadline=Date.now()+5000;
  while(!predicate()) {
    assert.ok(Date.now()<deadline,'后台任务未按时完成');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

test('only an enrolled Codex processes pending work, outside hook sessions, and failed work retries once',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-hook-'));
  let attempts=0;
  const runner=async({prompt})=>{
    if(++attempts===1)throw Error('模拟登录失效');
    const {skills}=JSON.parse(prompt.split('\n').at(-1));
    return {data:{assignments:skills.map(s=>({skillId:s.id,categoryPath:['测试'],categoryId:''}))}};
  };
  const server=await startServer({root:path.join(base,'data'),home:base,watch:false,runner});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const dir=path.join(base,'.codex/skills/first');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: first\ndescription: Sample\n---\nBody');
  const call=async(method,args=[])=>{
    const r=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
    const json=await r.json();assert.equal(r.status,200,json.error);return json.result;
  };
  assert.equal(await call('hook',['codex','foreground']),null);
  assert.equal(server.manager.state.agents.length,0);
  await call('connectAgent',['codex',{sourceDirs:[path.dirname(dir)]}]);
  await until(()=>server.manager.state.jobs[0]?.status==='failed');
  assert.match(server.manager.state.jobs[0].error,/登录/);
  assert.equal(await call('hook',['codex','foreground']),null);
  assert.equal(attempts,1);
  await call('retry',['default']);
  await until(()=>server.manager.state.jobs[0]?.status==='done');
  await call('scan');
  assert.equal(attempts,2);
  assert.deepEqual(server.manager.state.sessions,[]);
  assert.equal(fs.realpathSync(dir),path.join(server.manager.repo('default').path,'first'));
  assert.equal(server.manager.category(server.manager.state.skills[0].categoryId).name,'测试');
});

test('active sessions cannot route jobs to an agent bound to another repository',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-active-'));
  let calls=0;
  const server=await startServer({root:path.join(base,'data'),home:base,watch:false,runner:async()=>{calls++;throw Error('unexpected runner')}});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const m=server.manager;
  m.connectAgent('codex',{repoId:m.createRepo('Private').id,sourceDirs:[path.join(base,'a')]});
  const source=path.join(base,'z');
  m.connectAgent('zcode',{sourceDirs:[source]});
  m.tx(()=>{m.state.sessions=[{agentId:'codex',sessionId:'old',updatedAt:Date.now()-1000},{agentId:'zcode',sessionId:'current',updatedAt:Date.now()}]});
  fs.mkdirSync(path.join(source,'new'));fs.writeFileSync(path.join(source,'new/SKILL.md'),'---\nname: new\ndescription: sample\n---\n');
  const call=async(method,args=[])=>fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
  await call('scan');
  const response=await call('review',[{op:'create',mode:'regular',skillIds:[m.state.skills[0].id]}]);
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/Codex/);
  assert.equal(m.state.jobs[0].status,'pending');
  assert.equal(calls,0);
});
