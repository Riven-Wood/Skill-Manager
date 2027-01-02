import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {startServer} from '../src/server.mjs';
import {Manager} from '../src/core.mjs';
import {copySkills} from '../web/copy.mjs';
import {createLibrary} from '../web/library.mjs';
import {expectedScope} from '../web/selection.mjs';

const text=name=>'---\nname: '+name+'\ndescription: Test\n---\n'+name;
function install(dir,name){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,text(name));
  return {name,path:file,scope:'user',enabled:true,description:'Test'};
}
function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-records-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const root=path.join(home,'db'),source=path.join(home,'skills');
  return {root,home,source};
}
async function fixture(t) {
  const {home,root,source}=setup(t);
  const a=install(path.join(source,'a'),'alpha'),b=install(path.join(source,'b'),'beta');
  const nested=install(path.join(source,'a/vendor/helper'),'helper');
  const plugin=(version,origin='origin')=>({...install(path.join(home,'.codex/plugins/cache',origin,'tools',version,'skills/example'),'test-plugin'),pluginId:'tools@'+origin});
  const inventory={skills:[a,b,nested,plugin('1')]};
  const start=()=>startServer({root,home,watch:false,dispatch:false,inventory:async()=>{
    if(inventory.failure)throw Error('清单超时');
    return inventory;
  }});
  let server=await start();
  t.after(()=>server.close());
  const request=async(url,data)=>{
    const r=await fetch(server.url+'/api/'+url,{headers:{'x-skillmanager-token':server.token},...data&&{method:'POST',body:JSON.stringify(data)}});
    const json=await r.json();
    if(!r.ok)throw Error(json.error);
    return json;
  };
  const action=async(method,args=[],expected)=>(await request('action',{method,args,expected})).result;
  await action('connectAgent',['codex',{sourceDirs:[source]}]);
  const state=await request('state');
  const alpha=state.skills.find(s=>s.name==='alpha');
  const beta=state.skills.find(s=>s.name==='beta');
  const helper=state.catalog.items.find(s=>s.name==='helper');
  return {request,action,state,alpha,beta,helper,plugin,inventory,home,root,a,b,
    restart:async()=>{await server.close();server=await start()},get manager(){return server.manager}};
}

test('快捷面板能按插件别名检索，复制前再次核对启用状态，清单异常时保留提示',async t=>{
  const {request,action,inventory,a}=await fixture(t);
  const state=await request('state?view=quick');
  const open=data=>createLibrary(data,'default','codex',true);
  const [plugin]=open(state).results({query:'tools@origin',category:'all'});
  assert.equal(plugin.readOnly,true);
  assert.equal(plugin.pluginName,'tools');
  assert.equal(plugin.version,'1');
  const copied=[];
  const invoke=()=>copySkills({state,action,items:[plugin],agentId:'codex',repoId:'default',copy:text=>copied.push(text)});
  await invoke();
  assert.ok(copied[0].includes(path.join(plugin.path,'SKILL.md')));
  inventory.skills.at(-1).enabled=false;
  a.enabled=false;
  await assert.rejects(invoke(),/停用/);
  assert.equal(copied.length,1);
  const updated=await request('state?view=quick');
  assert.equal(updated.catalog.items.some(s=>s.id===plugin.id),false);
  assert.equal(open(updated).items.some(s=>s.name==='alpha'),false);
  inventory.failure=true;
  await action('scan');
  const failed=await request('state?view=quick');
  assert.match(failed.catalog.warning,/清单超时/);
  assert.deepEqual(open(failed).items,[]);
});

test('copy preserves physical paths after changing category for every checked entry, validates inventory again and records only clipboard success',async t=>{
  const f=await fixture(t),{state,alpha,beta,helper,action,request}=f;
  const category=await action('createCategory',[{repoId:'default',name:'新位置'}]);
  await action('moveSkill',[alpha.id,category.id]);
  const copied=[];
  const invoke=(items,copy=str=>copied.push(str),call=action)=>copySkills({items,repoId:'default',agentId:'codex',state,action:call,copy});
  await invoke([helper,alpha]);
  const files=[...copied[0].matchAll(/技能文件：(.+)/g)].map(m=>m[1]);
  assert.equal(files.length,2);
  assert.equal(files[0],path.join(helper.path,'SKILL.md'));
  assert.equal(files[1],path.join(alpha.path,'SKILL.md'));
  assert.equal(f.manager.skill(alpha.id).categoryId,category.id);
  files.forEach(file=>fs.accessSync(file,fs.constants.R_OK));
  assert.equal((await request('state')).catalog.items.find(s=>s.id===helper.id).useCount,1);
  await assert.rejects(invoke([beta],()=>{throw Error('剪贴板写入失败')}),/剪贴板/);
  assert.equal(f.manager.skill(beta.id).lastUsedAt,undefined);
  f.a.enabled=false;
  await assert.rejects(invoke([beta,alpha]),/alpha.*停用/);
  f.a.enabled=true;
  f.inventory.failure=true;
  await assert.rejects(invoke([alpha,beta]),/alpha.*待确认.*beta.*待确认/);
  f.inventory.failure=false;
  assert.equal(copied.length,1);
  assert.equal(f.manager.skill(alpha.id).useCount,1);
  await assert.rejects(invoke([beta],str=>copied.push(str),(m,args)=>m==='recordUsage'?Promise.reject(Error('磁盘已满')):action(m,args)),/已复制.*磁盘已满/);
  assert.equal(copied.length,2);
  await action('trashSkills',[[alpha.id]]);
  await assert.rejects(invoke([helper,alpha]),/helper.*alpha/);
  assert.equal(copied.length,2);
  assert.equal(f.manager.skill(beta.id).lastUsedAt,undefined);
});

