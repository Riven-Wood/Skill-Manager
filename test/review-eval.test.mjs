import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startExperiment, pendingRuns, runPacket, recordRun, judgePacket, recordJudgment
} from '../src/review-eval.mjs';

function fixture(edit=true) {
  const targets = [
    {id:'a',body:'甲乙',path:'/private/unrelated'},
    {id:'b',body:'丙',path:'/private/secret'}
  ];
  const review = {mode:'deep',phase:'select',task:'请校对文本',rubric:'不得改写原意',targets};
  startExperiment(review,[{id:'a',body:edit ? '甲' : '甲乙'},targets[1]]);
  return review;
}

const submission = (id,i) => ({
  id, model:'writer-v2', session:'worker-'+i, output:'成果'+i, evidence:'独立记录'+i, leak:false
});
const lastLine = text => JSON.parse(text.split('\n').at(-1));
function judgment(review, mark=()=>({score:80,pass:true})) {
  const scores = lastLine(judgePacket(review)).map(({id,output}) => ({
    id,...mark(output),reason:'评语'+output
  }));
  return {model:'other-judge', session:'judge-1',scores:scores.reverse()};
}

test('execution requests isolate the selected text, then only anonymous artifacts reach the judge',()=>{
  const review = fixture();
  assert.equal(review.phase,'run');
  const ids = pendingRuns(review);
  assert.equal(new Set(ids).size,9);
  const packets = [];
  for (const [i,id] of ids.entries()) {
    assert.throws(()=>judgePacket(review));
    const packet = runPacket(review,id);
    assert.ok(packet.includes(review.task));
    assert.ok(!packet.includes(review.rubric) && !packet.includes(id));
    assert.doesNotMatch(packet,/private|原版|修改版|最少指令|评分|盲评|其他版本|验收/);
    packets.push(lastLine(packet).技能正文?.join('') || '');
    recordRun(review,submission(id,i));
    assert.throws(()=>runPacket(review,id));
  }
  assert.deepEqual(packets.sort(),['','','','甲丙','甲丙','甲丙','甲乙丙','甲乙丙','甲乙丙'].sort());
  assert.equal(review.phase,'judge');
  const packet = judgePacket(review);
  assert.equal(packet,judgePacket(JSON.parse(JSON.stringify(review))));
  assert.ok(packet.includes(review.rubric));
  assert.doesNotMatch(packet,/worker-|writer-v2|独立记录|甲乙|丙|private/);
  assert.ok(ids.every(id=>!packet.includes(id)));
  const artifacts = lastLine(packet);
  assert.equal(new Set(artifacts.map(a=>a.id)).size,9);
  assert.deepEqual(artifacts.map(a=>a.output).sort(),ids.map((_,i)=>'成果'+i));
});

test('incomplete or conflicting executions and invalid scores leave the job resumable',()=>{
  const r = fixture(false);
  const ids = pendingRuns(r);
  assert.equal(ids.length,6);
  const first = submission(ids[0],0);
  recordRun(r,first);
  assert.throws(()=>recordRun(r,first));
  assert.throws(()=>startExperiment(r,r.targets));
  for (const bad of [
    {id:'missing'},{session:' worker-0 '},{model:'writer-v3'},{leak:0},{output:' '},{evidence:''}
  ]) assert.throws(()=>recordRun(r,{...submission(ids[1],1),...bad}));
  assert.deepEqual(pendingRuns(r),ids.slice(1));
  pendingRuns(r).forEach((id,i)=>recordRun(r,submission(id,i+1)));
  const valid = judgment(r);
  const other = fixture(false);
  pendingRuns(other).forEach((id,i)=>recordRun(other,submission(id,i)));
  assert.throws(()=>recordJudgment(r,judgment(other)));
  assert.throws(()=>recordJudgment(r,{...valid,session:first.session}));
  assert.throws(()=>recordJudgment(r,{...valid,scores:valid.scores.slice(1)}));
  for (const bad of [
    {score:'1'},{score:-1},{score:Infinity},{score:101},{pass:'false'},{reason:' '},{id:ids[0]},{id:valid.scores[1].id}
  ]) {
    const invalid = structuredClone(valid);
    Object.assign(invalid.scores[0],bad);
    assert.throws(()=>recordJudgment(r,invalid));
    assert.equal(r.phase,'judge');
    assert.equal(r.result,undefined);
  }
  recordJudgment(r,valid);
  assert.equal(r.result.groups.length,2);
  assert.match(r.result.verdict,/不足 2 分/);
  assert.throws(()=>recordJudgment(r,valid));
});

function completed({regression=false,leak=false}={}) {
  const r = fixture();
  const table = {'甲乙丙':[82,69,80], '甲丙':[82,83,81], '':[2,10,100]};
  const marks = new Map();
  pendingRuns(r).forEach((id,i)=>{
    const key = lastLine(runPacket(r,id)).技能正文?.join('') || '';
    const sample = submission(id,i);
    const score = table[key].pop();
    marks.set(sample.output,{score,pass:score>=60 && !(regression && score===83)});
    recordRun(r,{...sample,leak:leak && !i});
  });
  recordJudgment(r,judgment(r,output=>marks.get(output)));
  assert.equal(r.phase,'ready');
  return r.result;
}

test('anonymous labels restore marks to the right versions and use numeric medians and UTF-8 bytes',()=>{
  const result = completed();
  assert.equal(result.judgeModel,'other-judge');
  assert.deepEqual(result.groups.map(({name,median,min,max,passed,total,bytes})=>[name,median,min,max,passed,total,bytes]),[
    ['原版',80,69,82,3,3,9],['修改版',82,81,83,3,3,6],['最少指令',10,2,100,1,3,0]
  ]);
  for (const {samples} of result.groups) {
    for (const s of samples) assert.equal(s.reason,'评语'+s.output);
  }
  assert.match(result.verdict,/修改版.*达到预设改善标准/);
  assert.ok(result.limitations.some(l=>l.includes('波动')));
});

test('a pass regression blocks improvement while contamination blocks all conclusions',()=>{
  assert.match(completed({regression:true}).verdict,/修改版.*未达到/);
  const {groups,verdict} = completed({leak:true});
  assert.match(verdict,/无法判断/);
  assert.doesNotMatch(verdict,/改善标准/);
  assert.equal(groups.flatMap(g=>g.samples).filter(s=>s.leak).length,1);
});
