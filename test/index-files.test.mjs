import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Manager} from '../src/core.mjs';
import {publishIndex,readIndex} from '../src/index-files.mjs';

const overview='总索引.md',domain='domain-0123456789abcdef01234567.md';
const empty={domains:[],rules:[]};
const request=(patch={})=>({repoId:'default',agentId:'codex',revision:0,
  settings:structuredClone(empty),files:{[overview]:'总索引一',[domain]:'手册一'},...patch});
const update=()=>request({revision:1,files:{[overview]:'总索引二','新领域.md':'手册二'}});
const read=m=>readIndex(m,'default','codex');
const contents=dir=>Object.fromEntries(fs.readdirSync(dir).map(file=>[file,fs.readFileSync(path.join(dir,file),'utf8')]));

function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'技能 索引-')));
  const root=path.join(home,'application','data'),m=new Manager({home,root});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  return m;
}

test('read is pure and repeating a publication reuses verified files and the SQLite revision',t=>{
  const m=setup(t),parent=path.join(m.root,'indexes'),before=m.state.lastTx;
  assert.deepEqual(read(m),{revision:0,settings:empty,path:''});
  assert.equal(m.state.lastTx,before);
  assert(!fs.existsSync(parent));
  const input=request(),saved=publishIndex(m,input),dir=path.dirname(saved.path);
  assert.equal(path.dirname(dir),parent);
  assert.equal(path.basename(saved.path),overview);
  assert.equal(saved.revision,1);
  assert.deepEqual(contents(dir),input.files);
  const tx=m.state.lastTx,stat=file=>fs.statSync(file,{bigint:true}).ctimeNs;
  const times=[parent,dir,saved.path,path.join(dir,domain)].map(stat);
  input.settings.domains.push({id:'外部修改'});
  read(m).settings.rules.push({id:'外部修改'});
  assert.deepEqual(read(m),{...saved,settings:empty});
  const same=request({revision:1,files:{[domain]:'手册一',[overview]:'总索引一'}});
  assert.deepEqual(publishIndex(m,same),saved);
  assert.equal(m.state.lastTx,tx);
  assert.deepEqual([parent,dir,saved.path,path.join(dir,domain)].map(stat),times);
  const settings={domains:[{id:'x',condition:'暂时无技能'}],rules:[]};
  const changed=publishIndex(m,{...same,settings});
  assert.deepEqual(changed,{...saved,revision:2});
  assert.deepEqual([parent,dir,saved.path,path.join(dir,domain)].map(stat),times);
  m.reloadCommittedState();
  assert.deepEqual(read(m),{...changed,settings});
});

test('each repository and Agent has its own stable directory, settings and revision',t=>{
  const m=setup(t);
  const saved=publishIndex(m,request()),dir=path.dirname(saved.path);
  const local=publishIndex(m,request({agentId:''}));
  const other=publishIndex(m,request({repoId:'../../其他仓库',agentId:'../codex'}));
  assert.equal(new Set([local.path,other.path,saved.path]).size,3);
  assert.equal(path.dirname(path.dirname(other.path)),path.join(m.root,'indexes'));
  const newer=publishIndex(m,update());
  assert.deepEqual(newer,{...saved,revision:2});
  assert.throws(()=>publishIndex(m,request({revision:1})),/版本|更新|变化/);
  assert.deepEqual(contents(dir),update().files);
  assert.deepEqual(contents(path.dirname(local.path)),request().files);
  assert.deepEqual(readIndex(m,'default',''),{...local,settings:empty});
  assert.deepEqual(readIndex(m,'../../其他仓库','../codex'),{...other,settings:empty});
});

test('invalid documents are rejected before creating any output',t=>{
  const m=setup(t),before=m.state.lastTx;
  const bad=['SKILL.md','skill.md','../文件.md','目录/文件.md','目录\\文件.md','文件\0.md','文件.txt'];
  for(const files of [{},[],null,{[overview]:1},{[overview]:'\uD800'},
    ...bad.map(name=>({[overview]:'手册',[name]:'非法'}))]){
    assert.throws(()=>publishIndex(m,request({files})),/索引|文件|手册/);
  }
  assert.equal(m.state.lastTx,before);
  assert(!fs.existsSync(path.join(m.root,'indexes')));
});

test('a stale Manager cannot overwrite revisions saved by another window',t=>{
  const m=setup(t),stale=new Manager({root:m.root,home:m.home});
  t.after(()=>stale.close());
  const saved=publishIndex(m,request());
  assert.throws(()=>publishIndex(stale,request({agentId:'other'})),/版本/);
  m.reloadCommittedState();
  assert.deepEqual(read(m),{...saved,settings:empty});
});

