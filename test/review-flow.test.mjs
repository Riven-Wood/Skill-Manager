import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {startServer} from '../src/server.mjs';

const run=promisify(execFile);
const cli=fileURLToPath(new URL('../src/cli.mjs',import.meta.url));
const original='---\nname: docs\ndescription: 核对段落\n---\n'+ '第一章。\n'.repeat(2000)+'末尾要求保留原意。\n末尾要求保留原意且不扩写。\n';
const remove='末尾要求保留原意。';
async function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"审查 '回归-")));
  const root=path.join(home,'data');
  const start=()=>startServer({home,root,watch:false,dispatch:false});
  let service=await start();
  t.after(async()=>{await service.close();fs.rmSync(home,{recursive:true,force:true})});
  const dir=path.join(service.manager.repo('default').path,'docs');
  fs.mkdirSync(dir);
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,original);
  service.manager.scan();
  const skillId=service.manager.state.skills[0].id;
  const review=async input=>{
    const r=await fetch(service.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':service.token,'content-type':'application/json'},body:JSON.stringify({method:'review',args:[input]})});
    const data=await r.json();
    if(!r.ok)throw Error(data.error);
    return data.result;
  };
  const command=async(id,stage,...args)=>{
    const {stdout}=await run(process.execPath,[cli,'review',id,stage,...args],{env:{...process.env,SKILLMANAGER_ROOT:root}});
    return stdout.trim();
  };
  const put=async(id,stage,data)=>{
    const source=path.join(home,'提交.json');
    fs.writeFileSync(source,JSON.stringify(data));
    return command(id,stage,source);
  };
  const report={summary:'核对全文与附件',findings:[{skillId,kind:'edit',original:remove,replacement:'',issue:'相邻重复',reason:'保留后一项完整要求'}]};
  return {skillId,report,file,review,command,put,server:()=>service,restart:async()=>{await service.close();service=await start()}};
}

