import test from 'node:test';
import assert from 'node:assert/strict';
import {associationChoices,associationImpact,connectionOptions,repoPicker,repoSettings} from '../web/repositories.mjs';

const state={
  repos:[{id:'default',name:'合同 & <资料>',path:'/repo'}],
  agents:[{name:'Codex',repoId:'default'}],skills:[{repoId:'default',name:'文档'}],unifiedRepoIds:[]
};
test('a single warehouse compares both scopes without presenting a one-item checklist',()=>{
  const html=associationChoices(state);
  assert.match(html,/独立管理/);
  assert.match(html,/统一管理/);
  assert.doesNotMatch(html,/name="member"/);
  assert.match(html,/Codex/);
  for(const output of [repoPicker(state,'default'),repoSettings(state),html]){
    assert.match(output,/data-rename-repo="default"/);
    assert.match(output,/合同 &amp; &lt;资料&gt;/);
    assert.doesNotMatch(output,/<资料>/);
  }
});
test('connections expose three outcomes directly without opening a menu',()=>{
  const choices=connectionOptions(state,{name:'Test'});
  assert.equal(choices.match(/name="mode"/g)?.length,3);
  assert.match(choices,/独立管理/);
  assert.match(choices,/统一管理/);
  assert.match(choices,/已有仓库/);
});
test('changing the sharing scope identifies members, affected agents and versions without modifying data',()=>{
  const multi={repos:[...state.repos,{id:'b',name:'第二仓库'},{id:'c',name:'第三仓库'}],agents:[...state.agents,{repoId:'b',name:'Beta'}],
    skills:[...state.skills,{repoId:'b',name:'文档'}],unifiedRepoIds:['default','c']};
  const before=structuredClone(multi);
  const impact=associationImpact(multi,['default','b']);
  for(const value of ['Codex','Beta','同名','第三仓库'])assert.ok(impact.includes(value));
  assert.deepEqual(multi,before);
});
