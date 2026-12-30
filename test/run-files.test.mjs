import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Manager} from '../src/core.mjs';
import {createRunSpace,createAttempt,readTask,readGuide,readInputs,readOutput,writeOutput,
  copyMaterials,undoRunFile} from '../src/run-files.mjs';

function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'阶段 文件-')));
  const root = path.join(home,'数据');
  const manager = new Manager({home,root});
  t.after(()=>{manager.close();fs.rmSync(home,{recursive:true,force:true})});
  return manager;
}

const start = (m,id=randomUUID()) => m.tx(()=>createRunSpace(m,id,'本次任务'));
const begin = (m,s,index=0,number=1,format='md') =>
  m.tx(()=>createAttempt(m,s,{index,number,format},f=>'交付 '+f.outputPath));
const replace = (file,text) => {
  const tmp = file+'.tmp';
  fs.writeFileSync(tmp,text);
  fs.renameSync(tmp,file);
};

test('runs and retries keep independent files and preserve edits across serialization',t=>{
  const m = setup(t), s = start(m), other = start(m);
  const f = begin(m,s), second = begin(m,s,1), another = begin(m,other);
  assert.equal(s.path,path.join(m.root,'workflow-runs',s.id));
  assert.equal(s.taskPath,path.join(s.path,'任务说明.md'));
  assert.equal(readTask(m,s).text,'本次任务');
  assert.equal(path.dirname(f.path),path.join(s.path,'01'));
  assert.equal(path.dirname(second.path),path.join(s.path,'02'));
  assert.deepEqual(fs.readdirSync(f.materialsDir),[]);
  assert.equal(f.outputPath,path.join(f.path,'成果.md'));
  assert.equal(readGuide(m,s,f),'交付 '+f.outputPath);
  assert.equal(readOutput(m,s,f),null);
  assert.throws(()=>readOutput(m,other,f),/路径/);
  assert.throws(()=>readInputs(m,s,another,[]),/路径/);
  assert.throws(()=>readTask(m,{...s,taskPath:other.taskPath}),/路径/);
  assert.throws(()=>readOutput(m,s,{...f,outputPath:second.outputPath}),/路径/);
  assert.throws(()=>start(m,s.id),/占用/);
  assert.throws(()=>start(m,'../其他'),/标识/);
  assert.throws(()=>begin(m,s,0,1,'../txt'),/格式/);
  m.tx(()=>writeOutput(m,s,f,'初稿'));
  replace(f.outputPath,'人工修订');
  assert.throws(()=>m.tx(()=>writeOutput(m,s,f,'覆盖')),/已存在/);
  const retry = begin(m,s,0,2);
  assert.notEqual(f.path,retry.path);
  assert.equal(readOutput(m,s,retry),null);
  assert.equal(readOutput(m,other,another),null);
  const [space,files] = JSON.parse(JSON.stringify([s,f]));
  assert.equal(readOutput(m,space,files,{preview:true}).text,'人工修订');
});

test('stamps track bytes and file identity but ignore unrelated changes',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  const task = readTask(m,s);
  replace(s.taskPath,task.text);
  assert.notEqual(readTask(m,s).stamp,task.stamp);
  const names = ['乙.pdf','甲.txt'], inputs = ()=>readInputs(m,s,f,names);
  const [b,a] = names.map(name=>path.join(f.materialsDir,name));
  assert.throws(inputs,/乙.pdf/);
  fs.writeFileSync(b,Buffer.from([0xff,0x00]));
  fs.writeFileSync(a,'');
  assert.throws(inputs,/甲.txt.*空/);
  fs.writeFileSync(a,'第一');
  const saved = inputs();
  assert.deepEqual(saved.paths,[b,a]);
  fs.writeFileSync(path.join(f.materialsDir,'备注'),'不使用');
  m.tx(()=>writeOutput(m,s,f,'第一稿'));
  assert.deepEqual(inputs(),saved);
  fs.writeFileSync(a,'第二');
  assert.notEqual(inputs().stamp,saved.stamp);
  replace(a,'第一');
  assert.notEqual(inputs().stamp,saved.stamp);
  const output = readOutput(m,s,f);
  replace(f.outputPath,'第一稿');
  assert.notEqual(readOutput(m,s,f).stamp,output.stamp);
  fs.writeFileSync(f.guidePath,'被修改');
  assert.throws(inputs,/手册/);
  replace(f.guidePath,'交付 '+f.outputPath);
  assert.throws(()=>readGuide(m,s,f),/替换/);
  assert.equal(readOutput(m,s,f,{preview:true}).text,'第一稿');
});

