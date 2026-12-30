import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';

test('each inventory reads one manifest per plugin version and keeps entry-specific aliases',t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-manifests-')));
  const manager=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{manager.close();fs.rmSync(home,{recursive:true,force:true})});
  const base=path.join(home,'.codex/plugins/cache/store/pkg');
  const manifest=version=>path.join(base,version,'.codex-plugin/plugin.json');
  function install(version,name,pluginId){
    const file=path.join(base,version,'skills',name,'SKILL.md');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'---\nname: '+name+'\ndescription: test\n---\nBody');
    return {name,path:file,scope:'user',enabled:true,pluginId};
  }
  const skills=[install('1','one','first@store'),install('1','two','second@store'),install('2','three','pkg@store')];
  for(const version of ['1','2'])fs.mkdirSync(path.dirname(manifest(version)),{recursive:true});
  fs.writeFileSync(manifest('1'),JSON.stringify({description:'alpha'}));
  fs.utimesSync(manifest('1'),1700000000,1700000000);
  fs.writeFileSync(manifest('2'),JSON.stringify({interface:{displayName:'Other'}}));
  const reads=[],read=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(file,...args)=>{
    if(file===manifest('1')||file===manifest('2'))reads.push(file);
    return read(file,...args);
  });
  function refresh(){
    assert.equal(syncCatalog(manager,'default',{skills}),null);
    const items=manager.state.catalog.items;
    assert.ok(items.every(item=>item.readOnly));
    assert.deepEqual(items.map(s=>[s.name,s.pluginName,s.version]).sort(),
      [['one','first','1'],['three','Other','2'],['two','second','1']]);
    assert.deepEqual(reads.splice(0).sort(),[manifest('1'),manifest('2')]);
    return items.filter(s=>s.version==='1');
  }
  const first=refresh();
  assert.ok(first.every(item=>item.searchAliases.includes('alpha')));
  const prior=fs.statSync(manifest('1'));
  fs.writeFileSync(manifest('1'),JSON.stringify({description:'bravo'}));
  fs.utimesSync(manifest('1'),prior.atime,prior.mtime);
  assert.equal(fs.statSync(manifest('1')).mtimeMs,prior.mtimeMs);
  const updated=refresh();
  assert.ok(updated.every(item=>item.searchAliases.includes('bravo')));
  assert.deepEqual(updated.map(s=>s.id),first.map(s=>s.id));
  fs.writeFileSync(manifest('1'),'{');
  assert.ok(refresh().every(item=>!item.searchAliases.includes('bravo')));
});
