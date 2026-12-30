import {createHash} from 'node:crypto';

// An older review stores its only task, experiment and result on the review itself.
export const tasks=review=>review.cases??[review];
export const active=review=>tasks(review)[review.caseIndex??0];

export function conditions(review) {
  const {groups,edited,threshold}=review.experiment;
  const hash=createHash('sha256');
  hash.update(JSON.stringify([groups,threshold,review.selected,review.targets.map(t=>[t.id,t.version,t.hash])]));
  for(const body of [...review.targets.map(t=>t.body),...edited])hash.update(String(Buffer.byteLength(body))+':').update(body);
  for(const {task,material,rubric,standard} of tasks(review))hash.update(JSON.stringify([task,material,rubric,standard]));
  return hash.digest('hex');
}

export function verifyConditions(review) {
  const saved=review.experiment?.conditions;
  if((saved||review.cases)&&saved!==conditions(review))throw Error('验证条件已变化，请重新发起验证，以免混用不同条件的样本。');
}

function progress(item) {
  if(item.result){
    const total=item.result.groups.reduce((n,g)=>n+g.total,0);
    return {done:total,total};
  }
  const runs=item.experiment?.runs;
  if(runs)return {done:runs.filter(r=>r.sample).length,total:runs.length};
}

export function evaluationProgress(review) {
  if(!review.experiment)return review.progress;
  return tasks(review).map(progress).reduce((sum,p)=>({done:sum.done+p.done,total:sum.total+p.total}),{done:0,total:0});
}

export function remainingEvaluationCalls(review) {
  if(!review.experiment)return 0;
  const {done,total}=evaluationProgress(review);
  return total-done+tasks(review).filter(c=>!c.result).length;
}

export function currentModel(review) {
  for(const item of tasks(review)){
    const model=item.result?.runModel??item.experiment?.runs?.find(r=>r.sample)?.sample.model;
    if(model)return model;
  }
  return review.experiment?.fixedModel??null;
}

export function failedSuite(review) {
  return tasks(review).some(c=>c.error)&&tasks(review).every(c=>c.result||c.error);
}

export function advance(review) {
  const items=tasks(review);
  let next=items.findIndex(c=>!c.result&&!c.error);
  const available=next!==-1;
  // Keep the first unfinished phase visible while waiting for the user's retry.
  if(!available)next=items.findIndex(c=>!c.result);
  if(next===-1){
    review.phase='ready';
    return false;
  }
  if(review.cases)review.caseIndex=next;
  review.phase=items[next].experiment.runs.some(r=>!r.sample)?'run':'judge';
  return available;
}

export function failCase(review,error) {
  active(review).error=String(error?.message||error).slice(0,500)||'任务未完成';
  return advance(review);
}

export function retryCases(review) {
  if(!review.experiment)return;
  verifyConditions(review);
  for(const c of tasks(review))delete c.error;
  advance(review);
}

function counts() {
  return {improved:0,regressed:0,undecided:0};
}

function comparison(a,b,isolated,threshold) {
  if(!isolated)return 'undecided';
  if(a.median>=b.median+threshold&&a.passed>=b.passed)return 'improved';
  if(b.median>=a.median+threshold&&b.passed>=a.passed)return 'regressed';
  return 'undecided';
}

export function classify(result,threshold=2) {
  const {groups}=result;
  const isolationIssue=groups.some(g=>g.samples.some(s=>s.leak!==false));
  const hardFailure=groups.some(g=>g.passed<g.total);
  const comparisons={
    edited:groups.length===3?comparison(groups[1],groups[0],!isolationIssue,threshold):null,
    original:comparison(groups[0],groups.at(-1),!isolationIssue,threshold)
  };
  return {...result,runModel:groups[0].samples[0].model,isolationIssue,hardFailure,comparisons};
}

export function evaluationDetail(review) {
  if(review.mode!=='deep')return {};
  const totals={edited:review.experiment?.groups.includes('edited')?counts():null,original:counts(),incomplete:[],hardFailures:[],isolation:[]};
  const cases=tasks(review).map((item,i)=>{
    const {name,task,material='',rubric,standard='',error}=item;
    const result=item.result&&classify(item.result,review.experiment?.threshold);
    if(!result)totals.incomplete.push(i);
    else {
      if(result.isolationIssue)totals.isolation.push(i);
      if(result.hardFailure)totals.hardFailures.push(i);
      if(result.comparisons.edited)totals.edited[result.comparisons.edited]++;
      totals.original[result.comparisons.original]++;
    }
    const runModel=result?.runModel??item.experiment?.runs?.find(r=>r.sample)?.sample.model;
    return {name:name||'验证任务',task,material,rubric,standard,error,result,runModel,progress:progress(item)};
  });
  return {cases,totals,caseIndex:review.caseIndex??0,...(cases.length===1?{result:cases[0].result}:{})};
}