test('text size, UTF-8, blank content and bounded preview include checks after the preview',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  for (const text of ['',' \n','\uD800','\0','字'.repeat(180000)])
    assert.throws(()=>m.tx(()=>writeOutput(m,s,f,text)),/成果/);
  assert.equal(readOutput(m,s,f),null);
  for (const content of ['',' \t',Buffer.from([0xff]),'a'.repeat(128*1024+1)]) {
    fs.writeFileSync(s.taskPath,content);
    assert.throws(()=>readTask(m,s),/任务说明/);
  }
  for (const content of ['',' \t',Buffer.from([0xff])]) {
    fs.writeFileSync(f.outputPath,content);
    assert.throws(()=>readOutput(m,s,f),/成果/);
  }
  const long = 'a'.repeat(512*1024-1)+'文'.repeat(120000);
  fs.writeFileSync(f.outputPath,long);
  const preview = readOutput(m,s,f,{preview:true});
  assert.equal(preview.truncated,true);
  assert(preview.text.length>0 && long.startsWith(preview.text));
  assert.equal(preview.size,Buffer.byteLength(long));
  assert.equal(readOutput(m,s,f).text,undefined);
  fs.appendFileSync(f.outputPath,'尾');
  assert.notEqual(readOutput(m,s,f).stamp,preview.stamp);
  fs.appendFileSync(f.outputPath,Buffer.from([0xf0]));
  assert.throws(()=>readOutput(m,s,f),/UTF-8/);
  const pdf = begin(m,s,1,1,'pdf');
  assert.throws(()=>m.tx(()=>writeOutput(m,s,pdf,'文字')),/访达/);
  fs.writeFileSync(pdf.outputPath,Buffer.from([0xff,0x00]));
  const info = readOutput(m,s,pdf,{preview:true});
  assert.equal(info.size,2);
  assert.equal(info.text,undefined);
  assert.equal(info.truncated,undefined);
});

test('invalid paths and links cannot serve as task, inputs, guide or result',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  for (const names of [['../a'],['a/b'],['a\\b'],['/a'],['.隐藏'],['a:b'],['x\0'],['甲','甲']])
    assert.throws(()=>readInputs(m,s,f,names),/文件名/);
  const outside = path.join(m.home,'个人文件');
  fs.writeFileSync(outside,'保留');
  for (const [file,read] of [
    [f.outputPath,()=>readOutput(m,s,f)],
    [path.join(f.materialsDir,'材料.txt'),()=>readInputs(m,s,f,['材料.txt'])],
    [f.guidePath,()=>readGuide(m,s,f)],
    [s.taskPath,()=>readTask(m,s)]
  ]) {
    if (fs.existsSync(file)) fs.renameSync(file,file+'.old');
    for (const create of [()=>fs.symlinkSync(outside,file),()=>fs.linkSync(outside,file),()=>fs.mkdirSync(file)]) {
      create();
      assert.throws(read,/普通文件/);
      fs.rmSync(file,{recursive:true});
    }
    if (fs.existsSync(file+'.old')) fs.renameSync(file+'.old',file);
  }
  assert.equal(fs.readFileSync(outside,'utf8'),'保留');
});

test('replaced directories block reads and writes even when their children are original',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  for (const dir of [f.materialsDir,f.path,path.dirname(f.path),s.path,path.dirname(s.path)]) {
    const moved = dir+'.old';
    fs.renameSync(dir,moved);
    fs.symlinkSync(moved,dir);
    assert.throws(()=>readInputs(m,s,f,[]),/目录/);
    assert.throws(()=>m.tx(()=>writeOutput(m,s,f,'成果')),/目录/);
    fs.unlinkSync(dir);
    fs.mkdirSync(dir);
    for (const name of fs.readdirSync(moved)) fs.renameSync(path.join(moved,name),path.join(dir,name));
    assert.throws(()=>readInputs(m,s,f,[]),/目录/);
    if (dir===path.dirname(f.path)) assert.throws(()=>begin(m,s,0,2),/目录/);
    for (const name of fs.readdirSync(dir)) fs.renameSync(path.join(dir,name),path.join(moved,name));
    fs.rmdirSync(dir);
    fs.renameSync(moved,dir);
    assert.deepEqual(readInputs(m,s,f,[]).paths,[]);
  }
});

test('save as copies only required materials into a later attempt, never overwriting files',t=>{
  const m = setup(t), s = start(m), f = begin(m,s), to = begin(m,s,0,2);
  const names = ['原件.pdf','摘录.txt'];
  const material = (files,name) => path.join(files.materialsDir,name);
  fs.writeFileSync(material(f,names[0]),Buffer.alloc(152000,0xff));
  fs.writeFileSync(material(f,names[1]),'核验正文');
  fs.writeFileSync(material(f,'无关'),'备注');
  const copy = target=>m.tx(()=>copyMaterials(m,s,f,target,names));
  const saved = copy(to);
  assert.deepEqual(saved,readInputs(m,s,to,names));
  assert.notEqual(saved.stamp,readInputs(m,s,f,names).stamp);
  assert.equal(fs.readdirSync(to.materialsDir).length,2);
  for (const name of names) assert.deepEqual(fs.readFileSync(material(to,name)),fs.readFileSync(material(f,name)));
  fs.writeFileSync(material(to,names[1]),'手改');
  assert.throws(()=>copy(to),/已存在/);
  assert.equal(fs.readFileSync(material(to,names[1]),'utf8'),'手改');
  assert.equal(fs.readFileSync(material(f,names[1]),'utf8'),'核验正文');
  assert.throws(()=>copy(begin(m,s,1,2)),/同一阶段/);
  assert.throws(()=>copy(begin(m,start(m),0,2)),/路径/);
});

