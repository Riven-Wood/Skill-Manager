import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {menuNodes,categoryTargets} from '../src/menu-order.mjs';
function fixture(t){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-menu-'))),root=path.join(base,'data');let m=new Manager({root,home:base});
  const source=path.join(base,'source');for(const name of ['alpha','beta']){const dir=path.join(source,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: sample\n---\nBody`)}
  m.connectAgent('test',{sourceDirs:[source]});t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
  return {get m(){return m},base,source,restart(){m.close();m=new Manager({root,home:base})}};
}
test('dragging skill tags leaves files in place, locks manual placement and persists sibling order',t=>{
  const f=fixture(t),c=f.m.createCategory({repoId:'default',name:'常用'}),[a,b]=f.m.state.skills;
  const batch=f.m.claim('test','s'),originals=[a.path,b.path];
  f.m.moveMenuNode({repoId:'default',section:'skills',kind:'skill',id:a.id,parentId:c.id});
  f.m.moveMenuNode({repoId:'default',section:'skills',kind:'skill',id:b.id,parentId:c.id,beforeKey:`skill:${a.id}`});
  assert.deepEqual([a,b].map(s=>fs.realpathSync(path.join(f.source,s.slug))),originals);
  assert.ok([a,b].every(s=>f.m.skill(s.id).manual&&f.m.skill(s.id).categoryId===c.id));
  assert.throws(()=>f.m.applyClassification({batchId:batch.id,lease:batch.lease,assignments:batch.skills.map(s=>({skillId:s.id,categoryId:null}))}),/手动|变化|失效/);
  f.m.scan();f.restart();assert.deepEqual(menuNodes(f.m.state,'default','skills',c.id).map(n=>n.id),[b.id,a.id]);
});
test('dragging a branch preserves nested categories and automatic management; cycles roll back',t=>{
  const f=fixture(t),a=f.m.createCategory({repoId:'default',name:'A'}),b=f.m.createCategory({repoId:'default',name:'B'}),child=f.m.createCategory({repoId:'default',name:'Child',parentId:a.id});
  const s=f.m.state.skills[0],original=s.path;f.m.moveSkill(s.id,child.id,false);
  f.m.moveMenuNode({repoId:'default',section:'skills',kind:'category',id:a.id,parentId:b.id});
  assert.equal(f.m.category(a.id).parentId,b.id);
  assert.equal(f.m.category(child.id).parentId,a.id);
  assert.equal(f.m.skill(s.id).categoryId,child.id);
  assert.equal(f.m.skill(s.id).path,original);
  assert.equal(fs.realpathSync(path.join(f.source,s.slug)),original);
  assert.equal(f.m.skill(s.id).manual,false);
  assert.throws(()=>f.m.moveMenuNode({repoId:'default',section:'skills',kind:'category',id:b.id,parentId:child.id}),/循环|子分类/);
  assert.equal(f.m.category(b.id).parentId,null);
});

test('drag operations cannot cross repositories or address removed menu sections',t=>{
  const f=fixture(t),other=f.m.createRepo('Other'),c=f.m.createCategory({repoId:other.id,name:'Other'}),s=f.m.state.skills[0],before=s.path;
  assert.throws(()=>f.m.moveMenuNode({repoId:'default',section:'skills',kind:'skill',id:s.id,parentId:c.id}));
  assert.throws(()=>f.m.moveMenuNode({repoId:'default',section:'plugins',kind:'skill',id:s.id,parentId:null}));
  assert.equal(f.m.skill(s.id).path,before);
});


test('invalid insertion targets leave classification and physical locations unchanged',t=>{
 const f=fixture(t),c=f.m.createCategory({repoId:'default',name:'Target'}),s=f.m.state.skills[0],original=s.path;
 assert.throws(()=>f.m.moveMenuNode({repoId:'default',section:'skills',kind:'skill',id:s.id,parentId:c.id,beforeKey:'skill:missing'}),/位置/);
 assert.equal(f.m.skill(s.id).categoryId,null);assert.equal(f.m.skill(s.id).path,original);assert.equal(fs.realpathSync(path.join(f.source,s.slug)),original);
});

test('category choices follow sidebar order and omit the edited branch and other repositories',t=>{
  const {m}=fixture(t);
  const add=(name,parentId=null)=>m.createCategory({repoId:'default',name,parentId});
  const a=add('A'),b=add('B'),child=add('同名',a.id),deep=add('三级',child.id),peer=add('同名',b.id);
  m.createCategory({name:'隔离分类',repoId:m.createRepo('独立仓库').id});
  m.moveMenuNode({repoId:'default',kind:'category',id:b.id,beforeKey:'category:'+a.id});
  const choices=exclude=>categoryTargets(m.snapshot(),'default',exclude).map(c=>c.id);
  assert.deepEqual(choices(),[b.id,peer.id,a.id,child.id,deep.id]);
  assert.deepEqual(choices(a.id),[b.id,peer.id]);
  assert.deepEqual(choices(child.id),[b.id,peer.id,a.id]);
});
