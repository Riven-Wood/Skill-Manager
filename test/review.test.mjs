import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Manager } from '../src/core.mjs';

function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-review-')));
  const root=path.join(base,'data');let m=new Manager({root,home:base});
  t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true});});
  const make=(dir,name='example')=>{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: Sample skill\n---\nContent\n`);return dir};
  return {base,root,make,get m(){return m},restart(){m.close();m=new Manager({root,home:base});return m}};
}

test('source directory safety is checked after resolving parent symlinks',t=>{
  const f=fixture(t),alias=path.join(f.base,'alias');fs.symlinkSync(f.root,alias);
  const repo=f.m.snapshot().repos[0];f.make(path.join(repo.path,'example'));
  assert.throws(()=>f.m.connectAgent('a',{sourceDirs:[path.join(alias,'repositories','default')]}),/重叠|仓库|源目录/);
  assert.equal(fs.lstatSync(path.join(repo.path,'example')).isDirectory(),true);
  assert.equal(f.m.snapshot().agents.length,0);
});

test('a failed import restores relative source symlinks exactly',t=>{
  const f=fixture(t),source=path.join(f.base,'a');fs.mkdirSync(source);
  f.make(path.join(f.base,'original'));
  fs.symlinkSync('../original',path.join(source,'a-valid'));
  fs.mkdirSync(path.join(source,'z-invalid'));fs.writeFileSync(path.join(source,'z-invalid','SKILL.md'),'invalid');
  const link=f.m.link.bind(f.m);f.m.link=(...args)=>{link(...args);throw Error('injected failure after source migration')};
  assert.throws(()=>f.m.connectAgent('a',{sourceDirs:[source]}));
  assert.equal(fs.readlinkSync(path.join(source,'a-valid')),'../original');
  assert.ok(fs.readFileSync(path.join(source,'a-valid','SKILL.md'),'utf8').includes('Sample skill'));
  assert.equal(f.m.snapshot().agents.length,0);
});

test('external folder renames update shared targets without renaming categories',t=>{
  const f=fixture(t),source=path.join(f.base,'a'),entry=f.make(path.join(source,'Before','example'));
  f.m.connectAgent('a',{sourceDirs:[source]});
  const [s]=f.m.snapshot().skills;
  const root=f.m.repo(s.repoId).path;
  fs.renameSync(path.join(root,'Before'),path.join(root,'After'));
  f.m.scan();
  assert.equal(f.m.category(s.categoryId).name,'Before');
  assert.equal(f.m.skill(s.id).categoryId,s.categoryId);
  assert.equal(f.m.snapshot().categories.length,1);
  assert.equal(f.m.skill(s.id).path,path.join(root,'After','example'));
  assert.equal(fs.realpathSync(entry),f.m.skill(s.id).path);
  assert.equal(fs.existsSync(s.path),false);
});

test('new skills directly added to a repository are discovered and shared',t=>{
  const f=fixture(t),source=path.join(f.base,'a');fs.mkdirSync(source);f.m.connectAgent('a',{sourceDirs:[source]});
  f.make(path.join(f.m.snapshot().repos[0].path,'example'));f.m.scan();
  assert.equal(f.m.snapshot().skills.length,1);assert.equal(f.m.snapshot().jobs.filter(x=>x.status==='pending').length,1);
  assert.ok(fs.existsSync(path.join(source,'example','SKILL.md')));
});

test('external replacement of a storage ancestor cannot redirect a new import outside the repository',t=>{
  const f=fixture(t),repo=f.m.snapshot().repos[0],source=path.join(f.base,'a');
  const parent=f.m.createCategory({repoId:repo.id,name:'parent'}),child=f.m.createCategory({repoId:repo.id,name:'child',parentId:parent.id});
  const outside=path.join(f.base,'outside');fs.mkdirSync(path.join(outside,'child'),{recursive:true});
  fs.mkdirSync(path.join(repo.path,'parent','child'),{recursive:true});
  fs.renameSync(path.join(repo.path,'parent'),path.join(repo.path,'parked'));fs.symlinkSync(outside,path.join(repo.path,'parent'));
  f.m.createCategory({repoId:repo.id,name:'must-not-write',parentId:child.id});
  const entry=f.make(path.join(source,'parent','child','must-not-write'));
  assert.throws(()=>f.m.connectAgent('a',{sourceDirs:[source]}),/链接|冲突|仓库|路径|变化/);
  assert.equal(fs.existsSync(path.join(outside,'child','must-not-write')),false);
  assert.ok(fs.lstatSync(entry).isDirectory());
  assert.ok(fs.lstatSync(path.join(repo.path,'parent')).isSymbolicLink());
});

test('journal cleanup failure after database commit never rolls back committed disk changes',t=>{
  const f=fixture(t),unlink=fs.unlinkSync,source=path.join(f.base,'a');
  const entry=f.make(path.join(source,'committed','example'));
  fs.unlinkSync=function(p,...args){if(p===f.m.journal){fs.unlinkSync=unlink;throw Error('injected journal cleanup error')}return unlink.call(fs,p,...args)};
  try{assert.throws(()=>f.m.connectAgent('a',{sourceDirs:[source]}),/injected journal cleanup error/)}finally{fs.unlinkSync=unlink}
  assert.ok(fs.existsSync(f.m.journal));
  f.restart();
  assert.equal(fs.existsSync(f.m.journal),false);
  const [s]=f.m.snapshot().skills;
  assert.equal(f.m.category(s.categoryId).name,'committed');
  assert.equal(s.path,path.join(f.m.repo(s.repoId).path,'committed','example'));
  assert.equal(fs.realpathSync(entry),s.path);
  assert.ok(fs.readFileSync(path.join(s.path,'SKILL.md'),'utf8').includes('Sample skill'));
});

test('original skill identity is not silently transferred to a replacement at its old path',t=>{
  const f=fixture(t),source=path.join(f.base,'a');f.make(path.join(source,'example'));
  f.m.connectAgent('a',{sourceDirs:[source]});const old=f.m.snapshot().skills[0];
  const moved=path.join(path.dirname(old.path),'moved');fs.renameSync(old.path,moved);f.make(old.path,'different-skill');
  f.m.scan();const saved=f.m.snapshot().skills.find(x=>x.id===old.id);
  assert.equal(saved.path,moved);assert.equal(saved.name,'example');
  assert.equal(fs.realpathSync(path.join(source,'example')),moved);
});

test('copy rollback never removes a destination created by another writer',t=>{
  const f=fixture(t),source=path.join(f.base,'a');f.make(path.join(source,'example'));
  fs.mkdirSync(path.join(source,'z-invalid'));fs.writeFileSync(path.join(source,'z-invalid','SKILL.md'),'invalid');
  const record=f.m.record.bind(f.m);let injected;
  f.m.record=op=>{record(op);if(op.type==='copy'&&!injected){injected=op.p;fs.mkdirSync(op.p);fs.writeFileSync(path.join(op.p,'user-data.txt'),'preserve')}};
  assert.throws(()=>f.m.connectAgent('a',{sourceDirs:[source]}));
  assert.equal(fs.readFileSync(path.join(injected,'user-data.txt'),'utf8'),'preserve');
});

test('editing a skill refuses an externally replaced storage ancestor before touching outside files',t=>{
  const f=fixture(t),source=path.join(f.base,'a');f.make(path.join(source,'category','example'));
  f.m.connectAgent('a',{sourceDirs:[source]});const s=f.m.snapshot().skills[0],repo=f.m.snapshot().repos[0];
  f.m.moveSkill(s.id,null);
  assert.equal(f.m.skill(s.id).path,path.join(repo.path,'category','example'));
  const outside=path.join(f.base,'outside');f.make(path.join(outside,'example'),'outside-skill');
  fs.renameSync(path.join(repo.path,'category'),path.join(repo.path,'parked'));fs.symlinkSync(outside,path.join(repo.path,'category'));
  const file=path.join(outside,'example','SKILL.md'),before=fs.readFileSync(file,'utf8');
  assert.throws(()=>f.m.editSkill(s.id,'---\nname: edit\ndescription: modified\n---\nchanged'),/链接|冲突|路径|变化/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('startup recovers an interrupted move before the database commit',async t=>{
  const {spawnSync}=await import('node:child_process');const f=fixture(t),source=path.join(f.base,'agent');f.make(path.join(source,'example'));f.m.connectAgent('a',{sourceDirs:[source]});
  const s=f.m.snapshot().skills[0],c=f.m.createCategory({repoId:s.repoId,name:'Destination'});f.m.close();
  const result=spawnSync(process.execPath,['--input-type=module','-e',`import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url).href)};const m=new Manager({root:${JSON.stringify(f.root)},home:${JSON.stringify(f.base)}});m.save=()=>process.exit(78);m.moveSkill(${JSON.stringify(s.id)},${JSON.stringify(c.id)});`]);
  assert.equal(result.status,78);f.restart();assert.equal(f.m.snapshot().skills[0].categoryId,null);assert.equal(fs.realpathSync(path.join(source,'example')),s.path);assert.ok(!fs.existsSync(f.m.journal));
});

test('startup rolls back an interrupted physical move to trash and restores shared entries',async t=>{
  const {spawnSync}=await import('node:child_process');
  const f=fixture(t),source=path.join(f.base,'agent');
  const entry=f.make(path.join(source,'folder','example'));
  f.m.connectAgent('a',{sourceDirs:[source]});
  const [s]=f.m.snapshot().skills;
  const journal=f.m.journal,trash=f.m.trashPath(s);
  f.m.close();
  const program=`import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url).href)};
    const m=new Manager(${JSON.stringify({root:f.root,home:f.base})});
    m.save=()=>process.exit(78);
    m.trashSkills([${JSON.stringify(s.id)}]);`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',program]);
  assert.equal(result.status,78);
  assert.ok(fs.existsSync(journal)&&fs.existsSync(trash));
  assert.equal(fs.existsSync(s.path),false);
  assert.equal(fs.lstatSync(entry,{throwIfNoEntry:false}),undefined);
  f.restart();
  assert.equal(f.m.skill(s.id).path,s.path);
  assert.equal(fs.realpathSync(entry),s.path);
  assert.equal(fs.existsSync(journal),false);
  assert.equal(fs.existsSync(trash),false);
});
