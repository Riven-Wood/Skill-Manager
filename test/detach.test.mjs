import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {Manager} from '../src/core.mjs';
import {previewDetach,detachAgent} from '../src/detach.mjs';

const body=(name,value='first')=>'---\nname: '+name+'\ndescription: test\n---\n'+value;
function make(dir,name){
  const p=path.join(dir,name);
  fs.mkdirSync(path.join(p,'bin'),{recursive:true});
  fs.writeFileSync(path.join(p,'SKILL.md'),body(name));
  fs.writeFileSync(path.join(p,'bin','run'),'initial',{mode:0o751});
  fs.symlinkSync('bin/run',path.join(p,'tool'));
  return p;
}

function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-detach-')));
  const options={home,root:path.join(home,'data')};
  let m=new Manager(options);
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const a=path.join(home,'a'),b=path.join(home,'b');
  const one=make(a,'one'),two=make(a,'two');
  m.connectAgent('a',{sourceDirs:[a]});
  const plan=(mode='keep')=>previewDetach(m,{agentId:'a',mode});
  const confirm=({previewId,mode},paths)=>detachAgent(m,{agentId:'a',mode,previewId,paths});
  return {get m(){return m},home,options,a,b,one,two,plan,confirm,restart(){m.close();m=new Manager(options);return m}};
}

for(const mode of ['keep','restore','unlink']){
  for(const unified of [false,true])test('停止管理 · '+mode+(unified?' · 跨仓库':' · 同仓库'),t=>{
    const f=fixture(t),{m,a,b,one,two}=f;
    const first=m.state.skills.find(s=>s.name==='one');
    m.editSkill(first.id,body('one','latest'));
    fs.writeFileSync(path.join(one,'tool'),'new asset');
    make(a,'later');
    m.scan();
    make(b,'other');
    m.connectAgent('b',{sourceDirs:[b],...(unified?{independentRepoName:'Other',unifyWith:['default']}:{})});
    const batch=m.claim('a','test');
    const plan=f.plan(mode);
    assert.equal(plan.tasks[0].id,batch.id);
    assert.deepEqual(plan.items.find(i=>i.path===one).changes.sort(),['已修改 · SKILL.md','已修改 · bin/run']);
    assert.equal(plan.items.find(i=>i.name==='later').origin,'added');
    assert.equal(plan.items.find(i=>i.name==='other').origin,unified?'shared':'added');
    assert.ok(fs.lstatSync(one).isSymbolicLink());
    f.restart();
    const result=f.confirm(plan);
    assert.equal(result.results.length,4);
    const active=f.restart();
    active.scan();
    assert.deepEqual(active.state.agents.map(a=>a.id),['b']);
    assert.deepEqual(active.state.detachedAgents,['a']);
    assert.equal(active.state.refs.some(r=>r.agentId==='a'),false);
    assert.ok(active.state.skills.length===4);
    assert.throws(()=>active.applyClassification({batchId:batch.id,lease:batch.lease,assignments:[]}));
    assert.equal(fs.readFileSync(path.join(b,'one','SKILL.md'),'utf8'),body('one','latest'));
    assert.equal(fs.readFileSync(path.join(b,'one','tool'),'utf8'),'new asset');
    if(mode==='unlink')assert.deepEqual(fs.readdirSync(a),[]);
    else{
      assert.ok(fs.lstatSync(one).isDirectory());
      assert.ok(fs.lstatSync(two).isDirectory());
      assert.equal(fs.readFileSync(path.join(one,'SKILL.md'),'utf8'),body('one',mode==='keep'?'latest':'first'));
      assert.equal(fs.readFileSync(path.join(one,'tool'),'utf8'),mode==='keep'?'new asset':'initial');
      assert.equal(fs.readlinkSync(path.join(one,'tool')),'bin/run');
      assert.equal(fs.statSync(path.join(one,'tool')).mode&0o777,0o751);
      for(const name of ['other','later'])assert.equal(fs.existsSync(path.join(a,name)),mode==='keep');
      fs.writeFileSync(path.join(one,'tool'),'independent');
      assert.equal(fs.readFileSync(path.join(b,'one','tool'),'utf8'),'new asset');
    }
    assert.ok(fs.existsSync(plan.items.find(i=>i.path===one).backup));
  });
  test('共用加载目录拒绝单方退出 · '+mode,t=>{
    const f=fixture(t);
    f.m.connectAgent('b',{sourceDirs:[f.a]});
    const plan=f.plan(mode);
    assert.deepEqual(plan.roots[0].peers,['b']);
    assert.throws(()=>f.confirm(plan),/共用/);
    assert.equal(f.m.state.agents.length,2);
    assert.ok(fs.lstatSync(f.one).isSymbolicLink());
  });
}

