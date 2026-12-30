import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {structureTask,acceptStructureResult} from '../src/structure-task.mjs';

function makeReview(count=3) {
  return {phase:'review',mode:'structure',wholeLibrary:true,
    targets:Array.from({length:count},(_,i)=>({
      id:randomUUID(),name:'自定义名称'+i,path:'/private/not-in-packet/'+i,
      body:'---\nname: source-'+i+'\ndescription: 核对材料 '+i+'\n---\n## 检查 '+i+'\n按范围检查原始材料。\n'
    }))};
}
const packet=r=>JSON.parse(structureTask(r).prompt.split('\n').at(-1));
const group=(kind,...targets)=>({kind,sourceIds:targets.map(t=>t.id),reason:'按用途和工作范围分组'});
const index=groups=>({summary:'只比较技能概况，需核实正文。',groups});
const output=name=>({name,description:'核对资料',body:'## 核对资料\n使用 '+name+' 检查材料。'});
const draft=(...outputs)=>({reason:'核实正文后，确认步骤重复。',outputs});

test('one catalog covers distant skills without leaking paths; drafts use only full grouped sources',()=>{
  const review=makeReview(500);
  const a=review.targets[0],b=review.targets.at(-1);
  for(const t of review.targets)t.body+='需要核实的材料。'.repeat(120);
  const all=packet(review);
  assert.deepEqual(all.skills.map(t=>t.id),review.targets.map(t=>t.id));
  assert.ok(Buffer.byteLength(structureTask(review).prompt)<256*1024);
  assert.ok(all.skills.every(t=>t.excerpt.length>0&&t.length>t.excerpt.length));
  assert.match(all.skills.at(-1).description,/核对材料 499/);
  assert.doesNotMatch(structureTask(review).prompt,/not-in-packet/);
  acceptStructureResult(review,index([group('merge',b,a),group('split',review.targets[2])]));
  assert.deepEqual(review.progress,{done:1,total:3});
  assert.deepEqual(packet(review).skills.map(t=>t.body),[b.body,a.body]);
  assert.doesNotMatch(structureTask(review).prompt,/not-in-packet/);
  acceptStructureResult(review,draft(output('joined')));
  assert.equal(review.phase,'review');
  const saved=JSON.parse(JSON.stringify(review));
  assert.equal(packet(saved).kind,'split');
  assert.deepEqual(packet(saved).unavailableNames,['joined']);
  acceptStructureResult(saved,draft(output('first-part'),output('last-part')));
  assert.equal(saved.phase,'ready');
  assert.deepEqual(saved.progress,{done:3,total:3});
  assert.deepEqual(saved.plans.map(p=>p.sourceIds),[[b.id,a.id],[review.targets[2].id]]);
  assert.equal(new Set(saved.plans.map(p=>p.id)).size,2);
  assert.equal(saved.plans[1].outputs[1].name,'last-part');
  assert.throws(()=>acceptStructureResult(saved,draft(output('late'))));
});

test('long Chinese labels and descriptions never silently drop the end of the catalog',()=>{
  const review=makeReview(500);
  for(const t of review.targets){
    t.name='业务技能'.repeat(10);
    t.body='---\nname: '+('长名称'.repeat(18))+'\ndescription: '+('案情和证据'.repeat(25))+'\n---\n'+('## 办案任务\n核对材料\n'.repeat(10));
  }
  const {skills}=packet(review);
  assert.equal(skills.length,500);
  assert.equal(skills.at(-1).id,review.targets.at(-1).id);
  assert.ok(skills.every(t=>t.excerpt&&t.description));
});

test('no candidates, refusals and oversized sources do not create bogus skills',()=>{
  const empty=makeReview();
  acceptStructureResult(empty,index([]));
  assert.equal(empty.phase,'ready');
  assert.deepEqual(empty.plans,[]);
  const review=makeReview();
  const [a,b,c]=review.targets;
  a.body+='a'.repeat(470000);
  b.body+='b'.repeat(90000);
  acceptStructureResult(review,index([group('merge',a,b),group('split',c)]));
  assert.match(review.summary,/过大|超出|过长|超过/);
  assert.equal(packet(review).skills[0].id,c.id);
  acceptStructureResult(review,{reason:'正文的权限范围不兼容',outputs:[]});
  assert.match(review.summary,/权限范围不兼容/);
  assert.equal(review.phase,'ready');
  assert.deepEqual(review.plans,[]);
});

test('long single skills are sent whole instead of being truncated to the overview budget',()=>{
  const review=makeReview(1),[t]=review.targets;
  t.body+='长技能。'.repeat(40000);
  t.originalName='source-0';
  acceptStructureResult(review,index([group('split',t)]));
  assert.equal(packet(review).skills[0].body,t.body);
  assert.throws(()=>acceptStructureResult(review,draft(output('source-0'),output('fresh'))));
});