test('confirmation rejects changed targets and a different agent binding even with a readable directory',async t=>{
  const f=await fixture(t),{state,alpha,action}=f;
  const expected=expectedScope(state,[alpha]);
  const category=await action('createCategory',[{repoId:'default',name:'新位置'}]);
  await action('moveSkill',[alpha.id,category.id]);
  await assert.rejects(action('trashSkills',[[alpha.id]],expected),/重新确认/);
  const repo=await action('createRepo',['另一个']);
  await action('bindAgent',['codex',repo.id]);
  await assert.rejects(copySkills({items:[alpha],repoId:'default',agentId:'codex',state,action,copy:()=>assert.fail()}),/关联已变化/);
  assert.ok(fs.existsSync(f.manager.skill(alpha.id).path));
});

test('favorites and successful uses survive plugin absence, disable, upgrades and restart, but stay with their source',async t=>{
  const f=await fixture(t),{state,action,plugin,inventory,request}=f;
  const item=state.catalog.items.find(s=>s.source==='plugin');
  const active=async()=> (await request('state')).catalog.items.filter(s=>s.source==='plugin');
  const before=f.manager.db.prepare('SELECT json FROM state').get().json;
  await action('updatePersonal',[item.id,{favorite:true}]);
  const time=await action('recordUsage',[[item.id,item.id]]);
  assert.equal(f.manager.db.prepare('SELECT json FROM state').get().json,before);
  inventory.skills.at(-1).enabled=false;
  await action('scan');
  inventory.skills.pop();
  await action('scan');
  await f.restart();
  inventory.skills.push(plugin('2'),plugin('2','other'));
  await action('scan');
  const rows=await active(),current=rows.find(s=>s.id===item.id),other=rows.find(s=>s.id!==item.id);
  assert.deepEqual([current.favorite,current.lastUsedAt,current.useCount],[true,time,1]);
  assert.ok(!other.favorite&&!other.lastUsedAt&&!other.useCount);
  await action('recordUsage',[item.id]);
  await f.restart();
  assert.equal((await active()).find(s=>s.id===item.id).useCount,2);
});

test('采用磁盘版本时同时核对正文和草稿，只移除已确认的草稿',async t=>{
  const {alpha,action,request}=await fixture(t);
  const url='editor?id='+alpha.id,first=await request(url);
  const draft={skillId:alpha.id,id:randomUUID(),original:first.body,version:first.version,revision:0,body:'个人修改'};
  const a=await action('saveDraft',[draft]);
  const b=await action('saveDraft',[{...draft,id:randomUUID()}]);
  const next=await action('saveDraft',[{...draft,...a,body:'另一窗口的修改'}]);
  await action('editSkill',[alpha.id,text('changed'),first.version]);
  const changed=await action('adoptDisk',[alpha.id,first.version,next]);
  assert.equal(changed.body,text('changed'));
  assert.equal(changed.drafts.length,2);
  await assert.rejects(action('adoptDisk',[alpha.id,changed.version,a]),/另一窗口/);
  assert.equal((await request(url+'&draft='+a.id)).draft.body,'另一窗口的修改');
  const accepted=await action('adoptDisk',[alpha.id,changed.version,next]);
  assert.equal(accepted.body,changed.body);
  assert.deepEqual(accepted.drafts.map(item=>item.id),[b.id]);
  assert.deepEqual((await request(url)).drafts,accepted.drafts);
});

