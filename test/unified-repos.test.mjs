import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';

function install(dir,slug,name=slug,body=name){
  fs.mkdirSync(path.join(dir,slug),{recursive:true});
  fs.writeFileSync(path.join(dir,slug,'SKILL.md'),`---\nname: ${name}\ndescription: 示例\n---\n${body}`);
}
function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-linked-')));
  const root=path.join(home,'store'),a=path.join(home,'agent-a'),b=path.join(home,'agent-b'),c=path.join(home,'agent-c');
  let m=new Manager({home,root});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const A=m.defaultRepoId,B=m.createRepo('乙').id,C=m.createRepo('丙').id;
  for(const [agent,repoId,source,name] of [['codex',A,a,'alpha'],['two',B,b,'beta'],['three',C,c,'gamma']]){
    install(source,name);
    m.connectAgent(agent,{sourceDirs:[source],repoId});
  }
  const rows=m.snapshot().skills;
  const [one,two,three]=[A,B,C].map(id=>rows.find(s=>s.repoId===id));
  return {m,home,a,b,c,A,B,C,one,two,three,restart(){m.close();m=new Manager({home,root});return m}};
}
const entries=dir=>fs.readdirSync(dir).sort();
const inventory=(s,enabled=true)=>({path:path.join(s.path,'SKILL.md'),name:s.name,description:s.description,enabled,scope:'user'});

test('the chosen repositories share links, preserve new skill ownership and detach without copying files',t=>{
  const f=fixture(t),{m,a,b,c,A,B,C,one,two}=f;
  const refs=m.snapshot().refs;
  assert.deepEqual(m.setUnifiedRepos([A,B]),{repoIds:[A,B]});
  assert.equal(fs.realpathSync(path.join(a,'beta')),two.path);
  assert.equal(fs.realpathSync(path.join(b,'alpha')),one.path);
  assert.deepEqual(entries(c),['gamma']);
  const next=f.restart();
  assert.deepEqual(next.snapshot().unifiedRepoIds,[A,B]);
  install(b,'new');
  next.scan();
  assert.equal(next.snapshot().skills.length,4);
  const fresh=next.snapshot().skills.find(s=>s.name==='new');
  assert.equal(fresh.repoId,B);
  assert.equal(fs.realpathSync(path.join(a,'new')),fresh.path);
  next.moveSkill(fresh.id,next.createCategory({repoId:B,name:'分类'}).id);
  assert.equal(fs.realpathSync(path.join(a,'new')),next.skill(fresh.id).path);
  next.setUnifiedRepos([B,C]);
  assert.deepEqual(entries(a),['alpha']);
  assert.deepEqual(entries(b),['beta','gamma','new']);
  assert.deepEqual(entries(c),entries(b));
  next.setUnifiedRepos([]);
  next.scan();
  assert.deepEqual(entries(b),['beta','new']);
  assert.deepEqual(entries(c),['gamma']);
  assert.deepEqual(next.snapshot().refs.filter(r=>r.skillId!==fresh.id),refs);
  assert.equal(next.snapshot().referenceIssues.length,0);
});

test('an independent connection is atomic and binding respects the current group',t=>{
  const {m,home,a,A,B,C}=fixture(t);
  const source=path.join(home,'separate');
  install(source,'delta');
  assert.throws(()=>m.connectAgent('four',{sourceDirs:[a],independentRepoName:'独立仓库'}));
  assert.equal(m.snapshot().repos.length,3);
  assert.throws(()=>m.connectAgent('four',{sourceDirs:[source],repoId:B,independentRepoName:'另一个仓库'}));
  const agent=m.connectAgent('four',{sourceDirs:[source],independentRepoName:'独立仓库'});
  assert.equal(m.repo(agent.repoId).name,'独立仓库');
  assert.deepEqual(entries(source),['delta']);
  assert.deepEqual(entries(a),['alpha']);
  m.setUnifiedRepos([A,B]);
  m.bindAgent('four',A);
  assert.deepEqual(entries(source),['alpha','beta']);
  m.bindAgent('four',C);
  assert.deepEqual(entries(source),['gamma']);
  m.bindAgent('four',agent.repoId);
  assert.deepEqual(entries(source),['delta']);
});