test('external changes block both reuse and replacement until the directory is moved aside',t=>{
  const m=setup(t),saved=publishIndex(m,request()),dir=path.dirname(saved.path);
  const local=path.join(dir,domain),tx=m.state.lastTx;
  const blocked=()=>{
    for(const input of [request({revision:1}),update()])
      assert.throws(()=>publishIndex(m,input),/索引目录/);
    assert.equal(m.state.lastTx,tx);
    assert.deepEqual(read(m),{...saved,settings:empty});
  };
  const foreign=path.join(dir,'私人笔记.txt');
  fs.writeFileSync(foreign,'保留');
  blocked();
  assert.equal(fs.readFileSync(foreign,'utf8'),'保留');
  fs.unlinkSync(foreign);
  fs.writeFileSync(local,'手册改');
  blocked();
  assert.equal(fs.readFileSync(local,'utf8'),'手册改');
  fs.renameSync(local,path.join(m.home,'我的手册'));
  blocked();
  fs.writeFileSync(local,request().files[domain]);
  blocked();
  const moved=path.join(m.home,'另存目录');
  fs.renameSync(dir,moved);
  const rebuilt=publishIndex(m,request({revision:1}));
  assert.deepEqual(rebuilt,{...saved,revision:2});
  assert.deepEqual(contents(dir),request().files);
  assert.deepEqual(contents(moved),request().files);
  assert.equal(fs.readFileSync(path.join(m.home,'我的手册'),'utf8'),'手册改');
});

test('neither a replacement directory nor links with the same contents are owned',t=>{
  const m=setup(t),saved=publishIndex(m,request()),dir=path.dirname(saved.path);
  const root=path.dirname(dir),external=path.join(m.home,'外部');
  const blocked=()=>assert.throws(()=>publishIndex(m,update()),/变化|替换/);
  const original=path.join(m.home,'原文件');
  fs.linkSync(saved.path,original);
  blocked();
  fs.unlinkSync(saved.path);
  fs.symlinkSync(original,saved.path);
  blocked();
  assert.equal(fs.readlinkSync(saved.path),original);
  fs.unlinkSync(saved.path);
  fs.renameSync(original,saved.path);
  fs.renameSync(dir,external);
  fs.symlinkSync(external,dir);
  blocked();
  assert.equal(fs.readlinkSync(dir),external);
  fs.unlinkSync(dir);
  fs.mkdirSync(dir);
  for(const file of [overview,domain])fs.renameSync(path.join(external,file),path.join(dir,file));
  blocked();
  fs.rmdirSync(external);
  fs.renameSync(root,external);
  fs.symlinkSync(external,root);
  blocked();
  assert.equal(fs.readlinkSync(root),external);
  fs.unlinkSync(root);
  fs.mkdirSync(root);
  assert.throws(()=>publishIndex(m,request({agentId:'other'})),/根目录/);
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.deepEqual(contents(path.join(external,path.basename(dir))),request().files);
});

test('a symbolic link at the first publication root cannot redirect a write',t=>{
  const m=setup(t),foreign=path.join(m.home,'外部目录');
  fs.mkdirSync(foreign);
  fs.symlinkSync(foreign,path.join(m.root,'indexes'));
  assert.throws(()=>publishIndex(m,request()),/根目录/);
  assert.deepEqual(fs.readdirSync(foreign),[]);
});

test('a redirected Manager root is rejected before the first directory or journal write',t=>{
  const m=setup(t),app=path.dirname(m.root),foreign=path.join(m.home,'外部目录','data');
  fs.mkdirSync(foreign,{recursive:true});
  fs.renameSync(app,path.join(m.home,'原数据'));
  fs.symlinkSync(path.dirname(foreign),app);
  const before=fs.statSync(foreign,{bigint:true}).mtimeNs;
  assert.throws(()=>publishIndex(m,request()),/根目录/);
  assert.equal(fs.statSync(foreign,{bigint:true}).mtimeNs,before);
});

test('a preexisting unregistered directory is not replaced or archived',t=>{
  const sample=setup(t),m=setup(t);
  const dir=path.dirname(publishIndex(sample,request()).path);
  const parent=path.join(m.root,'indexes'),occupied=path.join(parent,path.basename(dir));
  fs.mkdirSync(occupied,{recursive:true});
  fs.writeFileSync(path.join(occupied,overview),'原件');
  assert.throws(()=>publishIndex(m,request()),/占用/);
  assert.deepEqual(contents(occupied),{[overview]:'原件'});
  assert.deepEqual(fs.readdirSync(parent),[path.basename(dir)]);
});

test('a database failure restores the original directory and leaves no partial publication',t=>{
  const m=setup(t),save=m.save;
  const fail=()=>{throw Error('数据库故障')};
  m.save=fail;
  assert.throws(()=>publishIndex(m,request()),/数据库故障/);
  assert.equal(read(m).revision,0);
  assert(!fs.existsSync(m.journal));
  assert(!fs.existsSync(path.join(m.root,'indexes')));
  m.save=save;
  const saved=publishIndex(m,request()),dir=path.dirname(saved.path),inode=fs.statSync(dir).ino;
  m.save=fail;
  assert.throws(()=>publishIndex(m,update()),/数据库故障/);
  assert.deepEqual(read(m),{...saved,settings:empty});
  assert.equal(fs.statSync(dir).ino,inode);
  assert.deepEqual(contents(dir),request().files);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)),[path.basename(dir)]);
  assert(!fs.existsSync(m.journal));
});

