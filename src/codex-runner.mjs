import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const codexExecutable='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
export function codexAvailable(){
  try {fs.accessSync(codexExecutable,fs.constants.X_OK);return true}
  catch {return false}
}

// Only reuse the selected model, never the user's plugin, MCP or hook configuration.
function localModel(){
  const home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
  const config=path.join(home,'config.toml');
  if(fs.existsSync(config)) {
    const top=fs.readFileSync(config,'utf8').split(/^\s*\[/m,1)[0];
    const model=top.match(/^\s*model\s*=\s*["']([A-Za-z0-9._-]+)["']\s*(?:#.*)?$/m)?.[1];
    if(model)return model;
  }
  const cache=path.join(home,'models_cache.json');
  if(fs.existsSync(cache)){
    const {models}=JSON.parse(fs.readFileSync(cache,'utf8'));
    return models.filter(m=>m.visibility==='list').sort((a,b)=>a.priority-b.priority)[0]?.slug;
  }
}

function environment(){
  // Do not inherit a foreground thread, auth token overrides, service keys or developer tooling.
  const env={HOME:os.homedir(),TMPDIR:os.tmpdir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'};
  for(const name of ['CODEX_HOME','SSL_CERT_FILE','SSL_CERT_DIR','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy']){
    if(process.env[name]) env[name]=process.env[name];
  }
  return env;
}

function failure(error,diagnostic){
  if(error.code==='ENOENT'||error.code==='EACCES')return Error('未找到可用的 Codex，请检查本机安装');
  if(/401|unauthori[sz]ed|not logged in|please (sign|log) in|invalid_grant|refresh token|authentication failed/i.test(diagnostic))return Error('Codex 登录已失效，请重新登录后重试');
  if(/at capacity|overloaded/i.test(diagnostic))return Error('Codex 模型繁忙，请稍后重试');
  if(/usage limit|quota|rate limit|429\b/i.test(diagnostic))return Error('Codex 可用额度不足或达到调用频率限制，请稍后重试');
  if(/context.window|input too long|prompt is too long|max.*tokens/i.test(diagnostic))return Error('Codex 输入过长，请减少所选材料后重试');
  if(/unexpected argument|unknown feature|unknown option/i.test(diagnostic))return Error('本机 Codex 不支持独立运行所需的选项，请更新后重试');
  if(/not supported|model.*(not found|unavailable)/i.test(diagnostic))return Error('当前模型或配置不支持此 Codex 任务，请检查模型设置');
  if(/connect|network|timed out|dns error/i.test(diagnostic))return Error('Codex 连接失败，请检查网络后重试');
  return Error('Codex 任务未完成，请检查登录、模型和网络状态后重试');
}

function execute(cwd,model,schemaPath,prompt,signal,onSubmit) {
  const disabled=['shell_tool','multi_agent_v2','hooks','memories','apps','plugins','computer_use','browser_use','view_image','image_generation'];
  const argv=['exec','--model',model,'--skip-git-repo-check','--ignore-user-config','--json','--ephemeral',
    '--no-subagents','--color','never','--sandbox','read-only','--output-schema',schemaPath,
    '-c','project_doc_max_bytes=0','-c','skills.include_instructions=false','-c','web_search="disabled"',
    '-c','approval_policy="never"',...disabled.flatMap(name=>['--disable',name]),'-'];
  const timer=AbortSignal.timeout(5*60_000);
  const stop=signal?AbortSignal.any([timer,signal]):timer;
  return new Promise((resolve,reject)=>{
    const options={cwd,env:environment(),signal:stop,killSignal:'SIGKILL',maxBuffer:8*1024*1024,encoding:'utf8'};
    let inputError=false;
    const child=childProcess.execFile(codexExecutable,argv,options,(error,stdout,stderr)=>{
      if(signal?.aborted)return reject(Error('已取消 Codex 后台任务'));
      if(timer.aborted)return reject(Error('Codex 后台任务超过五分钟，请重试或减少所选材料'));
      if(error)return reject(failure(error,stdout+'\n'+stderr));
      if(inputError)return reject(Error('Codex 未完整收到任务材料'));
      resolve(stdout);
    });
    // Count a dispatch only once the CLI has launched, just before sending its input.
    if(child.pid){
      try{onSubmit?.(model)}catch(error){child.kill('SIGKILL');reject(error);return}
    }
    child.stdin?.on('error',()=>{inputError=true}).end(prompt);
  });
}

function result(stdout,model){
  let session,turn=false,completed=false,answer;
  const invalid=()=>Error('Codex 返回的会话记录不完整或格式不正确');
  for(const line of stdout.split('\n')){
    if(!line.trim())continue;
    let event;
    try{event=JSON.parse(line)}catch{throw invalid()}
    if(completed||!event)throw invalid();
    switch(event.type){
      case 'thread.started':
        if(session||typeof event.thread_id!=='string'||!event.thread_id.trim())throw invalid();
        session=event.thread_id;
        break;
      case 'turn.started':
        if(!session||turn)throw invalid();
        turn=true;
        break;
      case 'item.started':
      case 'item.completed': {
        const item=event.item;
        if(!turn||!item)throw invalid();
        if(item.type==='reasoning')break;
        if(item.type!=='agent_message')throw Error('Codex 会话出现工具调用或异常事件，已拒绝本次结果');
        if(event.type==='item.completed'&&item.phase!=='commentary'){
          if(answer!==undefined||typeof item.text!=='string')throw invalid();
          answer=item.text;
        }
        break;
      }
      case 'turn.completed':
        if(!answer)throw invalid();
        completed=true;
        break;
      case 'error':
        if(/^Reconnecting\.\.\./.test(event.message))break;
        throw failure({},event.message);
      case 'turn.failed':throw failure({},event.error?.message);
      default:throw invalid();
    }
  }
  if(!completed)throw invalid();
  let data;
  try{data=JSON.parse(answer)}catch{throw Error('Codex 未返回有效的 JSON 结果')}
  if(!data||typeof data!=='object'||Array.isArray(data))throw invalid();
  const evidence=`Codex 临时会话 ${session}，模型 ${model}。使用独立空目录，已禁用技能指令、记忆和插件。会话记录显示单轮完成，未见工具调用。`;
  return {session,model,data,evidence,leak:false};
}

export async function runCodex({prompt,schema,signal,model,onSubmit}){
  if(signal?.aborted)throw Error('已取消 Codex 后台任务');
  if(typeof prompt!=='string'||!prompt.trim()||schema?.type!=='object')throw Error('缺少 Codex 任务内容或结果格式');
  if(model==null){
    try{model=localModel()}catch{throw Error('无法读取本机 Codex 模型设置，请检查登录与配置')}
  }
  if(typeof model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model))throw Error('未找到可用的 Codex 模型，请先在客户端选择模型');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sm-'));
  try {
    const cwd=path.join(dir,'workspace');
    const file=path.join(dir,'format.json');
    fs.mkdirSync(cwd,{mode:0o700});
    fs.writeFileSync(file,JSON.stringify(schema),{mode:0o600});
    const stdout=await execute(cwd,model,file,prompt,signal,onSubmit);
    return result(stdout,model);
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
}