test('two drafts survive relocation and restart, conflict on stale updates and are removed individually with a successful save',async t=>{
  const f=await fixture(t),{alpha,action,request}=f;
  const url='editor?id='+alpha.id,first=await request(url);
  const input={skillId:alpha.id,original:first.body,version:first.version,revision:0};
  const a=await action('saveDraft',[{...input,id:randomUUID(),body:'草稿一'}]);
  const b=await action('saveDraft',[{...input,id:randomUUID(),body:'草稿二'}]);
  assert.doesNotMatch(JSON.stringify(await request('state')),/草稿一|草稿二/);
  const category=await action('createCategory',[{repoId:'default',name:'新位置'}]);
  await action('moveSkill',[alpha.id,category.id]);
  await f.restart();
  const disk=path.join(f.manager.skill(alpha.id).path,'SKILL.md');
  assert.equal((await request(url+'&draft='+a.id)).draft.body,'草稿一');
  assert.equal((await request(url+'&draft='+b.id)).draft.body,'草稿二');
  const next=await action('saveDraft',[{...input,...a,body:'新的草稿'}]);
  await assert.rejects(action('saveDraft',[{...input,...a,body:'旧修改'}]),/另一窗口/);
  await assert.rejects(action('editSkill',[alpha.id,text('stale'),first.version,a]),/另一窗口/);
  assert.equal(fs.readFileSync(disk,'utf8'),first.body);
  fs.writeFileSync(disk,'---\nname: ');
  const broken=await request(url);
  assert.equal(broken.body,'---\nname: ');
  await assert.rejects(action('editSkill',[alpha.id,text('change'),first.version,next]),/正文已变化/);
  fs.writeFileSync(disk,text('another'));
  await assert.rejects(action('editSkill',[alpha.id,text('change'),broken.version,next]),/正文已变化/);
  assert.equal((await request(url)).drafts.length,2);
  await action('editSkill',[alpha.id,text('merged'),(await request(url)).version,next]);
  assert.equal(fs.readFileSync(disk,'utf8'),text('merged'));
  assert.deepEqual((await request(url)).drafts.map(s=>s.id),[b.id]);
  await action('discardDraft',[alpha.id,b]);
  assert.equal((await request(url)).draft,null);
});

test('a pre-0.14 database is backed up once and old times migrate without assumed counts or changes to recovery records',t=>{
  const {root,home}=setup(t);
  fs.mkdirSync(root);
  const file=path.join(root,'manager.sqlite'),db=new DatabaseSync(file);
  const item={id:'plugin',favorite:true,lastUsedAt:1234,readOnly:true,repoId:'default'};
  const legacy={repos:[{id:'default'}],skills:[{id:'one',manual:true,lastUsedAt:1200}],agents:[{id:'x',repoId:'default'}],categories:[],refs:[],
    trash:[{id:'two',favorite:true,nestedEntries:[]}],catalog:{repoId:'default',items:[item]},organizations:[{id:'restore',inverse:{args:['a']}}]};
  db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY,json TEXT NOT NULL);CREATE TABLE reviews(id TEXT PRIMARY KEY,repo TEXT,summary TEXT,data TEXT)');
  db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(legacy));
  db.prepare('INSERT INTO reviews VALUES(?,?,?,?)').run('r','default','{}','{"rollback":"备份"}');
  db.close();
  for(let i=0;i<2;i++) {
    const m=new Manager({root,home});
    assert.deepEqual(m.state.catalog.items,[{...item,useCount:0}]);
    assert.equal(m.state.skills[0].manual,true);
    assert.equal(m.state.skills[0].useCount,0);
    assert.deepEqual(m.state.agents,legacy.agents);
    assert.deepEqual(m.state.organizations,legacy.organizations);
    assert.deepEqual(m.state.trash,legacy.trash);
    assert.equal(m.db.prepare('SELECT data FROM reviews').get().data,'{"rollback":"备份"}');
    m.close();
  }
  const files=fs.readdirSync(path.join(root,'backups'));
  assert.equal(files.length,1);
  const backup=new DatabaseSync(path.join(root,'backups',files[0]),{readOnly:true});
  assert.deepEqual(JSON.parse(backup.prepare('SELECT json FROM state').get().json),legacy);
  backup.close();
});

test('a changed branch or target during confirmation blocks the move, including a newly added skill',async t=>{
  const {action,request,manager,inventory}=await fixture(t);
  const from=await action('createCategory',[{repoId:'default',name:'起点'}]);
  const to=await action('createCategory',[{repoId:'default',name:'目标'}]);
  const state=await request('state'),expected=expectedScope(state,[]);
  const move=()=>action('organize',[{method:'updateCategory',args:[from.id,{parentId:to.id}]}],expected);
  inventory.skills.push(install(path.join(manager.repo('default').path,from.name,'new'),'new'));
  await action('scan');
  await assert.rejects(move(),/分类内的技能已变化/);
  await action('updateCategory',[to.id,{name:'目标改名'}]);
  await assert.rejects(move(),/目标分类已变化/);
  assert.equal(manager.category(from.id).parentId,null);
});

test('an empty repository still reports an unavailable Codex inventory',async t=>{
  const {root,home,source}=setup(t);
  const server=await startServer({root,home,watch:false,dispatch:false,inventory:async()=>{throw Error('清单超时')}});
  t.after(()=>server.close());
  server.manager.connectAgent('codex',{sourceDirs:[source]});
  const r=await fetch(server.url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':server.token},body:JSON.stringify({method:'scan'})});
  const {summary}= (await r.json()).result;
  assert.equal(summary.error,1);
  assert.match(summary.changes[0].reason,/清单超时/);
  assert.equal(summary.available,0);
});
