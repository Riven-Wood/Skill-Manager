import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {menuNodes} from '../src/menu-order.mjs';

// Exercises actual drag handlers with isolated event/DOM doubles; not a native drag test.
function harness(){
  const handlers={},classes=new Set(),moves=[],expanded=[],messages=[];
  let refreshes=0;
  const state={categories:[{id:'parent',repoId:'r',parentId:null,name:'Parent'},{id:'child',repoId:'r',parentId:'parent',name:'Child'}],skills:[{id:'a',repoId:'r',categoryId:null,name:'A'},{id:'b',repoId:'r',categoryId:'parent',name:'B'},{id:'c',repoId:'r',categoryId:'parent',name:'C'}],menuOrder:{}};
  const sidebar={scrollTop:0,getBoundingClientRect:()=>({top:0,bottom:600})};
  const document={body:{classList:{add:name=>classes.add(name),remove:name=>classes.delete(name)}},querySelectorAll:()=>[],querySelector:()=>null,addEventListener:(name,fn)=>{handlers[name]=fn},dispatchEvent:event=>handlers[event.type]?.(event)};
  const source=fs.readFileSync(new URL('../web/menu.js',import.meta.url),'utf8').replace(/^import .*\n/,'').replace(/^export /gm,'');
  const setup=vm.runInNewContext(source+'\nsetupMenuDrag',{menuNodes,document,Event,setTimeout,clearTimeout,Date});
  setup({context:()=>({state,repoId:'r'}),move:async payload=>moves.push(JSON.parse(JSON.stringify(payload))),refresh:async()=>{refreshes++},expand:key=>expanded.push(key),notify:text=>messages.push(text)});
  const row=(kind,id)=>({dataset:{menuKind:kind,menuId:id,menuSection:'skills'},closest(selector){return selector==='.sidebar'?null:this},getBoundingClientRect:()=>({top:0,height:100}),classList:{add(){},remove(){}}});
  const event=(target,y=50)=>({target,clientY:y,dataTransfer:{setData(){}},preventDefault(){}});
  return {handlers,sidebar,classes,moves,expanded,messages,row,event,refreshes:()=>refreshes};
}

test('skill tag dropped into a category persists a skill-only move and releases saving state',async()=>{
  const h=harness();h.handlers.dragstart(h.event(h.row('skill','a')));
  assert.ok(h.classes.has('menu-dragging'));
  await h.handlers.drop(h.event(h.row('category','child')));
  assert.deepEqual(h.moves,[{repoId:'r',section:'skills',kind:'skill',id:'a',parentId:'child',beforeKey:null}]);
  assert.deepEqual(h.expanded,['skills:child']);assert.equal(h.refreshes(),1);assert.equal(h.classes.size,0);
});

test('category tag can move from a nested category to the repository root',async()=>{
  const h=harness();h.handlers.dragstart(h.event(h.row('category','child')));
  await h.handlers.drop(h.event(h.row('root')));
  assert.deepEqual(h.moves,[{repoId:'r',section:'skills',kind:'category',id:'child',parentId:null,beforeKey:null}]);
  assert.ok(!h.expanded.includes('skills:unclassified'));
});

test('dropping before a skill transfers its category and sibling position',async()=>{
  const h=harness();h.handlers.dragstart(h.event(h.row('skill','a')));
  await h.handlers.drop(h.event(h.row('skill','c'),10));
  assert.deepEqual(h.moves,[{repoId:'r',section:'skills',kind:'skill',id:'a',parentId:'parent',beforeKey:'skill:c'}]);
});

test('dropping a skill onto itself never saves a move',async()=>{
  const h=harness();h.handlers.dragstart(h.event(h.row('skill','a')));
  await h.handlers.drop(h.event(h.row('skill','a')));h.handlers.dragend();
  assert.deepEqual(h.moves,[]);assert.equal(h.classes.size,0);
});

test('dragging over the sidebar footer scrolls to hidden targets without accepting a drop',async()=>{
  const h=harness();
  h.handlers.dragstart(h.event(h.row('skill','a')));
  const footer={closest:selector=>selector==='.sidebar'?{querySelector:()=>h.sidebar}:null};
  const event=h.event(footer,580);
  h.handlers.dragover(event);
  assert.ok(h.sidebar.scrollTop>0);
  await h.handlers.drop(event);
  h.handlers.dragend();
  assert.deepEqual(h.moves,[]);
});

test('the next pointer or keyboard action works immediately after drag ends',()=>{
  const h=harness();
  h.handlers.dragstart(h.event(h.row('skill','a')));
  h.handlers.dragend();
  const event={preventDefault:()=>assert.fail('second action blocked'),stopImmediatePropagation(){}};
  h.handlers.click?.({...event,detail:0});
  // WebKit can send mousedown without pointerdown on the first click after a drag.
  h.handlers.mousedown?.({});
  h.handlers.click?.({...event,detail:1});
});