test('退出时可选择副本，重新接入后仍保留首次备份',t=>{
  const f=fixture(t);
  f.m.editSkill(f.m.state.skills.find(s=>s.name==='one').id,body('one','edited'));
  f.confirm(f.plan(),[f.one]);
  assert.ok(fs.lstatSync(f.one).isDirectory());
  assert.equal(fs.existsSync(f.two),false);
  f.m.connectAgent('a',{sourceDirs:[f.a]});
  assert.deepEqual(f.m.state.detachedAgents,[]);
  f.confirm(f.plan('restore'));
  assert.equal(fs.readFileSync(path.join(f.one,'SKILL.md'),'utf8'),body('one'));
  assert.ok(fs.lstatSync(f.two).isDirectory());
});

test('更换仓库后还原首次接入的多个目录和相对链接，保留原仓库',t=>{
  const f=fixture(t);
  make(f.home,'external');
  fs.mkdirSync(f.b);
  fs.symlinkSync('../external',path.join(f.b,'linked'));
  const extra=path.join(f.home,'secondary');
  make(extra,'third');
  f.m.connectAgent('b',{sourceDirs:[f.b,extra]});
  const old=fs.realpathSync(path.join(f.b,'linked'));
  f.m.bindAgent('b',f.m.createRepo('新仓库').id);
  const plan=previewDetach(f.m,{agentId:'b',mode:'restore'});
  assert.equal(plan.roots.length,2);
  detachAgent(f.restart(),plan);
  assert.equal(fs.readlinkSync(path.join(f.b,'linked')),'../external');
  assert.ok(fs.lstatSync(path.join(extra,'third')).isDirectory());
  assert.ok(fs.existsSync(old));
});

test('缺少可靠首次记录的旧版 Agent 仍能退出但不能还原',t=>{
  const f=fixture(t);
  f.m.state.enrollments=[];
  assert.ok(f.plan('restore').roots[0].error);
  assert.throws(()=>f.confirm(f.plan('restore')),/旧版/);
  f.confirm(f.plan());
  assert.ok(fs.lstatSync(f.one).isDirectory());
});

for(const conflict of ['takeover','content','backup','backup-change','occupied','alias']){
  test('预览后的外部变化不会解除绑定或覆盖现有内容 · '+conflict,t=>{
    const f=fixture(t);
    const switched=conflict==='occupied';
    if(switched)f.m.bindAgent('a',f.m.createRepo('新仓库').id);
    const plan=f.plan('restore');
    const item=plan.items.find(i=>i.path===f.one);
    if(conflict==='takeover'||conflict==='alias'){
      fs.unlinkSync(f.one);
      fs.symlinkSync(conflict==='alias'?item.target:f.two,f.one);
    }
    if(conflict==='content')fs.writeFileSync(path.join(f.one,'tool'),'external');
    if(conflict==='backup')fs.renameSync(item.backup,path.join(f.home,'moved'));
    if(conflict==='backup-change')fs.writeFileSync(path.join(item.backup,'tool'),'changed');
    if(switched)fs.writeFileSync(f.one,'occupied');
    assert.throws(()=>f.confirm(plan));
    assert.equal(f.m.state.agents.length,1);
    if(switched)assert.equal(fs.readFileSync(f.one,'utf8'),'occupied');
    else{
      assert.ok(fs.lstatSync(f.two).isSymbolicLink());
      assert.equal(fs.readlinkSync(f.one),conflict==='takeover'?f.two:item.target);
    }
  });
}

