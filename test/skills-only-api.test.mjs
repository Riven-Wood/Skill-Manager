import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';

test('removed plugin endpoints are unavailable while legacy data and skill operations stay intact',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'sm-skills-only-'));
  const server=await startServer({root:path.join(base,'data'),home:base,watch:false,dispatch:false});
  t.after(async()=>{await server.close();fs.rmSync(base,{recursive:true,force:true})});
  const legacy=[{id:'legacy',name:'Old plugin',repoId:'default',installed:true,categoryId:null}];
  server.manager.tx(()=>{server.manager.state.plugins=legacy;server.manager.state.pluginCategories=[]});
  const headers={'x-skillmanager-token':server.token,'content-type':'application/json'};
  assert.equal((await fetch(server.url+'/api/plugins',{headers})).status,404);
  for(const method of ['refreshPlugins','createPluginCategory','updatePluginCategory','deletePluginCategory','movePlugin','syncPlugins']){
    const r=await fetch(server.url+'/api/action',{method:'POST',headers,body:JSON.stringify({method,args:[]})});
    assert.equal(r.status,400,method);assert.match((await r.json()).error,/不允许/);
  }
  const category=await fetch(server.url+'/api/action',{method:'POST',headers,body:JSON.stringify({method:'createCategory',args:[{repoId:'default',name:'保留技能管理'}]})});
  assert.equal(category.status,200);
  const current=await (await fetch(server.url+'/api/state',{headers})).json();
  assert.ok(current.categories.some(c=>c.name==='保留技能管理'));
  assert.ok(!('plugins' in current));assert.ok(!('pluginCategories' in current));
  const stored=JSON.parse(server.manager.db.prepare('SELECT json FROM state WHERE id=1').get().json);
  assert.deepEqual(stored.plugins,legacy);
  const module=await fetch(server.url+'/menu-order.mjs');assert.equal(module.status,200);assert.match(module.headers.get('content-type'),/javascript/);
});