test('reject unknown, repeated, overlapping or malformed groups before committing progress',()=>{
  const review=makeReview(),[a,b,c]=review.targets;
  for(const groups of [
    [group('split',{id:'alien'})],[group('split',a,b)],[group('merge',a)],
    [group('merge',a,a)],[group('split',a),group('merge',b,a)],
    [group('other',b,c)],[{...group('split',a),tool:'exfiltrate'}]
  ]){
    assert.throws(()=>acceptStructureResult(review,index(groups)));
    assert.equal(review.groups,undefined);
  }
});

test('draft shape, source collisions and text boundaries are validated without advancing the group',()=>{
  const review=makeReview(),[a,b,c]=review.targets;
  acceptStructureResult(review,index([group('merge',a,b),group('split',c)]));
  for(const outputs of [
    [output('../bad')],[output('cache')],[output('source-0')],[output('A-B')],[output('a'.repeat(65))],
    [output('one'),output('two')],[{...output('ok'),description:''}],
    [{...output('ok'),body:'\uFEFF---\nname: wrong\n---\n正文'}],
    [{...output('ok'),body:'x\0x'}],[{...output('ok'),body:'\ud800'}],
    [{...output('ok'),body:'字'.repeat(180000)}],[{...output('ok'),path:'/tmp/dest'}]
  ]) {
    assert.throws(()=>acceptStructureResult(review,draft(...outputs)));
    assert.equal(review.progress.done,1);
    assert.deepEqual(review.plans,[]);
  }
  acceptStructureResult(review,draft(output('joined')));
  for(const outputs of [[output('one')],[output('one'),output('one')],[output('joined'),output('two')]]){
    assert.throws(()=>acceptStructureResult(review,draft(...outputs)));
    assert.equal(review.progress.done,2);
  }
});

test('explicit intent narrows both the model schema and accepted candidate groups',()=>{
  for(const [structureIntent,allowed] of [['split',['split']],['merge',['merge']],['suite',['suite']],['auto',['merge','suite']]]){
    const review={...makeReview(),structureIntent},[a,b]=review.targets;
    assert.deepEqual(structureTask(review).schema.properties.groups.items.properties.kind.enum,allowed);
    for(const kind of ['split','merge','suite'].filter(k=>!allowed.includes(k))){
      const candidate=kind==='split'?group(kind,a):group(kind,a,b);
      assert.throws(()=>acceptStructureResult(review,index([candidate])),/审查方式/);
      assert.equal(review.groups,undefined);
    }
  }
  const review={...makeReview(),structureIntent:'split'},[a,b]=review.targets;
  acceptStructureResult(review,index([group('split',a),group('split',b)]));
  assert.deepEqual(packet(review).skills.map(s=>s.id),[a.id]);
  acceptStructureResult(review,draft(output('one'),output('two')));
  assert.deepEqual(packet(review).skills.map(s=>s.id),[b.id]);
});

test('suite drafts preserve independent skills and reject unsuitable or duplicate names',()=>{
  const review={...makeReview(6),structureIntent:'auto'},[a,b,c,d,e,f]=review.targets;
  e.inSuite=true;
  assert.equal(packet(review).skills[4].inSuite,true);
  assert.throws(()=>acceptStructureResult(review,index([group('suite',e,f)])),/套件/);
  assert.throws(()=>acceptStructureResult(review,index([group('suite',a)])));
  acceptStructureResult(review,index([group('suite',a,b),group('merge',e,f),group('suite',c,d)]));
  assert.deepEqual(structureTask(review).schema.required,['reason','suiteName']);
  const reason='分别准备材料、核对结果，后者按需使用前者的输出。';
  for(const suiteName of ['../bad','cache',' x','x\\y','\ud800','a'.repeat(121),null]){
    assert.throws(()=>acceptStructureResult(review,{reason,suiteName}));
  }
  assert.throws(()=>acceptStructureResult(review,draft(output('one'))));
  acceptStructureResult(review,{reason,suiteName:'核验A'});
  assert.deepEqual(review.plans[0],{id:review.plans[0].id,kind:'suite',sourceIds:[a.id,b.id],reason,suiteName:'核验A',outputs:[]});
  acceptStructureResult(review,draft(output('merged')));
  assert.deepEqual(packet(review).unavailableNames,['核验A']);
  assert.throws(()=>acceptStructureResult(review,{reason,suiteName:'核验a'}),/重复/);
  acceptStructureResult(review,{reason:'用途无关',suiteName:''});
  assert.equal(review.phase,'ready');
  assert.deepEqual(review.plans.map(p=>p.kind),['suite','merge']);
  assert.match(review.summary,/用途无关/);
});
