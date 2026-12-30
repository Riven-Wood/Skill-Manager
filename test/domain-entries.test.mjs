import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Manager} from '../src/core.mjs';
import {metadata} from '../src/skill-files.mjs';
import {planEntry,installEntry,inspectEntry,withdrawEntry} from '../src/domain-entries.mjs';

function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'入口 测试-')));
  const m=new Manager({home,root:path.join(home,'application')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const directory=path.join(home,'skills');
  m.connectAgent('codex',{sourceDirs:[directory]});
  const manual=path.join(m.root,'专项手册.md');
  fs.writeFileSync(manual,'只读资料');
  const info={repoId:'default',agentId:'codex',domainId:'test',domainName:'写作',condition:'需要校对',
    manual,name:'test-entry',directory,command:"'node' 'cli.mjs' domain"};
  const install=()=>installEntry(m,info,planEntry(m,info).token);
  const withdraw=record=>withdrawEntry(m,record,inspectEntry(m,record).token);
  return {m,info,install,withdraw};
}

test('a pure preview publishes a registered Codex skill with only the trusted command',t=>{
  const {m,info,install,withdraw}=setup(t);
  info.domainName='写作: "名称"';
  info.condition='校对\n---\nname: other\n```\n$(false)\n```';
  const before=m.state.lastTx,plan=planEntry(m,info);
  assert.deepEqual(planEntry(m,info),plan);
  assert.equal(m.state.lastTx,before);
  assert(!fs.existsSync(path.join(m.root,'domain-entries')));
  assert(!fs.existsSync(plan.path));
  const r=install();
  assert.equal(r.path,plan.path);
  assert.equal(fs.readlinkSync(r.path),path.join(m.root,'domain-entries',r.id));
  const {name,body,description}=metadata(r.path);
  assert.equal(name,info.name);
  assert(description.includes(info.domainName)&&description.includes('校对'));
  assert(!body.includes(info.manual));
  const instructions=body.split('\n---\n').at(-1);
  assert(!instructions.includes('$(false)'));
  assert(instructions.includes('\n'+info.command+' '+r.id+'\n'));
  assert.throws(install);
  m.reloadCommittedState();
  assert.deepEqual(m.state.domainEntries,[r]);
  const current=inspectEntry(m,r);
  assert.equal(current.issue,'');
  assert(current.owned);
  withdraw(r);
  assert(!fs.lstatSync(r.path,{throwIfNoEntry:false}));
  assert(!fs.existsSync(path.join(r.target,'SKILL.md')));
  assert.equal(fs.readFileSync(info.manual,'utf8'),'只读资料');
  m.reloadCommittedState();
  assert.deepEqual(m.state.domainEntries,[]);
  assert.notEqual(install().id,r.id);
});

test('a permissions change alone neither transfers ownership nor blocks a new withdrawal preview',t=>{
  const {m,install,withdraw}=setup(t);
  const entry=install();
  for(const dir of [m.root,entry.directory,entry.target,path.dirname(entry.target)]){
    fs.chmodSync(dir,(fs.lstatSync(dir).mode^0o050)&0o777);
  }
  m.reloadCommittedState();
  const checked=inspectEntry(m,entry);
  assert.ok(checked.owned&&checked.token,checked.issue);
  assert.equal(checked.issue,'');
  withdraw(entry);
  assert.ok(!fs.lstatSync(entry.path,{throwIfNoEntry:false}));
  assert.ok(install().id!==entry.id);
});

test('confirmation binds the location, all supplied fields and both parent directories',t=>{
  const {m,info}=setup(t);
  const {path:location,token}=planEntry(m,info);
  for(const [key,value] of Object.entries(info))
    assert.throws(()=>installEntry(m,{...info,[key]:value+'x'},token));
  for(const name of ['../other','a/b','SKILL.md','..','test;rm','test\nentry'])
    assert.throws(()=>planEntry(m,{...info,name}));
  const parent=path.join(m.root,'domain-entries');
  fs.mkdirSync(parent);
  assert.throws(()=>installEntry(m,info,token));
  const next=planEntry(m,info);
  fs.renameSync(info.directory,info.directory+'-old');
  fs.mkdirSync(info.directory);
  assert.throws(()=>installEntry(m,info,next.token));
  assert.throws(()=>planEntry(m,info));
  fs.rmdirSync(info.directory);
  fs.renameSync(info.directory+'-old',info.directory);
  fs.writeFileSync(location,'原件');
  assert.throws(()=>planEntry(m,info));
  assert.equal(fs.readFileSync(location,'utf8'),'原件');
  fs.unlinkSync(location);
  fs.symlinkSync('missing',location);
  assert.throws(()=>planEntry(m,info));
  assert.equal(fs.readlinkSync(location),'missing');
  fs.unlinkSync(location);
  fs.rmdirSync(parent);
  fs.symlinkSync(m.home,parent);
  assert.throws(()=>planEntry(m,info));
});

for(const kind of ['absent','ordinary','same-target','foreign-target','source-moved']){
  test('withdrawal preserves an external takeover or a missing link: '+kind,t=>{
    const {m,info,install,withdraw}=setup(t),r=install();
    const old=inspectEntry(m,r);
    if(kind==='source-moved'){
      fs.renameSync(info.directory,info.directory+'-old');
      fs.mkdirSync(info.directory);
    }else fs.unlinkSync(r.path);
    if(kind==='ordinary'){
      fs.mkdirSync(r.path);
      fs.writeFileSync(path.join(r.path,'SKILL.md'),'用户原件');
    }
    if(kind==='same-target'||kind==='source-moved')fs.symlinkSync(r.target,r.path);
    if(kind==='foreign-target')fs.symlinkSync(m.home,r.path);
    const inode=fs.lstatSync(r.path,{throwIfNoEntry:false})?.ino;
    assert.throws(()=>withdrawEntry(m,r,old.token));
    const current=inspectEntry(m,r);
    assert(!current.owned&&current.issue);
    withdraw(r);
    assert.equal(fs.lstatSync(r.path,{throwIfNoEntry:false})?.ino,inode);
    if(kind==='ordinary')assert.equal(fs.readFileSync(path.join(r.path,'SKILL.md'),'utf8'),'用户原件');
    assert.deepEqual(m.state.domainEntries,[]);
    assert(!fs.existsSync(path.join(r.target,'SKILL.md')));
  });
}

for(const kind of ['extra','edited','same-bytes','symlink','replaced-directory','missing']){
  test('withdrawal never moves additional files or unverified entry contents: '+kind,t=>{
    const {m,install,withdraw}=setup(t),r=install();
    const old=inspectEntry(m,r),file=path.join(r.target,'SKILL.md');
    const text=fs.readFileSync(file,'utf8'),foreign=path.join(m.home,'外来文件');
    fs.writeFileSync(foreign,'外来文件');
    if(kind==='replaced-directory'){
      fs.renameSync(r.target,r.target+'-old');
      fs.mkdirSync(r.target);
      fs.writeFileSync(file,text);
    }
    if(kind==='edited')fs.writeFileSync(file,'新正文');
    if(kind==='same-bytes'){
      fs.renameSync(file,file+'.bak');
      fs.writeFileSync(file,text);
    }
    if(kind==='missing'||kind==='symlink')fs.unlinkSync(file);
    if(kind==='symlink')fs.symlinkSync(foreign,file);
    const extra=path.join(r.target,'额外.txt');
    fs.writeFileSync(extra,'保留');
    if(kind!=='extra'){
      assert.throws(()=>withdrawEntry(m,r,old.token));
      const current=inspectEntry(m,r);
      assert(current.owned&&current.issue);
    }
    const inode=fs.lstatSync(file,{throwIfNoEntry:false})?.ino;
    withdraw(r);
    assert(!fs.lstatSync(r.path,{throwIfNoEntry:false}));
    assert.equal(fs.readFileSync(extra,'utf8'),'保留');
    assert.equal(fs.readFileSync(foreign,'utf8'),'外来文件');
    if(kind==='extra')assert(!fs.existsSync(file));
    else assert.equal(fs.lstatSync(file,{throwIfNoEntry:false})?.ino,inode);
    if(kind==='edited')assert.equal(fs.readFileSync(file,'utf8'),'新正文');
  });
}

test('a failed database write restores the original link identity, contents and registration',t=>{
  const {m,info,install,withdraw}=setup(t),save=m.save;
  const fail=()=>{throw Error('数据库故障')};
  m.save=fail;
  assert.throws(install,/数据库故障/);
  assert.deepEqual(fs.readdirSync(info.directory),[]);
  assert(!fs.existsSync(path.join(m.root,'domain-entries')));
  assert(!fs.existsSync(m.journal));
  m.save=save;
  const r=install(),linkId=fs.lstatSync(r.path).ino;
  m.save=fail;
  assert.throws(()=>withdraw(r),/数据库故障/);
  assert.equal(fs.lstatSync(r.path).ino,linkId);
  assert(!fs.existsSync(m.journal));
  m.reloadCommittedState();
  assert.deepEqual(m.state.domainEntries,[r]);
  assert.equal(inspectEntry(m,r).issue,'');
});

test('another window cannot install or withdraw using obsolete state',t=>{
  const {m,info,install,withdraw}=setup(t);
  const other=new Manager({home:m.home,root:m.root});
  t.after(()=>other.close());
  const plan=planEntry(m,info);
  other.createRepo('新仓库');
  assert.throws(()=>installEntry(m,info,plan.token));
  m.reloadCommittedState();
  const r=install();
  other.reloadCommittedState();
  other.createRepo('新仓库2');
  assert.throws(()=>withdraw(r));
  assert.equal(fs.readlinkSync(r.path),r.target);
});

function interrupt(t,phase,intervene){
  const {m,info,install}=setup(t);
  const withdrawing=phase.startsWith('withdraw');
  const record=withdrawing?install():null;
  const {home,root}=m;
  m.close();
  const code=`
    import fs from 'node:fs';
    import {Manager} from ${JSON.stringify(new URL('../src/core.mjs',import.meta.url).href)};
    import {installEntry,planEntry,withdrawEntry,inspectEntry} from ${JSON.stringify(new URL('../src/domain-entries.mjs',import.meta.url).href)};
    const {root,home,info,record,phase}=${JSON.stringify({root,home,info,record,phase})};
    const m=new Manager({home,root});
    const symlink=fs.symlinkSync,unlink=fs.unlinkSync,rename=fs.renameSync;
    if(phase==='install-link')
      fs.symlinkSync=(target,file,...args)=>{symlink(target,file,...args);process.exit(78)};
    else if(phase==='withdraw-link')
      fs.renameSync=(from,to)=>{rename(from,to);if(from===record.path)process.exit(78)};
    else if(phase.endsWith('committed'))
      fs.unlinkSync=file=>{if(file===m.journal)process.exit(78);unlink(file)};
    else m.save=()=>process.exit(78);
    if(record)withdrawEntry(m,record,inspectEntry(m,record).token);
    else installEntry(m,info,planEntry(m,info).token);
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,HOME:home}});
  assert.equal(result.status,78,result.stderr);
  assert(fs.existsSync(m.journal));
  const location=path.join(info.directory,info.name);
  intervene?.(location);
  const restarted=new Manager({root,home});
  t.after(()=>restarted.close());
  assert(!fs.existsSync(restarted.journal));
  return {restarted,location,record};
}

for(const phase of ['install-link','install-save','install-committed','withdraw-link','withdraw-save','withdraw-committed']){
  test('restart recovers the last committed entry after '+phase,t=>{
    const {restarted,location,record}=interrupt(t,phase);
    const entry=restarted.state.domainEntries?.[0];
    if(phase==='install-committed'||phase==='withdraw-link'||phase==='withdraw-save'){
      if(record)assert.deepEqual(entry,record);
      assert.equal(fs.readlinkSync(location),entry.target);
      assert.equal(inspectEntry(restarted,entry).issue,'');
    }else{
      assert(!entry);
      assert(!fs.lstatSync(location,{throwIfNoEntry:false}));
    }
  });
}

for(const phase of ['install-save','withdraw-save']){
  test('restart does not overwrite a replacement at the original location after '+phase,t=>{
    let target;
    const {restarted,location}=interrupt(t,phase,file=>{
      if(phase==='install-save'){
        target=fs.readlinkSync(file);
        fs.writeFileSync(path.join(target,'SKILL.md'),'修改过的正文');
        fs.writeFileSync(path.join(target,'外来文件'),'保留');
        fs.unlinkSync(file);
      }
      fs.writeFileSync(file,'原位置已被占用');
    });
    assert.equal(fs.readFileSync(location,'utf8'),'原位置已被占用');
    assert(restarted.state.events.some(event=>event.message.includes('领域入口')));
    if(target){
      assert.equal(fs.readFileSync(path.join(target,'SKILL.md'),'utf8'),'修改过的正文');
      assert.equal(fs.readFileSync(path.join(target,'外来文件'),'utf8'),'保留');
    }else assert(!inspectEntry(restarted,restarted.state.domainEntries[0]).owned);
  });
}

test('restart does not remove or traverse a substituted entry parent',t=>{
  let replacement;
  const {restarted}=interrupt(t,'install-save',file=>{
    const dir=path.dirname(fs.readlinkSync(file));
    fs.renameSync(dir,dir+'-old');
    fs.mkdirSync(dir);
    replacement=fs.lstatSync(dir).ino;
    assert(replacement);
  });
  assert.equal(fs.lstatSync(path.join(restarted.root,'domain-entries')).ino,replacement);
});