test('a concurrent source edit aborts copying and permits retry without touching the source',t=>{
  const m = setup(t), s = start(m), f = begin(m,s), to = begin(m,s,0,2);
  const file = path.join(f.materialsDir,'证据');
  fs.writeFileSync(file,'原件');
  const link = fs.linkSync;
  t.mock.method(fs,'linkSync',(tmp,target)=>{
    link(tmp,target);
    replace(file,'新文件');
  },{times:1});
  const copy = ()=>m.tx(()=>copyMaterials(m,s,f,to,['证据']));
  assert.throws(copy,/变化/);
  assert.deepEqual(fs.readdirSync(to.materialsDir),[]);
  assert.equal(fs.readFileSync(file,'utf8'),'新文件');
  assert.equal(fs.readFileSync(copy().paths[0],'utf8'),'新文件');
});

test('transaction rollback retracts only its own unchanged files and permits retry',t=>{
  const m = setup(t), id = randomUUID();
  assert.throws(()=>m.tx(()=>{start(m,id);throw Error('中断')}),/中断/);
  const s = start(m,id), f = begin(m,s);
  let op;
  const fail = ()=>{throw Error('事务失败')};
  assert.throws(()=>m.tx(()=>{
    writeOutput(m,s,f,'初稿');
    op = JSON.parse(fs.readFileSync(m.journal)).ops.at(-1);
  },fail),/事务失败/);
  assert.equal(readOutput(m,s,f),null);
  undoRunFile(m,op);
  m.tx(()=>writeOutput(m,s,f,'初稿'));
  undoRunFile(m,op);
  assert.equal(readOutput(m,s,f,{preview:true}).text,'初稿');
  for (const edit of [fs.writeFileSync,replace]) {
    const next = begin(m,s,0,2);
    assert.throws(()=>m.tx(()=>{
      writeOutput(m,s,next,'初稿');
      edit(next.outputPath,'人工改稿');
    },fail),/已保留/);
    assert.equal(readOutput(m,s,next,{preview:true}).text,'人工改稿');
    assert(!fs.existsSync(m.journal));
  }
});

test('a file appearing during publication survives rollback',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  const link = fs.linkSync;
  t.mock.method(fs,'linkSync',(tmp,target)=>{
    fs.writeFileSync(target,'人工稿',{flag:'wx'});
    link(tmp,target);
  },{times:1});
  assert.throws(()=>m.tx(()=>writeOutput(m,s,f,'拟保存稿')),/未覆盖/);
  assert.equal(readOutput(m,s,f,{preview:true}).text,'人工稿');
  assert(!fs.existsSync(m.journal));
});

test('rollback never follows a replacement directory or deletes moved files',t=>{
  const m = setup(t), s = start(m), f = begin(m,s);
  const outside = path.join(m.home,'已移走');
  assert.throws(()=>m.tx(()=>{
    writeOutput(m,s,f,'待保存原件');
    fs.renameSync(f.path,outside);
    fs.symlinkSync(outside,f.path);
    throw Error('中断');
  }),/已保留/);
  assert.equal(fs.readFileSync(path.join(outside,'成果.md'),'utf8'),'待保存原件');
  assert.equal(fs.readlinkSync(f.path),outside);
  assert(!fs.existsSync(m.journal));
  const retry = begin(m,s,0,2);
  assert.equal(readOutput(m,s,retry),null);
});

for (const crash of ['before','linked','published','edited']) {
  test('restart recovers an interrupted publication at checkpoint '+crash,t=>{
    const m = setup(t), s = start(m), f = begin(m,s);
    m.close();
    const result = spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs';
      import {Manager} from './src/core.mjs';
      import {writeOutput} from './src/run-files.mjs';
      const {root,home,s,f,crash} = JSON.parse(process.argv[1]);
      const manager = new Manager({root,home}), link = fs.linkSync;
      fs.linkSync = (tmp,file)=>{
        if (crash==='before') process.exit(42);
        link(tmp,file);
        if (crash==='linked') process.exit(42);
      };
      manager.tx(()=>{
        writeOutput(manager,s,f,'待提交稿');
        if (crash==='edited') fs.writeFileSync(f.outputPath,'人工修改');
        process.exit(42);
      });
    `,JSON.stringify({root:m.root,home:m.home,s,f,crash})],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
    assert.equal(result.status,42,result.stderr);
    assert(fs.existsSync(m.journal));
    const reopened = new Manager({root:m.root,home:m.home});
    try {
      assert(!fs.existsSync(m.journal));
      if (crash==='edited') assert.equal(readOutput(reopened,s,f,{preview:true}).text,'人工修改');
      else {
        assert.equal(readOutput(reopened,s,f),null);
        reopened.tx(()=>writeOutput(reopened,s,f,'重试'));
        assert.equal(readOutput(reopened,s,f,{preview:true}).text,'重试');
      }
      assert.deepEqual(fs.readdirSync(path.dirname(s.path)),[s.id]);
    } finally {reopened.close()}
  });
}
