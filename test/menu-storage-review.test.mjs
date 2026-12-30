import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';

function fixture(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-menu-review-')));
  const m=new Manager({root:path.join(base,'data'),home:base});
  t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
  return {base,m};
}

test('moving a branch retains its outstanding unlock request',t=>{
  const {base,m}=fixture(t),source=path.join(base,'source'),dir=path.join(source,'sample');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: sample\ndescription: sample\n---\nBody');
  m.connectAgent('test',{sourceDirs:[source]});
  const s=m.state.skills[0],a=m.createCategory({repoId:'default',name:'A'}),b=m.createCategory({repoId:'default',name:'B'});
  m.moveSkill(s.id,a.id);
  m.unlock(s.id);
  m.updateCategory(a.id,{parentId:b.id});
  assert.equal(m.skill(s.id).manual,false);
  assert.deepEqual(m.claim('test','review').skills.map(row=>row.id),[s.id]);
  assert.equal(m.skill(s.id).path,path.join(m.repo('default').path,'sample'));
  assert.equal(m.category(m.skill(s.id).categoryId).parentId,b.id);
});
