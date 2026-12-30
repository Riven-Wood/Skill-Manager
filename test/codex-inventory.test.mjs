import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readCodexInventory} from '../src/codex-inventory.mjs';
import {codexExecutable} from '../src/codex-runner.mjs';

const home='/Users/test';
const skill={name:'单一入口',description:'按争点检索',path:home+'/库/SKILL.md',scope:'user',enabled:true,pluginId:null};
const entry={cwd:home,skills:[skill],errors:[]};

function stub(t,reply){
  const steps=[];
  const children=[];
  t.mock.method(childProcess,'spawn',(executable,args,options)=>{
    assert.equal(executable,codexExecutable);
    assert.deepEqual(args,['app-server','--listen','stdio://']);
    assert.equal(options.cwd,home);
    assert.equal(options.env.CODEX_HOME,home+'/.codex');
    assert.equal(options.env.OPENAI_API_KEY,undefined);
    const child=new EventEmitter();
    children.push(child);
    child.stdout=new PassThrough();
    child.stdin=new PassThrough();
    child.kill=()=>{
      child.killed=true;
      queueMicrotask(()=>child.emit('close',null,'SIGTERM'));
      return true;
    };
    child.stdin.on('data',chunk=>{
      for (const line of chunk.toString().trim().split('\n')){
        const request=JSON.parse(line);
        steps.push(request.method);
        if(request.method==='initialize'){
          queueMicrotask(()=>child.stdout.write(JSON.stringify({id:request.id,result:{}})+'\n'));
        }else if(request.method==='skills/list'){
          assert.deepEqual(request.params,{cwds:[home],forceReload:true});
          queueMicrotask(()=>reply(child,request.id));
        }
      }
    });
    return child;
  });
  return {steps,children};
}

test('every inventory asks Codex for a fresh skill list without conversations, preserves identities and discards unrelated data',async t=>{
  const plugin={...skill,name:'case-lib:search',path:home+'/plugins/cache/v1/skills/search/SKILL.md',
    pluginId:'case-lib@local',interface:{displayName:'类案检索'},shortDescription:'本地案例'};
  const errors=[{path:home+'/invalid/SKILL.md',message:'头部有误'}];
  const {steps,children}=stub(t,(child,id)=>{
    const skills=[{...skill,enabled:false},{...plugin,privateNote:'unrelated'}];
    const line=Buffer.from(JSON.stringify({id,result:{data:[{cwd:home,skills,errors}],privateNote:'unrelated'}})+'\n');
    const split=line.indexOf('案例')+1;
    child.stdout.write('{"method":"notification","params":{"privateNote":"unrelated"}}\n');
    child.stdout.write(line.subarray(0,split));
    child.stdout.write(line.subarray(split));
  });
  for(let i=0;i<2;i++) assert.deepEqual(await readCodexInventory({home}),{skills:[{...skill,enabled:false},plugin],errors});
  assert.deepEqual(steps,['initialize','initialized','skills/list','initialize','initialized','skills/list']);
  assert.ok(children.every(c=>c.killed));
});

test('malformed responses, empty response envelopes and non-boolean states cannot impersonate an empty library',async t=>{
  const invalid=[
    ()=>'not json',
    id=>JSON.stringify({id,error:{message:'sensitive rpc data'}}),
    id=>JSON.stringify({id,result:{data:[]}}),
    id=>JSON.stringify({id,result:{data:[{...entry,skills:[{...skill,enabled:'false'}]}]}}),
    id=>JSON.stringify({id,result:{data:[{...entry,skills:[{...skill,path:'other/SKILL.md'}]}]}}),
    id=>JSON.stringify({id,result:{data:[{...entry,cwd:'/other'}]}})
  ];
  const {children}=stub(t,(child,id)=>child.stdout.write(invalid.shift()(id)+'\n'));
  while(invalid.length)await assert.rejects(readCodexInventory({home}),e=>/Codex/.test(e.message)&&!e.message.includes('sensitive'));
  assert.ok(children.every(c=>c.killed));
});

test('an aborted scan, closed server or excessive output never leaves a pending inventory',async t=>{
  const controller=new AbortController();
  const triggers=[child=>child.stdout.write(Buffer.alloc(17*1024*1024)),()=>controller.abort(),child=>child.emit('close',1,null)];
  const {children}=stub(t,child=>triggers.shift()(child));
  await assert.rejects(readCodexInventory({home}),/过大|上限/);
  await assert.rejects(readCodexInventory({home,signal:controller.signal}),/取消/);
  await assert.rejects(readCodexInventory({home,signal:controller.signal}),/取消/);
  await assert.rejects(readCodexInventory({home}),/退出|关闭/);
  assert.equal(children.length,3);
  assert.ok(children[0].killed&&children[1].killed);
});

test('a stalled Codex service times out and a later empty inventory succeeds',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {children}=stub(t,(child,id)=>{
    if(children.length===2)child.stdout.write(JSON.stringify({id,result:{data:[{...entry,skills:[]}]}})+'\n');
  });
  const first=readCodexInventory({home});
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(15000);
  await assert.rejects(first,/超时/);
  assert.equal(children[0].killed,true);
  assert.deepEqual(await readCodexInventory({home}),{skills:[],errors:[]});
});

test('a malformed inventory row reports a partial read without discarding valid rows',async t=>{
  const broken={...skill,path:home+'/broken/SKILL.md',enabled:'false'};
  stub(t,(child,id)=>child.stdout.write(JSON.stringify({id,result:{data:[{...entry,skills:[skill,broken]}]}})+'\n'));
  const result=await readCodexInventory({home});
  assert.deepEqual(result.skills,[skill]);
  assert.deepEqual(result.errors.map(e=>e.path),[broken.path]);
});