test('a full review survives restart, accepts the CLI report, applies exactly once and restores from history',async t=>{
  const {skillId,report,file,review,command,put,server,restart}=await setup(t);
  const draft=await review({op:'create',mode:'regular',skillIds:[skillId]});
  const {id}=draft;
  assert.equal(draft.prompt,undefined);
  assert.ok(!JSON.stringify(draft).includes(server().token));
  const material=await command(id,'inspect');
  assert.ok(material.includes(skillId) && material.includes(path.dirname(file)));
  assert.ok(material.includes('SKILL.md'));
  await put(id,'report',report);
  await assert.rejects(put(id,'report',report));
  assert.equal(fs.readFileSync(file,'utf8'),original);
  await restart();
  const [brief]=await review({op:'list',repoId:'default'});
  assert.equal(brief.phase,'ready');
  assert.equal(brief.targets[0].body,undefined);
  assert.ok(!JSON.stringify(server().manager.snapshot()).includes(report.summary));
  const result=await review({op:'get',id});
  assert.equal(result.findings[0].original,remove);
  const apply=()=>review({op:'apply',id,selected:[result.findings[0].id]});
  const both=await Promise.allSettled([apply(),apply()]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(fs.readFileSync(file,'utf8'),original.replace(remove,''));
  await restart();
  assert.equal((await review({op:'restore',id})).phase,'restored');
  assert.equal(fs.readFileSync(file,'utf8'),original);
  assert.equal(await review({op:'delete',id}),true);
  assert.deepEqual(await review({op:'list',repoId:'default'}),[]);
  await assert.rejects(review({op:'get',id}));
});

test('changed references and failed storage commits cannot leave a partial review or modified text',async t=>{
  const {skillId,report,file,review,server}=await setup(t);
  const {id}=await review({op:'create',mode:'regular',skillIds:[skillId]});
  const reportNow=()=>review({op:'report',id,data:report});
  await reportNow();
  const {findings}=await review({op:'get',id});
  const apply=()=>review({op:'apply',id,selected:[findings[0].id]});
  const other=path.join(path.dirname(file),'guide.md');
  fs.writeFileSync(other,'新引用');
  await assert.rejects(apply(),/附属文件/);
  fs.unlinkSync(other);
  const {db}=server().manager;
  db.exec("CREATE TRIGGER fail_review BEFORE UPDATE ON reviews BEGIN SELECT RAISE(ABORT,'storage failed'); END;");
  await assert.rejects(apply(),/storage failed/);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  assert.equal((await review({op:'get',id})).phase,'ready');
  assert.equal(db.isTransaction,false);
  db.exec('DROP TRIGGER fail_review');
  await apply();
  fs.appendFileSync(file,'后续补充');
  await assert.rejects(review({op:'restore',id}),/正文已变化/);
  assert.ok(fs.readFileSync(file,'utf8').endsWith('后续补充'));
  assert.equal((await review({op:'get',id})).phase,'applied');
});

test('deep validation through the local service keeps samples blinded until the result and resumes after restart',async t=>{
  const {skillId,report,file,review,command,put,restart}=await setup(t);
  const create={op:'create',mode:'deep',skillIds:[skillId],task:'改写测试文本',rubric:'评分要求隐去'};
  for (const change of [{task:''},{rubric:'  '},{skillIds:[]},{skillIds:[skillId,skillId]}]) await assert.rejects(review({...create,...change}));
  const {id}=await review(create);
  await put(id,'report',report);
  const {phase,findings}=await review({op:'get',id});
  assert.equal(phase,'select');
  const selected=[findings[0].id];
  const running=await review({op:'start',id,selected});
  assert.deepEqual(running.progress,{done:0,total:9});
  await assert.rejects(review({op:'apply',id,selected}));
  await assert.rejects(command(id,'blind'));
  const {ids}=JSON.parse(await command(id,'runs'));
  for(const [i,runId] of ids.entries()){
    const packet=await command(id,'packet',runId);
    assert.ok(packet.includes(create.task));
    assert.ok(!packet.includes(create.rubric));
    const output=packet.includes(remove)?'完整版产物':packet.includes('不扩写')?'精简版产物':'对照产物';
    await put(id,'submit',{id:runId,model:'model1',session:'worker'+i,leak:false,evidence:'仅供测试',output});
    if(i===2){
      await restart();
      assert.deepEqual(JSON.parse(await command(id,'runs')),{ids:ids.slice(3),model:'model1'});
    }
  }
  const judge=await review({op:'get',id});
  assert.equal(judge.phase,'judge');
  assert.equal(judge.experiment,undefined);
  const blind=await command(id,'blind');
  assert.ok(!blind.includes('model1')&&!blind.includes(remove)&&blind.includes(create.rubric));
  const answers=JSON.parse(blind.split('\n').at(-1));
  const scores=answers.map(({id,output})=>({id,score:output==='精简版产物'?90:70,pass:true,reason:'构造评分'}));
  await put(id,'grades',{scores,model:'model2',session:'reviewer'});
  const ready=await review({op:'get',id});
  assert.deepEqual(ready.result.groups.map(g=>g.median),[70,90,70]);
  assert.equal(ready.phase,'ready');
  assert.equal(fs.readFileSync(file,'utf8'),original);
  await review({op:'apply',id,selected});
  assert.ok(!fs.readFileSync(file,'utf8').includes(remove));
  await review({op:'restore',id});
  assert.equal(fs.readFileSync(file,'utf8'),original);
});

test('a cancelled job never accepts a late report',async t=>{
  const {skillId,review,report}=await setup(t);
  const {id}=await review({op:'create',mode:'regular',skillIds:[skillId]});
  await review({op:'cancel',id});
  await assert.rejects(review({op:'report',id,data:report}));
  assert.equal((await review({op:'get',id})).phase,'cancelled');
});
