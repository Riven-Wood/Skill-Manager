import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {menuNodes,menuOrderKey} from '../src/menu-order.mjs';
import {startServer} from '../src/server.mjs';

test('legacy plugin state remains inert while 404 synthetic skills and 452 references survive restart and scan',t=>{
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-legacy-review-'))),root=path.join(base,'data');
  let m=new Manager({root,home:base});
  t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
  const repo=m.repo('default');
  for(let i=0;i<404;i++){
    const name=`skill-${String(i).padStart(3,'0')}`,dir=path.join(repo.path,...(i<257?['Manual','Nested']:[]),name);
    fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: isolated synthetic fixture\n---\nBody ${i}`);
  }
  m.scan();
  const primary=path.join(base,'primary'),secondary=path.join(base,'secondary');fs.mkdirSync(primary);fs.mkdirSync(secondary);
  const legacyPlugins=[{id:'old-plugin',repoId:'default',categoryId:'old-category',installed:true,manual:true}],legacyCategories=[{id:'old-category',repoId:'default',name:'旧分类',parentId:null}];
  const descriptor=path.join(root,'plugin-catalog','default','旧分类','old-plugin.json');fs.mkdirSync(path.dirname(descriptor),{recursive:true});fs.writeFileSync(descriptor,JSON.stringify(legacyPlugins[0]));
  const descriptorBefore=fs.readFileSync(descriptor);
  m.tx(()=>{
    m.state.agents.push({id:'fixture',name:'Fixture',kind:'generic',repoId:'default',sourceDirs:[primary,secondary]});
    for(const [i,s] of m.state.skills.entries())for(const dir of i<48?[primary,secondary]:[primary]){
      const link=path.join(dir,s.slug);fs.symlinkSync(s.path,link);m.state.refs.push({path:link,target:s.path,skillId:s.id,agentId:'fixture',backup:null});
    }
    m.state.plugins=legacyPlugins;m.state.pluginCategories=legacyCategories;
    m.state.menuOrder[menuOrderKey('default','plugins')]=['category:old-category'];
    m.state.menuOrder[menuOrderKey('default','skills')]=menuNodes(m.state,'default','skills').map(n=>n.key).reverse();
  });
  const before=structuredClone(m.state),linksBefore=m.state.refs.map(r=>[r.path,fs.readlinkSync(r.path)]);
  m.close();m=new Manager({root,home:base});m.scan();
  for(const key of ['repos','categories','skills','agents','refs','jobs','menuOrder','plugins','pluginCategories'])assert.deepEqual(m.state[key],before[key],key);
  assert.equal(m.state.skills.length,404);assert.equal(m.state.refs.length,452);
  assert.equal(m.state.skills.filter(s=>s.manual).length,257);assert.equal(m.state.jobs.filter(j=>j.status==='pending').length,147);
  assert.deepEqual(m.state.refs.map(r=>[r.path,fs.readlinkSync(r.path)]),linksBefore);
  assert.equal('plugins' in m.snapshot(),false);assert.equal('pluginCategories' in m.snapshot(),false);
  assert.deepEqual(fs.readFileSync(descriptor),descriptorBefore);
  assert.equal(typeof m.syncPlugins,'undefined');
  assert.throws(()=>m.moveMenuNode({repoId:'default',section:'plugins',kind:'plugin',id:'old-plugin'}),/仅支持/);
  m.createCategory({repoId:'default',name:'New empty category'});
  m.close();m=new Manager({root,home:base});
  assert.deepEqual(m.state.plugins,legacyPlugins);assert.deepEqual(m.state.pluginCategories,legacyCategories);
  assert.deepEqual(m.state.skills,before.skills);assert.deepEqual(m.state.refs,before.refs);assert.deepEqual(m.state.menuOrder,before.menuOrder);
  assert.deepEqual(fs.readFileSync(descriptor),descriptorBefore);
});

test('removed third-party plugin HTTP endpoints cannot mutate legacy state',async t=>{
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-removed-api-review-')));
  const service=await startServer({root:path.join(base,'data'),home:base,watch:false,dispatch:false});
  t.after(async()=>{await service.close();fs.rmSync(base,{recursive:true,force:true})});
  service.manager.tx(()=>{service.manager.state.plugins=[{id:'legacy'}];service.manager.state.pluginCategories=[{id:'legacy-category'}]});
  const before=structuredClone(service.manager.state),headers={'x-skillmanager-token':service.token,'content-type':'application/json'};
  const get=await fetch(service.url+'/api/plugins',{headers});assert.equal(get.status,404);
  for(const method of ['refreshPlugins','syncPlugins','createPluginCategory','updatePluginCategory','deletePluginCategory','movePlugin']){
    const res=await fetch(service.url+'/api/action',{method:'POST',headers,body:JSON.stringify({method,args:[]})});
    assert.equal(res.status,400,method);assert.match((await res.json()).error,/不允许/);
  }
  assert.deepEqual(service.manager.state,before);
  const state=await (await fetch(service.url+'/api/state',{headers})).json();assert.equal('plugins' in state,false);assert.equal('pluginCategories' in state,false);
});