test('恢复原链接前检查目标是否存在',t=>{
  const f=fixture(t);
  make(f.home,'external');
  fs.mkdirSync(f.b);
  fs.symlinkSync('../external',path.join(f.b,'linked'));
  f.m.connectAgent('b',{sourceDirs:[f.b]});
  const plan=previewDetach(f.m,{agentId:'b',mode:'restore'});
  fs.renameSync(path.join(f.home,'external'),path.join(f.home,'moved'));
  assert.throws(()=>detachAgent(f.m,plan),/链接目标/);
  assert.ok(fs.existsSync(path.join(f.b,'linked','SKILL.md')));
});

test('复制时空间不足及部分替换失败时保留全部原入口',t=>{
  const f=fixture(t);
  const copy=fs.cpSync,rename=fs.renameSync;
  for(const enospc of [true,false]){
    const plan=f.plan();
    let count=0;
    if(enospc)t.mock.method(fs,'cpSync',(...args)=>{
      if(++count===2)throw Object.assign(Error('test'),{code:'ENOSPC'});
      return copy(...args);
    });
    else t.mock.method(fs,'renameSync',(from,to)=>{
      if(to===f.two)throw Error('目标写入失败');
      return rename(from,to);
    });
    assert.throws(()=>f.confirm(plan),enospc?/空间不足/:/目标写入失败/);
    t.mock.restoreAll();
    assert.equal(f.m.state.agents.length,1);
    assert.deepEqual(fs.readdirSync(f.a).sort(),['one','two']);
    for(const ref of f.m.state.refs)assert.equal(fs.readlinkSync(ref.path),ref.target);
  }
});

