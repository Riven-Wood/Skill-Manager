import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {createWorkflowIntegration} from '../src/workflow-integration.mjs';
import {workflowAction} from '../src/workflows.mjs';

function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-integrate-')));
  const m=new Manager({root:home+'/data',home}),repoId='default',dir=m.repo(repoId).path+'/input';
  fs.mkdirSync(dir);
  const file=dir+'/SKILL.md';
  fs.writeFileSync(file,'\ufeff---\nname: input\ndescription: 说明\n---\n核对内容');
  m.scan();
  const skill=m.state.skills[0];
  const agent={id:'codex',available:true,repoId,enrollment:'bound'};
  const generated={mode:'deep',name:'建议工作流',goal:'交付报告',summary:'按先后顺序执行',conflicts:[],gaps:[],
    steps:[{sourceIds:[skill.id],title:'复核',purpose:'分析',condition:'有材料',body:'先核对内容再交付。'}]};
  const audit={passed:true,issues:[],summary:'条件保留'};
  const calls=[];
  const client=createWorkflowIntegration({manager:m,write:fn=>fn(),background:{state:()=>({agents:[agent]})},
    runner:async({prompt})=>{
      const input=JSON.parse(prompt.split('\n').at(-1));
      calls.push(input);
      return {data:input.plan?audit:generated};
    }});
  t.after(()=>{client.stop();m.close();fs.rmSync(home,{recursive:true,force:true})});
  const requestId=randomUUID();
  const draft={goal:'交付报告',name:'',repoId,steps:[{skillId:skill.id,purpose:'',condition:'有材料'}]};
  const start=(overrides={})=>client.handle({op:'start',mode:'deep',confirmed:true,requestId,draft,...overrides});
  const accept=(overrides={})=>client.handle({op:'accept',requestId,...overrides});
  return {m,file,agent,skill,generated,audit,calls,start,accept};
}

test('confirmation, current enrollment and source eligibility precede submission',async t=>{
  const {start,calls,agent,skill}=setup(t);
  await assert.rejects(start({confirmed:false}),/确认/);
  agent.available=false;agent.reason='不可用';
  await assert.rejects(start(),/不可用/);
  agent.available=true;skill.codexStatus='disabled';
  await assert.rejects(start(),/停用/);
  assert.equal(calls.length,0);
});
test('proposal alone does not write, acceptance checks the real source, not client claims',async t=>{
  const {m,start,accept,calls,file}=setup(t);
  const result=await start();
  assert.equal(calls.length,2);
  assert.equal(result.review.passed,true);
  assert.equal(m.state.workflows?.length||0,0);
  fs.appendFileSync(file,'补充');
  await assert.rejects(accept({review:{passed:true}}),/变化/);
  assert(!fs.existsSync(m.root+'/workflows'));
});
test('audit refusal and changed Codex binding each block publication',async t=>{
  const {start,accept,audit,agent}=setup(t);
  audit.passed=false;audit.issues=['遗漏'];
  await start();
  await assert.rejects(accept({review:{passed:true}}),/未通过/);
  const other=setup(t);
  await other.start();other.agent.enrollment='new';
  await assert.rejects(other.accept(),/关联已变化/);
});
test('only the verified proposal can be saved, once, under the confirmed name',async t=>{
  const {m,start,accept,skill}=setup(t);
  await start();
  const record=await accept({name:'成品',plan:{steps:[]},path:'/foreign'});
  assert.equal(record.steps.length,1);
  assert(record.path.endsWith('/workflows/default/成品'));
  await assert.rejects(accept(),/过期/);
  m.trashSkills([skill.id]);
  m.reloadCommittedState();
  const run=op=>workflowAction(m,{op,repoId:record.repoId,id:record.id,revision:1});
  assert.match(run('read').modules[0].document,/先核对内容/);
  assert(run('copy').text.includes(record.path));
  assert.throws(()=>run('save'),/不能直接覆盖/);
  assert(run('remove').removed);
});
test('shallow acceptance returns an editable draft with no disk or library changes',async t=>{
  const {m,start,accept,skill,calls,generated}=setup(t);
  generated.mode='shallow';generated.steps[0].body='';
  await start({mode:'shallow'});
  const draft=await accept();
  assert.deepEqual(draft.steps,[{skillId:skill.id,purpose:'分析',condition:'有材料'}]);
  assert.equal(calls.length,1);
  assert(!fs.existsSync(m.root+'/workflows'));
  assert.equal(m.state.workflows?.length||0,0);
});
