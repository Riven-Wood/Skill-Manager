import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import {codexExecutable,runCodex} from '../src/codex-runner.mjs';

const prompt='private-note';
const schema={type:'object',properties:{note:{type:'string'}},required:['note'],additionalProperties:false};
const args={prompt,schema,model:'test-model'};
const events=[
  {type:'thread.started',thread_id:'test-thread'},
  {type:'turn.started'},
  {type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'{"note":"ok"}'}},
  {type:'turn.completed',usage:{input_tokens:88,output_tokens:7}}
];

function fixture(t,handler){
  const directories=[];
  t.mock.method(childProcess,'execFile',(file,argv,options,callback)=>{
    assert.equal(file,codexExecutable);
    assert.equal(argv[0],'exec');
    assert.equal(argv.at(-1),'-');
    assert.ok(!argv.join(' ').includes(prompt));
    assert.ok(!argv.includes('resume')&&!argv.includes('--trust'));
    assert.deepEqual(fs.readdirSync(options.cwd),[]);
    for(const flag of ['--no-subagents','--ephemeral','--ignore-user-config','--json','read-only','project_doc_max_bytes=0','skills.include_instructions=false'])assert.ok(argv.includes(flag),flag);
    for(const feature of ['plugins','apps','memories','hooks','shell_tool','multi_agent_v2','view_image']){
      assert.ok(argv.includes(feature)&&argv[argv.indexOf(feature)-1]==='--disable');
    }
    assert.equal(argv[argv.indexOf('--model')+1],args.model);
    assert.equal(options.env.CODEX_THREAD_ID,undefined);
    assert.equal(options.env.OPENAI_API_KEY,undefined);
    const schemaPath=argv[argv.indexOf('--output-schema')+1];
    directories.push(path.dirname(schemaPath));
    assert.deepEqual(JSON.parse(fs.readFileSync(schemaPath,'utf8')),schema);
    const stdin=new PassThrough();
    let input='';
    stdin.on('data',chunk=>{input+=chunk});
    stdin.on('end',()=>{
      assert.equal(input,prompt);
      handler((list=events,err=null,stderr='')=>callback(err,list.map(e=>JSON.stringify(e)).join('\n'),stderr),options);
    });
    return {stdin,pid:1};
  });
  t.after(()=>directories.forEach(dir=>assert.equal(fs.existsSync(dir),false)));
  return directories;
}

test('fresh Codex processes receive only stdin text and return structured data with session evidence',async t=>{
  const dirs=fixture(t,respond=>respond());
  const result=await runCodex(args);
  assert.deepEqual(result.data,{note:'ok'});
  assert.equal(result.model,args.model);
  assert.equal(result.session,'test-thread');
  assert.ok(result.evidence.includes(result.session));
  assert.equal(result.leak,false);
  await runCodex(args);
  assert.equal(new Set(dirs).size,2);
});

test('incomplete, mixed, tool-using or malformed sessions cannot supply results',async t=>{
  const invalid=[
    events.slice(1),events.slice(0,-1),[...events,...events],
    [...events.slice(0,2),{type:'item.completed',item:{type:'command_execution'}},...events.slice(2)],
    [...events.slice(0,2),{type:'item.started',item:{type:'mcp_tool_call'}},...events.slice(2)],
    [...events.slice(0,2),{type:'item.completed',item:{type:'agent_message',text:'bad'}},events[3]]
  ];
  fixture(t,respond=>respond(invalid.shift()));
  while(invalid.length)await assert.rejects(runCodex(args),/Codex/);
});

test('failures omit sensitive output and distinguish login from capacity and cancellation',async t=>{
  const errors=['401 unauthorized','Selected model is at capacity'];
  fixture(t,(respond,options)=>{
    if(errors.length)return respond([],Error('private-note'),'private-note '+errors.shift());
    options.signal.addEventListener('abort',()=>respond([],Error('stop')));
  });
  for(const reason of [/登录/,/繁忙/]){
    await assert.rejects(runCodex(args),error=>reason.test(error.message)&&!error.message.includes(prompt));
  }
  const controller=new AbortController();
  const task=runCodex({...args,signal:controller.signal});
  setImmediate(()=>controller.abort());
  await assert.rejects(task,/取消/);
  await assert.rejects(runCodex({...args,signal:controller.signal}),/取消/);
});

test('only dispatched CLI calls are counted, including failed and subsequently cancelled sessions',async t=>{
  const started=[];
  const request={...args,onSubmit:model=>started.push(model)};
  fixture(t,(respond,options)=>{
    if(started.length===1)return respond([],Error('failed'),'at capacity');
    options.signal.addEventListener('abort',()=>respond([],Error('stop')));
  });
  await assert.rejects(runCodex({...request,model:'bad model'}),/模型/);
  await assert.rejects(runCodex({...request,signal:AbortSignal.abort()}),/取消/);
  assert.deepEqual(started,[]);
  await assert.rejects(runCodex(request),/繁忙/);
  const controller=new AbortController();
  const pending=runCodex({...request,signal:controller.signal});
  setImmediate(()=>controller.abort());
  await assert.rejects(pending,/取消/);
  assert.deepEqual(started,[args.model,args.model]);
});

test('a configuration failure before dispatch leaves the review count at zero, retry counts only the launched CLI',async t=>{
  const {Manager}=await import('../src/core.mjs');
  const {createBackground}=await import('../src/background.mjs');
  const {tmpdir}=await import('node:os');
  const home=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'sm-016-cli-')));
  const previous=process.env.CODEX_HOME;
  process.env.CODEX_HOME=home;
  const manager=new Manager({home,root:path.join(home,'data')});
  let worker;
  t.after(async()=>{
    await worker?.stop();
    manager.close();
    if(previous===undefined)delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME=previous;
    fs.rmSync(home,{recursive:true,force:true});
  });
  manager.updatePreferences({autoClassify:false});
  const dir=path.join(home,'skills','sample');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: sample\ndescription: text\n---\nReview');
  manager.connectAgent('codex',{sourceDirs:[path.dirname(dir)]});
  const access=fs.accessSync;
  t.mock.method(fs,'accessSync',(file,mode)=>file===codexExecutable?undefined:access(file,mode));
  let calls=0;
  t.mock.method(childProcess,'execFile',(file,argv,opts,respond)=>{
    assert.equal(file,codexExecutable);
    calls++;
    const stdin=new PassThrough();
    stdin.resume();
    stdin.on('end',()=>{
      const result=structuredClone(events);
      result[2].item.text=JSON.stringify({summary:'模拟审查',findings:[]});
      respond(null,result.map(e=>JSON.stringify(e)).join('\n'),'');
    });
    return {stdin,pid:1};
  });
  worker=createBackground({manager,dispatch:true,write:async fn=>fn()});
  const {id}=await worker.review({op:'create',mode:'regular',skillIds:[manager.state.skills[0].id]});
  const finish=async()=>{
    worker.wake();
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setImmediate(resolve));
      const r=await worker.review({op:'get',id});
      if(r.phase==='ready'||r.automation?.status==='failed')return r;
    }
    throw Error('后台审查未完成');
  };
  const failed=await finish();
  assert.match(failed.automation.error,/模型/);
  assert.equal(failed.calls.actual,0);
  fs.writeFileSync(path.join(home,'config.toml'),'model = "test-model"');
  await worker.review({op:'retry',id});
  const done=await finish();
  assert.equal(done.phase,'ready');
  assert.equal(done.calls.actual,1);
  assert.equal(done.calls.completed,1);
  assert.equal(done.calls.records[0].session,'test-thread');
  assert.equal(calls,1);
});
