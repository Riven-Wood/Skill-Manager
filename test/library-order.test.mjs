import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibrary} from '../web/library.mjs';

function fixture(quick=false){
  const skills=[
    {id:'a',name:'资料10',favorite:true,lastUsedAt:100,useCount:5},
    {id:'b',name:'资料2',lastUsedAt:200,useCount:2},
    {id:'c',name:'原始标题',displayName:'资料1',favorite:true,categoryId:'docs'},
    {id:'d',name:'资料2',useCount:2},
    {id:'e',name:'资料',repoId:'other'}
  ].map(s=>({repoId:'mine',description:'资料',...s}));
  const library=createLibrary({skills,categories:[{repoId:'mine',id:'docs',name:'文档'}]},'mine','',quick);
  return options=>library.results({category:'all',query:'',searchScope:'library',...options}).map(s=>s.id);
}

for(const quick of [true,false]){
  test((quick?'快捷面板':'技能库')+'的收藏和最近使用搜索不扩大到其他技能',()=>{
    const read=fixture(quick);
    assert.deepEqual(read({category:'favorites',query:'资料2'}),[]);
    assert.deepEqual(read({category:'recent',query:'资料1'}),['a']);
    assert.deepEqual(read({category:'docs',query:'资料2',searchScope:'category'}),[]);
    assert.deepEqual(read({category:'docs',query:'资料2'}),['b','d']);
    assert.deepEqual(read({home:true,query:'资料2'}),['b','d']);
  });
}

test('显示顺序按个人名称、最近调用和调用次数切换，不改变分类次序或同名技能身份',()=>{
  const read=fixture();
  assert.deepEqual(read({}),['a','b','c','d']);
  assert.deepEqual(read({order:'name'}),['c','b','d','a']);
  assert.deepEqual(read({order:'used'}),['b','a','d','c']);
  assert.deepEqual(read({order:'count'}),['a','b','d','c']);
  assert.deepEqual(read({}),['a','b','c','d']);
  assert.deepEqual(read({order:'name',query:'资料'}),['c','b','d','a']);
  assert.deepEqual(read({query:'资料'}),['a','c','b','d']);
  assert.deepEqual(read({category:'docs'}),['c']);
  assert.deepEqual(read({category:'favorites',order:'name'}),['c','a']);
  assert.deepEqual(read({category:'favorites'}),['a','c']);
});