test('same-name versions remain distinct, external replacements block detach and roll back the change',t=>{
  const {m,a,b,A,B,one}=fixture(t);
  install(b,'alpha','alpha','Different body');
  m.scan();
  const owned=fs.realpathSync(path.join(b,'alpha'));
  m.setUnifiedRepos([A,B]);
  m.scan();
  assert.equal(fs.realpathSync(path.join(b,'alpha')),owned);
  for(const dir of [a,b]){
    const paths=entries(dir).filter(name=>name.startsWith('alpha')).map(name=>fs.realpathSync(path.join(dir,name)));
    assert.deepEqual(new Set(paths),new Set([one.path,owned]));
  }
  const incoming=m.snapshot().refs.find(r=>r.skillId===one.id&&r.agentId==='two').path;
  fs.unlinkSync(incoming);
  fs.mkdirSync(incoming);
  assert.throws(()=>m.setUnifiedRepos([]));
  assert.deepEqual(m.snapshot().unifiedRepoIds,[A,B]);
  assert.ok(fs.existsSync(path.join(a,'beta')));
  assert.ok(fs.lstatSync(incoming).isDirectory());
});

test('invalid selections and cross-repository operations outside a group leave all data intact',t=>{
  const {m,A,B,one,two,three}=fixture(t);
  const before=m.snapshot();
  for(const ids of [[A],[A,A],[A,'unknown'],null,{}])assert.throws(()=>m.setUnifiedRepos(ids));
  assert.deepEqual(m.snapshot(),before);
  assert.throws(()=>m.trashSkills([one.id,two.id]));
  m.setUnifiedRepos([A,B]);
  assert.throws(()=>m.trashSkills([one.id,three.id]));
  assert.throws(()=>m.moveSkills([one.id,two.id],null));
  assert.equal(m.snapshot().trash.length,0);
});

test('mixed trash and restore observe current membership and maintain each original path',t=>{
  const {m,a,b,A,B,one,two}=fixture(t);
  const ids=[one.id,two.id];
  m.setUnifiedRepos([A,B]);
  m.trashSkills(ids);
  assert.deepEqual(entries(a),[]);
  assert.deepEqual(entries(b),[]);
  m.restoreSkills(ids);
  assert.deepEqual(entries(a),['alpha','beta']);
  assert.deepEqual(entries(a),entries(b));
  assert.equal(m.skill(one.id).path,one.path);
  assert.equal(m.skill(two.id).path,two.path);
  m.trashSkills(ids);
  m.setUnifiedRepos([]);
  assert.throws(()=>m.restoreSkills(ids));
  m.restoreSkills([one.id]);
  m.restoreSkills([two.id]);
  m.scan();
  assert.deepEqual(entries(a),['alpha']);
  assert.deepEqual(entries(b),['beta']);
});

test('Codex catalog resolves linked skills as managed, preserves host-only plugins, hides disabled skills and respects detach',t=>{
  const {m,a,b,c,A,B,C,one,two,three,home}=fixture(t);
  const pluginPath=path.join(home,'plugin');
  install(pluginPath,'package');
  const plugin={...inventory({path:path.join(pluginPath,'package'),name:'package'}),pluginId:'package@local'};
  syncCatalog(m,A,{skills:[inventory(one,false),plugin]});
  m.setUnifiedRepos([A,B,C]);
  assert.deepEqual(entries(b),['beta','gamma']);
  assert.deepEqual(entries(c),['beta','gamma']);
  syncCatalog(m,A,{skills:[inventory(one,false),inventory(two),inventory(three),plugin]});
  const job=m.claim('two','session');
  syncCatalog(m,A,{skills:[inventory(one,true),inventory(two,false),inventory(three),plugin]});
  assert.equal(m.snapshot().catalog.repoId,A);
  assert.deepEqual(m.snapshot().catalog.items.map(x=>x.name),['package']);
  assert.deepEqual(entries(a),['alpha','beta','gamma']);
  assert.deepEqual(entries(b),['alpha','beta','gamma']);
  assert.deepEqual(entries(c),['alpha','gamma']);
  assert.equal(m.skill(two.id).codexStatus,'disabled');
  assert.equal(m.activeBatch(job.id,job.lease),null);
  m.setUnifiedRepos([A,C]);
  assert.equal(m.skill(two.id).codexStatus,undefined);
  syncCatalog(m,A,{skills:[inventory(one),inventory(two),inventory(three),plugin]});
  assert.deepEqual(m.snapshot().catalog.items.map(x=>x.name),['package']);
  assert.deepEqual(entries(b),['beta']);
});

