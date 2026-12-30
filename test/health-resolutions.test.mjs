import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager,bodyVersion} from '../src/core.mjs';
import {checkSkills} from '../src/health-check.mjs';

test('reviewed references are specific to the document version, line, path and installation',t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'resolved-')));
  const m=new Manager({home,root:path.join(home,'db')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const body='---\nname: driver\ndescription: case\n---\n`notes.md` `other.md`\n`notes.md`\n`utility.py`\n`lookup.py`';
  const one=path.join(m.repo('default').path,'driver');
  fs.mkdirSync(one);
  fs.writeFileSync(path.join(one,'SKILL.md'),body);
  const scripts=path.join(home,'.codex/scripts');
  fs.mkdirSync(scripts,{recursive:true});
  fs.writeFileSync(path.join(scripts,'utility.py'),'pass');
  m.scan();
  const id=m.state.skills[0].id;
  const read=()=>checkSkills(m,{repoId:'default'}).issues.filter(i=>i.kind==='missing').map(i=>i.reference);
  m.tx(()=>{m.state.healthResolutions={[id]:{version:bodyVersion(body),records:[
    {line:5,ref:'notes.md',kind:'context',reason:'项目笔记'},
    {line:7,ref:'utility.py',kind:'scripts',file:'utility.py'},
    {line:8,ref:'lookup.py',kind:'skill',file:'../driver/SKILL.md'}
  ]}}});
  m.reloadCommittedState();
  assert.deepEqual(read(),['other.md','notes.md','lookup.py']);
  fs.unlinkSync(path.join(scripts,'utility.py'));
  assert.deepEqual(read(),['other.md','notes.md','utility.py','lookup.py']);
  fs.writeFileSync(path.join(one,'SKILL.md'),body+'\nChanged');
  assert.deepEqual(read(),['notes.md','other.md','notes.md','utility.py','lookup.py']);
});

test('path reviews expire on retargeting, missing resources, changes of issue type or changed text',t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'checked-path-')));
  const m=new Manager({home,root:path.join(home,'db')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const dir=path.join(m.repo('default').path,'reviewed');
  fs.mkdirSync(dir);
  const body='---\nname: reviewed\ndescription: case\n---\n`$DIR/a.py` `$DIR/b.py`\n`~/out.txt`\n`missing.md`';
  const python=path.join(home,'python');
  fs.writeFileSync(python,'test',{mode:0o700});
  fs.symlinkSync(python,path.join(dir,'runtime'));
  fs.writeFileSync(path.join(dir,'SKILL.md'),body);
  fs.writeFileSync(path.join(dir,'a.py'),'test');
  m.scan();
  const id=m.state.skills[0].id;
  const read=()=>checkSkills(m,{repoId:'default'}).issues.map(i=>i.reference||path.basename(i.path));
  m.tx(()=>{m.state.healthResolutions={[id]:{version:bodyVersion(body),records:[
    {issue:'uncertain',line:5,ref:'$DIR/a.py',kind:'verified',checks:[{file:'a.py',type:'file'}]},
    {issue:'uncertain',line:6,ref:'~/out.txt',kind:'context',reason:'output'},
    {issue:'uncertain',line:7,ref:'missing.md',kind:'context',reason:'must stay missing'},
    {issue:'uncertain',ref:'runtime',kind:'verified',checks:[{file:'runtime',target:python,type:'executable'}]}
  ]}}});
  m.reloadCommittedState();
  assert.deepEqual(read(),['$DIR/b.py','missing.md']);
  fs.chmodSync(python,0o600);
  assert.ok(read().includes('runtime'));
  fs.unlinkSync(path.join(dir,'runtime'));
  fs.symlinkSync(process.execPath,path.join(dir,'runtime'));
  fs.unlinkSync(path.join(dir,'a.py'));
  assert.deepEqual(read(),['$DIR/a.py','$DIR/b.py','missing.md','runtime']);
  fs.writeFileSync(path.join(dir,'SKILL.md'),body+'\nUpdated');
  assert.ok(read().includes('~/out.txt'));
});
