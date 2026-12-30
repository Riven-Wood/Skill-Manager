import test from 'node:test';
import assert from 'node:assert/strict';
import {generateTask,parsePlan,auditTask,parseAudit} from '../src/workflow-model.mjs';

const sources=['a','b'].map(id=>({id,name:'技能 '+id,body:'# 原文 '+id+'\n第一段\n\n补充资料',purpose:'用户安排 '+id,
  condition:'条件 '+id,path:'/private/store/'+id,hash:'private-hash',attachment:'附件正文'}));
const draft={name:'材料复核',goal:'先确认来源，再按用户要求输出报告。',repoId:'private-repo',
  steps:sources.map(s=>({skillId:s.id,purpose:s.purpose,condition:s.condition}))};
function plan(mode='shallow'){
  return {mode,name:'建议名称',goal:draft.goal,summary:'先核对材料，按要求输出报告。',conflicts:[],gaps:[],
    steps:['b','a'].map(id=>({title:'核实 '+id,purpose:'核实材料',condition:'',sourceIds:[id],
      body:mode==='deep'?'# 核实\n检查来源并列出缺口。':''}))};
}

test('only selected full bodies and user instructions reach the model, with the draft in the second call',()=>{
  const built=plan('deep');
  const first=generateTask('deep',draft,sources);
  const second=auditTask(draft,sources,built);
  assert.equal(first.schema.additionalProperties,false);
  assert.equal(second.schema.properties.passed.type,'boolean');
  for(const {prompt} of [first,second]){
    assert.doesNotMatch(prompt,/private-repo|private-hash|\/private\/store|附件正文/);
    assert(prompt.includes(draft.goal));
    for(const s of sources){
      assert(prompt.includes(JSON.stringify(s.body)));
      assert(prompt.includes(s.purpose)&&prompt.includes(s.condition));
    }
  }
  assert(!first.prompt.includes('检查来源并列出缺口'));
  assert(second.prompt.includes('检查来源并列出缺口'));
  assert.throws(()=>generateTask('deep',draft,[{...sources[0],body:'资'.repeat(512000)},sources[1]]),/过长|过大/);
  assert.throws(()=>auditTask(draft,sources,{...built,summary:'资'.repeat(512000)}),/过长|过大/);
});

test('shallow workflow may reorder references but cannot omit, repeat, replace or rewrite them',()=>{
  const input=plan();
  const parse=data=>parsePlan('shallow',draft,sources,data);
  const result=parse(input);
  assert.equal(result.name,draft.name);
  assert.deepEqual(result.steps.map(s=>s.sourceIds),[['b'],['a']]);
  assert.equal(parsePlan('shallow',{...draft,name:''},sources,input).name,'建议名称');
  for(const step of [{body:'擅自改写'},{sourceIds:['c']},{sourceIds:['a']},{sourceIds:['a','b']},{sourceIds:[]}]){
    assert.throws(()=>parse({...input,steps:[{...input.steps[0],...step},input.steps[1]]}));
  }
  assert.throws(()=>parse({...input,steps:input.steps.slice(1)}));
});

test('deep workflow can merge and split sources but every module needs a local, standalone body and provenance',()=>{
  const input=plan('deep');
  const parse=steps=>parsePlan('deep',draft,sources,{...input,steps});
  const [first,second]=input.steps;
  const combined={...first,sourceIds:['a','b'],body:'查看 [核对说明](references/check.md)。'};
  assert.equal(parse([combined]).steps.length,1);
  assert.equal(parse([combined,second]).steps.length,2);
  for(const patch of [{body:''},{body:'---\nname: hack\n---\n测试'},{body:'../../../b/SKILL.md'},
    {body:'参考 /private/store/a/SKILL.md'},{sourceIds:['a','a','b']},{sourceIds:['c','a','b']},{sourceIds:[]}]){
    assert.throws(()=>parse([{...combined,...patch}]));
  }
  assert.throws(()=>parse([first]));
  assert.throws(()=>parse(Array(51).fill(combined)));
});

test('malformed replies and inconsistent audit verdicts are not accepted',()=>{
  const input=plan();
  for(const patch of [{mode:'deep'},{additional:true},{summary:null},{conflicts:[{}]},{gaps:['']},
    {goal:'\u0000'},{name:'../替换'},{steps:[null]},{steps:[]},{steps:[{...input.steps[0],purpose:'文'.repeat(501)},input.steps[1]]}]){
    assert.throws(()=>parsePlan('shallow',{...draft,name:''},sources,{...input,...patch}));
  }
  const verdict={passed:true,summary:'未发现实质遗漏',issues:[]};
  assert.deepEqual(parseAudit(verdict),verdict);
  const failed={passed:false,summary:'存在限制条件丢失',issues:['新稿第二步删除了复核环节。']};
  assert.deepEqual(parseAudit(failed),failed);
  for(const patch of [{passed:'true'},{passed:false},{issues:['仍有实质遗漏']},{summary:''},{unsafe:true},{issues:[false]}])
    assert.throws(()=>parseAudit({...verdict,...patch}));
});

test('generation can only choose submitted IDs and cannot draft bodies in shallow mode',()=>{
  const schema=generateTask('shallow',draft,sources).schema;
  assert.deepEqual(schema.properties.mode.enum,['shallow']);
  const step=schema.properties.steps.items.properties;
  assert.deepEqual(step.sourceIds.items.enum,['a','b']);
  assert.deepEqual(step.body.enum,['']);
  const deep=generateTask('deep',draft,sources.slice(0,1)).schema;
  assert.deepEqual(deep.properties.steps.items.properties.sourceIds.items.enum,['a']);
  assert.equal(deep.properties.steps.items.properties.body.enum,undefined);
  assert.deepEqual(step.sourceIds.items.enum,['a','b']);
  assert.throws(()=>generateTask('invalid',draft,sources));
});