test('a missing home reference is reserved while a like-named skill is being shared',t=>{
  const {m,a,b,A,B,one,two}=fixture(t);
  install(b,'alpha','alpha','different');
  m.scan();
  fs.unlinkSync(path.join(a,'alpha'));
  syncCatalog(m,A,{skills:[]});
  m.setUnifiedRepos([A,B]);
  assert.equal(fs.existsSync(path.join(a,'alpha')),false);
  assert.equal(m.snapshot().refs.filter(r=>r.path===path.join(a,'alpha')).length,1);
  const other=m.snapshot().skills.find(s=>s.repoId===B&&s.id!==two.id);
  assert.ok(fs.existsSync(path.join(a,'alpha--'+other.id.slice(0,8))));
  assert.equal(m.skill(one.id).codexStatus,'missing');
  m.setUnifiedRepos([]);
  assert.equal(m.snapshot().referenceIssues.length,1);
});

test('fresh agents joining an existing group give their home repository the original directory name',t=>{
  const {m,home,b,A,B}=fixture(t);
  install(b,'alpha','alpha','different');
  m.scan();
  m.setUnifiedRepos([A,B]);
  const shared=path.join(home,'new-agent');
  m.connectAgent('new-agent',{sourceDirs:[shared],repoId:B});
  assert.equal(fs.realpathSync(path.join(shared,'alpha')),fs.realpathSync(path.join(b,'alpha')));
  m.setUnifiedRepos([]);
  assert.deepEqual(entries(shared),['alpha','beta']);
});

test('rollback after a partial link creation preserves prior membership and every root',t=>{
  const {m,a,b,c,A,B,C}=fixture(t);
  m.setUnifiedRepos([A,B]);
  const existing=m.snapshot();
  const links=[a,b,c].map(entries);
  const link=m.link.bind(m);
  m.link=(p,target)=>{if(p.startsWith(c+path.sep))throw Error('test write failed');link(p,target)};
  assert.throws(()=>m.setUnifiedRepos([B,C]),/test write failed/);
  assert.deepEqual(m.snapshot(),existing);
  assert.deepEqual([a,b,c].map(entries),links);
  assert.ok(existing.refs.every(r=>fs.readlinkSync(r.path)===r.target));
});

test('a new independent repository can join selected peers in the connection transaction',t=>{
  const {m,a,b,c,A,B,C,home}=fixture(t);
  const source=path.join(home,'four');
  install(source,'delta');
  const four=m.connectAgent('four',{sourceDirs:[source],independentRepoName:'四号',unifyWith:[B,C]});
  assert.deepEqual(m.snapshot().unifiedRepoIds,[B,C,four.repoId]);
  assert.deepEqual(entries(a),['alpha']);
  for(const dir of [b,c,source])assert.deepEqual(entries(dir),['beta','delta','gamma']);
  const five=m.connectAgent('five',{sourceDirs:[path.join(home,'five')],independentRepoName:'五号',unifyWith:[B,C,four.repoId,A]});
  assert.deepEqual(m.snapshot().unifiedRepoIds,[B,C,four.repoId,A,five.repoId]);
  assert.deepEqual(entries(a),['alpha','beta','delta','gamma']);
});

test('invalid join selections never drop existing members, create a repo, or migrate the selected source',t=>{
  const {m,home,a,b,A,B,C}=fixture(t);
  m.setUnifiedRepos([A,B]);
  const source=path.join(home,'four');
  install(source,'delta');
  const before=m.snapshot();
  for(const unifyWith of [[],[A],[B,C],[A,B,A],[A,B,'unknown'],{},null]){
    assert.throws(()=>m.connectAgent('four',{sourceDirs:[source],independentRepoName:'四号',unifyWith}));
  }
  assert.throws(()=>m.connectAgent('four',{sourceDirs:[source],repoId:C,unifyWith:[A,B]}));
  assert.deepEqual(m.snapshot(),before);
  assert.ok(fs.lstatSync(path.join(source,'delta')).isDirectory());
  assert.deepEqual(entries(a),['alpha','beta']);
  assert.deepEqual(entries(b),['alpha','beta']);
});