test('replaying a first-publication rollback after the new root was removed is harmless',t=>{
  const m=setup(t),unlink=fs.unlinkSync;
  const interrupted=t.mock.method(fs,'unlinkSync',file=>{
    if(file===m.journal)throw Error('清理中断');
    unlink(file);
  });
  m.save=()=>{throw Error('数据库故障')};
  assert.throws(()=>publishIndex(m,request()),/清理中断/);
  assert(fs.existsSync(m.journal));
  assert(!fs.existsSync(path.join(m.root,'indexes')));
  interrupted.mock.restore();
  m.reloadCommittedState();
  assert.equal(read(m).revision,0);
  assert(!fs.existsSync(m.journal));
});

function crash(t,phase,intervene){
  const m=setup(t),saved=publishIndex(m,request()),dir=path.dirname(saved.path);
  const {home,root}=m;
  m.close();
  const code=`
    import fs from 'node:fs';
    import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url).href)};
    import {publishIndex} from ${JSON.stringify(new URL('../src/index-files.mjs',import.meta.url).href)};
    const {phase,dir,home,root,update}=${JSON.stringify({phase,dir,home,root,update:update()})};
    const m=new Manager({home,root});
    const rename=fs.renameSync,unlink=fs.unlinkSync;
    if(phase==='partial')fs.fsyncSync=()=>process.exit(78);
    let rollingBack=false;
    fs.renameSync=(from,to)=>{
      rename(from,to);
      if(phase==='archived'&&from===dir||phase==='restored'&&rollingBack&&to===dir)process.exit(78);
    };
    fs.unlinkSync=file=>{if(phase==='committed'&&file===m.journal)process.exit(78);unlink(file)};
    if(phase==='published')m.save=()=>process.exit(78);
    if(phase==='restored')m.save=()=>{rollingBack=true;throw Error('数据库故障')};
    publishIndex(m,update);
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,HOME:home}});
  assert.equal(result.status,78,result.stderr);
  assert(fs.existsSync(m.journal));
  intervene?.(dir,home);
  const restarted=new Manager({home,root});
  t.after(()=>restarted.close());
  assert(!fs.existsSync(restarted.journal));
  const committed=phase==='committed';
  assert.deepEqual(read(restarted),{...saved,revision:committed?2:1,settings:empty});
  assert.deepEqual(contents(dir),(committed?update():request()).files);
  return {restarted,dir};
}

for(const phase of ['archived','published','restored','committed']){
  test('process restart recovers a complete index after '+phase,t=>{
    const {dir,restarted}=crash(t,phase);
    const root=path.dirname(dir);
    assert(!fs.readdirSync(root).some(name=>name.startsWith('.pending-')));
    if(phase!=='committed'){
      assert.deepEqual(fs.readdirSync(root),[path.basename(dir)]);
      assert.equal(publishIndex(restarted,update()).revision,2);
    }else{
      const backup=fs.readdirSync(root).find(name=>name!==path.basename(dir));
      assert.deepEqual(contents(path.join(root,backup)),request().files);
    }
  });
}

test('recovery preserves files added, edited or replaced after an interrupted publication',t=>{
  const {restarted,dir}=crash(t,'published',(current,home)=>{
    fs.writeFileSync(path.join(current,'私人笔记.txt'),'保留');
    fs.writeFileSync(path.join(current,overview),'外部修改');
    const external=path.join(home,'原件');
    fs.writeFileSync(external,'原件');
    fs.unlinkSync(path.join(current,'新领域.md'));
    fs.symlinkSync(external,path.join(current,'新领域.md'));
  });
  const parent=path.dirname(dir),preserved=fs.readdirSync(parent).find(name=>name!==path.basename(dir));
  const kept=path.join(parent,preserved);
  assert.deepEqual(contents(kept),{[overview]:'外部修改','新领域.md':'原件','私人笔记.txt':'保留'});
  assert.equal(fs.readlinkSync(path.join(kept,'新领域.md')),path.join(restarted.home,'原件'));
  assert(restarted.state.events.some(event=>event.message.includes(kept)));
});

test('an interrupted draft without a durable file list never replaces the old edition',t=>{
  const {restarted,dir}=crash(t,'partial');
  const parent=path.dirname(dir),draft=fs.readdirSync(parent).find(name=>name!==path.basename(dir));
  assert(restarted.state.events.some(event=>event.message.includes(path.join(parent,draft))));
  assert.equal(publishIndex(restarted,update()).revision,2);
  assert.deepEqual(contents(dir),update().files);
});