test('停止过程中进程退出，重启后按事务日志恢复整批引用',t=>{
  const f=fixture(t),plan=f.plan();
  f.m.close();
  const worker=`
    import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url))};
    import {detachAgent} from ${JSON.stringify(new URL('../src/detach.mjs',import.meta.url))};
    const m=new Manager(${JSON.stringify(f.options)});
    import fs from 'node:fs';
    const move=fs.renameSync;
    fs.renameSync=(from,to)=>{move(from,to);if(to===${JSON.stringify(f.one)})process.exit(87)};
    detachAgent(m,${JSON.stringify(plan)});
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',worker],{encoding:'utf8',env:{...process.env,HOME:f.home}});
  assert.equal(result.status,87,result.stderr);
  assert.ok(fs.lstatSync(f.one).isDirectory());
  const recovered=f.restart();
  assert.equal(recovered.state.agents.length,1);
  assert.deepEqual(fs.readdirSync(f.a).sort(),['one','two']);
  for(const ref of recovered.state.refs)assert.equal(fs.readlinkSync(ref.path),ref.target);
  assert.ok(!fs.existsSync(recovered.journal));
});

test('退出中途发生外部接管时保留新文件并尽量恢复其余原链接',t=>{
  const f=fixture(t),plan=f.plan(),rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    const result=rename(from,to);
    if(to===f.one){
      fs.unlinkSync(f.two);
      fs.writeFileSync(f.two,'new owner');
    }
    return result;
  });
  assert.throws(()=>f.confirm(plan),/接管|替换/);
  assert.equal(fs.readFileSync(f.two,'utf8'),'new owner');
  assert.equal(fs.readlinkSync(f.one),plan.items[0].target);
  assert.equal(f.restart().state.agents.length,1);
});

test('失败前已被用户编辑的副本另外保留，重放已恢复日志不重复撤销',t=>{
  const f=fixture(t),plan=f.plan(),rename=fs.renameSync;
  let journal;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if(to===f.two){
      journal=fs.readFileSync(f.m.journal);
      fs.writeFileSync(path.join(f.one,'tool'),'other editor');
      throw Error('interruption');
    }
    return rename(from,to);
  });
  assert.throws(()=>f.confirm(plan),/interruption/);
  t.mock.restoreAll();
  const stored=fs.readdirSync(f.a).filter(name=>name.startsWith('.skill-manager-recovered-'));
  assert.equal(stored.length,1);
  assert.equal(fs.readFileSync(path.join(f.a,stored[0],'tool'),'utf8'),'other editor');
  for(const ref of f.m.state.refs)assert.equal(fs.readlinkSync(ref.path),ref.target);
  fs.writeFileSync(f.m.journal,journal);
  const recovered=f.restart();
  for(const ref of recovered.state.refs)assert.equal(fs.readlinkSync(ref.path),ref.target);
  assert.equal(fs.readFileSync(path.join(f.a,stored[0],'tool'),'utf8'),'other editor');
  assert.ok(!fs.existsSync(recovered.journal));
});

test('Codex 停用项不能直接复制或还原，可只撤回该项',t=>{
  const f=fixture(t);
  f.m.connectAgent('codex',{sourceDirs:[f.b]});
  const skill=f.m.state.skills.find(s=>s.name==='two');
  skill.codexStatus='disabled';
  const plan=previewDetach(f.m,{agentId:'codex'});
  assert.throws(()=>detachAgent(f.m,plan),/停用/);
  detachAgent(f.m,{...plan,paths:[path.join(f.b,'one')]});
  assert.ok(fs.lstatSync(path.join(f.b,'one')).isDirectory());
  assert.equal(fs.existsSync(path.join(f.b,'two')),false);
  assert.equal(fs.lstatSync(f.two).isSymbolicLink(),true);
});

test('旧清单重新接入不能把后来导入的副本视作首次原件',t=>{
  const f=fixture(t);
  f.m.state.enrollments=[];
  f.confirm(f.plan());
  f.m.connectAgent('a',{sourceDirs:[f.a]});
  assert.throws(()=>f.confirm(f.plan('restore')),/旧版/);
  assert.equal(f.restart().state.agents.length,1);
});

test('恢复链接时目标被外部修改，撤回已还原的链接并保留外部内容',t=>{
  const f=fixture(t),external=make(f.home,'external');
  fs.mkdirSync(f.b);
  const alias=path.join(f.b,'linked');
  fs.symlinkSync('../external',alias);
  f.m.connectAgent('b',{sourceDirs:[f.b],independentRepoName:'独立'});
  const original=fs.readlinkSync(alias);
  const plan=previewDetach(f.m,{agentId:'b',mode:'restore'});
  const link=fs.symlinkSync;
  t.mock.method(fs,'symlinkSync',(source,to,...args)=>{
    link(source,to,...args);
    if(to===alias&&source==='../external')fs.writeFileSync(path.join(external,'tool'),'other editor');
  });
  assert.throws(()=>detachAgent(f.m,plan),/链接目标发生变化/);
  assert.equal(fs.readlinkSync(alias),original);
  assert.equal(fs.readFileSync(path.join(external,'tool'),'utf8'),'other editor');
  assert.equal(f.restart().state.agents.length,2);
});

test('接入后新增项目的导入备份在预览后丢失，拒绝撤回入口',t=>{
  const f=fixture(t);
  make(f.a,'later');
  f.m.scan();
  const plan=f.plan('restore');
  const item=plan.items.find(i=>i.name==='later');
  fs.renameSync(item.importBackup,path.join(f.home,'moved'));
  assert.throws(()=>f.confirm(plan),/导入备份/);
  assert.equal(fs.readlinkSync(item.path),item.target);
});

test('退出 Codex 不干扰独立仓库中其他 Agent 已领取的分类任务',t=>{
  const f=fixture(t);
  make(f.b,'third');
  f.m.connectAgent('codex',{sourceDirs:[f.b],independentRepoName:'独立'});
  const batch=f.m.claim('a','local');
  const plan=previewDetach(f.m,{agentId:'codex'});
  assert.equal(plan.tasks.length,0);
  detachAgent(f.m,plan);
  const active=f.restart();
  active.applyClassification({batchId:batch.id,lease:batch.lease,
    assignments:batch.skills.map(s=>({skillId:s.id,categoryPath:['保留']}))});
  assert.equal(active.state.categories[0].name,'保留');
  assert.equal(active.state.skills.find(s=>s.slug==='one').categoryId,active.state.categories[0].id);
  assert.equal(fs.realpathSync(f.one),path.join(active.state.repos[0].path,'one'));
});
