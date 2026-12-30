import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibrary} from '../web/library.mjs';

test('grouped libraries show the origin, retain private plugin scope, and omit disabled cross-links',()=>{
 const state={unifiedRepoIds:['a','b'],repos:[{id:'a',name:'甲'},{id:'b',name:'乙'}],categories:[{id:'law',name:'法律',repoId:'a',parentId:null}],
 skills:[{id:'contract',name:'合同',repoId:'a',categoryId:'law'},{id:'old',name:'旧版',repoId:'a',codexStatus:'disabled'},
 {id:'note',name:'笔记',repoId:'b'},{id:'foreign',name:'保密',repoId:'c'}],
 catalog:{repoId:'a',items:[{repoId:'a',id:'plugin',name:'插件',readOnly:true,codexStatus:'enabled'}]}};
 const library=createLibrary(state,'unified');
 assert.deepEqual(library.items.map(s=>s.name),['合同','笔记','插件']);
 assert.equal(library.inactive.length,1);
 assert.equal(library.results({category:'law',query:''})[0].repoId,'a');
 assert.equal(library.results({category:'all',query:'乙'})[0].name,'笔记');
 assert.deepEqual(createLibrary(state,'b','beta').items.map(s=>s.name),['合同','笔记']);
 assert.deepEqual(createLibrary(state,'b').items.map(s=>s.name),['笔记']);
});
