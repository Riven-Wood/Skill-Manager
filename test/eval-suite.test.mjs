import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewTask} from '../src/agent-tasks.mjs';
import {
  startExperiment, pendingRuns, recordRun, recordJudgment, retryCases,
  failCase, failedSuite, evaluationDetail, evaluationProgress, remainingEvaluationCalls
} from '../src/review-eval.mjs';

const conditions=name=>({name,task:'要求'+name,material:'材料'+name,rubric:'规则'+name,standard:'标准'+name});
function suite(names,edit=true) {
  const targets=[{id:'x',body:'源文件'}];
  const review={mode:'deep',phase:'select',cases:names.map(conditions),targets,auditSession:'audit'};
  startExperiment(review,edit?[{id:'x',body:'候选文件'}]:targets);
  return review;
}

const last=packet=>JSON.parse(packet.split('\n').at(-1));
function sample(review,changes={}) {
  const {prompt,runId,caseIndex,model}=reviewTask(review);
  const {任务,材料,技能正文}=last(prompt);
  const {name}=review.cases[caseIndex];
  assert.equal(任务,'要求'+name);
  assert.equal(材料,'材料'+name);
  assert.doesNotMatch(prompt,/规则|标准/);
  if(evaluationProgress(review).done)assert.equal(model,'writer');
  const output=name+'-'+(!技能正文?'m':技能正文[0]==='源文件'?'o':'e');
  recordRun(review,{id:runId,model:'writer',session:runId,output,evidence:'独立记录',leak:false,...changes},true);
}

function grade(review,score={m:76,o:80,e:82},unpassed) {
  const {prompt,caseIndex}=reviewTask(review);
  const {name}=review.cases[caseIndex];
  assert.ok(prompt.includes('标准'+name)&&prompt.includes('材料'+name)&&prompt.includes('规则'+name));
  assert.doesNotMatch(prompt,/源文件|候选文件|writer|独立记录/);
  const scores=last(prompt).map(({id,output})=>{
    assert.equal(output[0],name);
    const key=output.at(-1);
    return {id,pass:key!==unpassed,score:score[key],reason:'依据'+output};
  });
  recordJudgment(review,{model:'judge',session:'judge'+name,scores});
}

test('a failed task yields to later tasks, then resumes only missing samples and grades across restarts',()=>{
  let r=suite(['甲','乙','丙']);
  assert.equal(remainingEvaluationCalls(r),30);
  sample(r);
  const before=pendingRuns(r);
  assert.equal(failCase(r,Error('执行中断')),true);
  assert.equal(reviewTask(r).caseIndex,1);
  while(r.phase==='run') sample(r);
  const blind=reviewTask(r).prompt;
  assert.equal(failCase(r,Error('盲评中断')),true);
  while(r.phase==='run') sample(r);
  grade(r);
  assert.equal(failedSuite(r),true);
  assert.equal(remainingEvaluationCalls(r),10);
  assert.deepEqual(evaluationProgress(r),{done:19,total:27});
  const {cases,totals}=evaluationDetail(r);
  assert.deepEqual(totals.incomplete,[0,1]);
  assert.match(cases[0].error,/执行中断/);
  assert.ok(!JSON.stringify(cases).includes('甲-'));
  assert.equal(cases[2].result.groups[1].median,82);
  r=JSON.parse(JSON.stringify(r));
  retryCases(r);
  assert.deepEqual(pendingRuns(r),before);
  while(r.phase==='run') sample(r);
  grade(r);
  assert.equal(reviewTask(r).prompt,blind);
  grade(r);
  assert.equal(remainingEvaluationCalls(r),0);
  assert.equal(r.phase,'ready');
  assert.equal(evaluationDetail(r).totals.edited.improved,3);
  assert.deepEqual(evaluationDetail(r).cases[2],cases[2]);
});

test('separate comparison directions, passing requirements, contaminated and incomplete tasks',()=>{
  const r=suite(['甲','乙','丙','丁','戊','己']);
  for(const [i,score] of [
    {m:82,o:80,e:82},{m:78,o:80,e:78},{m:79,o:80,e:81},
    {m:50,o:80,e:95},{m:80,o:78,e:83}
  ].entries()){
    while(r.phase==='run')sample(r,{leak:i===3});
    grade(r,score,i===4?'e':undefined);
  }
  assert.equal(failCase(r,Error('最后一项中断')),false);
  const {totals,cases}=evaluationDetail(r);
  assert.deepEqual(totals.edited,{improved:1,regressed:1,undecided:3});
  assert.deepEqual(totals.original,{improved:1,regressed:2,undecided:2});
  assert.deepEqual(totals.hardFailures,[4]);
  assert.deepEqual(totals.incomplete,[5]);
  assert.deepEqual(totals.isolation,[3]);
  for(const {result} of cases.slice(0,5))for(const group of result.groups)for(const s of group.samples){
    assert.equal(s.reason,'依据'+s.output);
    assert.ok(s.label&&s.session);
  }
});

test('cross-task, audit and judge session reuse are rejected, changed materials cannot reuse old runs',()=>{
  const r=suite(['甲','乙'],false);
  assert.equal(remainingEvaluationCalls(r),14);
  assert.throws(()=>sample(r,{session:'audit'}),/会话/);
  r.callRecords=[{session:'failed-1',status:'failed'}];
  assert.throws(()=>sample(r,{session:'failed-1'}),/会话/);
  const id=pendingRuns(r)[0];
  while(r.phase==='run') sample(r);
  grade(r);
  assert.throws(()=>sample(r,{session:id}),/会话/);
  assert.throws(()=>sample(r,{session:'judge甲'}),/会话/);
  sample(r);
  failCase(r,Error('中断'));
  for(const key of ['material','rubric','standard','task']){
    const changed=structuredClone(r);
    changed.cases[1][key]+='变化';
    assert.throws(()=>retryCases(changed),/变化/);
  }
  retryCases(r);
  while(r.phase==='run')sample(r);
  grade(r);
  assert.equal(evaluationDetail(r).totals.edited,null);
  const edited=suite(['甲']);
  sample(edited);
  failCase(edited,Error('中断'));
  edited.experiment.edited[0]='另一个版本';
  assert.throws(()=>retryCases(edited),/变化/);
});
