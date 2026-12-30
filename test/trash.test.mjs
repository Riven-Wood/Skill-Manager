import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {Manager} from '../src/core.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';

function install(dir) {
  fs.mkdirSync(dir,{recursive:true});
  const name=path.basename(dir);
  fs.writeFileSync(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: test\n---\n${name}`);
}
function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-trash-')));
  const root=path.join(home,'data'),source=path.join(home,'skills');
  install(path.join(source,'first'));
  install(path.join(source,'法律','合同'));
  let m=new Manager({root,home});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  m.connectAgent('codex',{sourceDirs:[source]});
  m.connectAgent('other',{sourceDirs:[path.join(home,'other')]});
  const [first,contract]=['first','合同'].map(name=>m.snapshot().skills.find(s=>s.name===name));
  return {home,m,source,first,contract,restart(){m.close();m=new Manager({home,root});return m}};
}

test('trash detaches shared references, stops classification and survives restart and scan; restore returns both shared skills',t=>{
  const f=setup(t),{m,first,contract}=f;
  const ids=[first.id,contract.id],refs=m.snapshot().refs;
  m.updatePersonal(first.id,{displayName:'常用',favorite:true,note:'说明'});
  const batch=m.claim('codex','session');
  assert.deepEqual(m.trashSkills(ids),{count:2});
  assert.equal(m.activeBatch(batch.id,batch.lease),null);
  assert.equal(m.claim('codex','session'),null);
  assert.throws(()=>m.readSkill(first.id));
  for(const ref of refs){
    assert.equal(fs.lstatSync(ref.path,{throwIfNoEntry:false}),undefined);
    assert.ok(!fs.existsSync(ref.target));
    if(ref.backup)assert.ok(fs.existsSync(ref.backup));
  }
  const next=f.restart();
  next.scan();
  assert.equal(next.snapshot().skills.length,0);
  assert.equal(next.snapshot().refs.length,0);
  const trash=next.snapshot().trash;
  assert.equal(trash.length,2);
  assert.equal(trash.find(s=>s.id===contract.id).originalPath,contract.path);
  for(const row of trash)assert.ok(fs.existsSync(path.join(row.path,'SKILL.md')));
  assert.deepEqual(next.restoreSkills(ids),{count:2});
  next.scan();
  assert.equal(next.snapshot().trash.length,0);
  assert.equal(next.snapshot().skills.length,2);
  for(const ref of refs)assert.equal(fs.readlinkSync(ref.path),ref.target);
  const restored=next.skill(first.id);
  assert.deepEqual([restored.displayName,restored.favorite,restored.note],['常用',true,'说明']);
  assert.equal(next.skill(contract.id).categoryId,contract.categoryId);
  assert.deepEqual(next.claim('codex','session').skills.map(x=>x.id),[first.id]);
});

test('disabled skill returns to its original path even after category deletion; nested entries follow the parent',t=>{
  const {m,contract,first}=setup(t);
  const nested=path.join(contract.path,'vendor','helper');
  install(nested);
  m.scan();
  syncCatalog(m,'default',{skills:[{...contract,enabled:false},{name:'helper',path:nested,enabled:true},{...first,enabled:true}]
    .map(row=>({...row,path:path.join(row.path,'SKILL.md'),scope:'user'}))});
  const helper=m.snapshot().catalog.items[0];
  m.updatePersonal(helper.id,{favorite:true});
  assert.throws(()=>m.trashSkills([helper.id]));
  m.trashSkills([contract.id]);
  assert.equal(m.snapshot().catalog.items.length,0);
  m.deleteCategory(contract.categoryId);
  m.restoreSkills([contract.id]);
  assert.equal(m.skill(contract.id).path,contract.path);
  assert.equal(m.skill(contract.id).codexStatus,'disabled');
  assert.equal(m.snapshot().catalog.items[0].favorite,true);
});

test('batch rejects invalid requests, changed shared entries and occupied restore paths without partial moves',t=>{
  const {m,first,contract,source}=setup(t),ids=[first.id,contract.id];
  for(const bad of [[],[first.id,first.id],[first.id,'unknown'],null])assert.throws(()=>m.trashSkills(bad));
  const ref=path.join(source,'法律','合同');
  fs.unlinkSync(ref);fs.mkdirSync(ref);
  assert.throws(()=>m.trashSkills(ids));
  assert.equal(m.snapshot().trash.length,0);
  assert.equal(fs.realpathSync(path.join(source,'first')),first.path);
  assert.ok(fs.lstatSync(ref).isDirectory());
  fs.rmdirSync(ref);fs.symlinkSync(contract.path,ref);
  m.trashSkills(ids);
  fs.mkdirSync(ref);
  assert.throws(()=>m.restoreSkills(ids));
  assert.equal(m.snapshot().trash.length,2);
  assert.ok(!fs.existsSync(first.path));
  assert.ok(fs.lstatSync(ref).isDirectory());
  assert.equal(fs.lstatSync(path.join(source,'first'),{throwIfNoEntry:false}),undefined);
});

test('restore respects new agent bindings and rejects replaced parent links',t=>{
  const {m,contract,home,source}=setup(t);
  m.trashSkills([contract.id]);
  m.bindAgent('other',m.createRepo('新仓库').id);
  const parent=path.join(source,'法律');
  fs.rmdirSync(parent);fs.symlinkSync(home,parent);
  assert.throws(()=>m.restoreSkills([contract.id]));
  assert.equal(fs.lstatSync(path.join(home,'合同'),{throwIfNoEntry:false}),undefined);
  fs.unlinkSync(parent);
  m.restoreSkills([contract.id]);
  assert.equal(fs.realpathSync(path.join(parent,'合同')),contract.path);
  assert.ok(!fs.existsSync(path.join(home,'other','合同')));
});

test('scanner never imports an alias to an item in the trash; stale files cannot be deleted',t=>{
  const {m,source,first}=setup(t);
  fs.appendFileSync(path.join(first.path,'SKILL.md'),' changed');
  assert.throws(()=>m.trashSkills([first.id]));
  m.scan();
  m.trashSkills([first.id]);
  fs.symlinkSync(m.snapshot().trash[0].path,path.join(source,'alias'));
  m.scan();
  assert.equal(m.snapshot().skills.length,1);
  assert.equal(m.snapshot().trash.length,1);
});

test('restore validates edits without replacing missing shared links or silently accepting malformed content',t=>{
  const {m,first,source}=setup(t),entry=path.join(source,first.slug);
  fs.unlinkSync(entry);
  m.trashSkills([first.id]);
  const file=path.join(m.snapshot().trash[0].path,'SKILL.md');
  fs.writeFileSync(file,'missing header');
  assert.throws(()=>m.restoreSkills([first.id]),/YAML/);
  assert.ok(fs.existsSync(file));
  fs.writeFileSync(file,'---\nname: edited\ndescription: changed\n---\nOK');
  m.restoreSkills([first.id]);
  const skill=m.skill(first.id);
  assert.equal(skill.name,'edited');
  assert.equal(skill.description,'changed');
  assert.notEqual(skill.hash,first.hash);
  m.scan({inventoryScan:true});
  assert.equal(fs.lstatSync(entry,{throwIfNoEntry:false}),undefined);
  assert.equal(m.snapshot().referenceIssues.length,1);
});

test('restore does not reclassify a previously completed skill or permit stale undo',t=>{
  const {m,first,contract}=setup(t);
  const batch=m.claim('codex','session');
  m.applyClassification({batchId:batch.id,lease:batch.lease,assignments:[{skillId:first.id,categoryPath:['新分类']}]});
  const {undoId}=m.organize({method:'updateCategory',args:[contract.categoryId,{name:'分类'}]});
  m.trashSkills([first.id]);
  assert.throws(()=>m.undoOrganization(undoId));
  m.restoreSkills([first.id]);
  assert.throws(()=>m.undoOrganization(undoId));
  assert.equal(m.claim('codex','session'),null);
});
