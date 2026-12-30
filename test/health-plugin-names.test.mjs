import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {Manager} from '../src/core.mjs';
import {checkSkills} from '../src/health-check.mjs';

function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-plugin-names-')));
  const m=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  function install(root,text){
    const dir=path.join(root,'teach');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: teach\ndescription: lesson\n---\n'+text);
    return dir;
  }
  install(m.repo('default').path,'local');
  m.scan();
  m.state.catalog={repoId:'default',items:[]};
  function external(id,name,source='plugin',text=id){
    const dir=install(path.join(home,id),text);
    m.state.catalog.items.push({id,name,path:dir,repoId:'default',source,readOnly:true,codexStatus:'enabled',codexConfirmedAt:1});
  }
  return {m,external,local:m.state.skills[0].id};
}

test('plugin commands keep short display names without colliding during a full or partial check',t=>{
  const {m,external,local}=setup(t);
  external('first','learn:teach');
  external('second','study:teach','plugin','local');
  const report=checkSkills(m,{repoId:'default'});
  assert.deepEqual(report.items.map(i=>i.name),['teach','teach','teach']);
  assert.deepEqual(report.issues.map(i=>i.kind),['duplicate']);
  const compareWith=report.items.map(({id,name,slug,signature,parsed})=>({id,name,slug,signature,parsed}));
  for(const skillId of [local,'first']){
    const partial=checkSkills(m,{skillIds:[skillId],compareWith});
    assert.deepEqual(partial.issues.map(i=>i.kind),['duplicate']);
  }
});

test('names and folders still collide within a plugin scope or when no plugin namespace is known',t=>{
  const {m,external,local}=setup(t);
  external('one','learn:teach');
  external('two','LEARN:teach');
  external('third','teach');
  external('external','teach','external');
  const {issues}=checkSkills(m,{repoId:'default'});
  for(const kind of ['name','directory']){
    assert.deepEqual(issues.filter(i=>i.kind===kind).map(i=>i.ids),[[local,'third','external'],['one','two']]);
  }
});
