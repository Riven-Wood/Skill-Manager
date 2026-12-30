import childProcess from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {codexExecutable} from './codex-runner.mjs';

const scopes=new Set(['user','repo','admin','system']);
const invalid=()=>Error('Codex 返回的技能清单不完整或格式不正确');
const nonempty=value=>typeof value==='string' && value.trim().length>0;

function inventory(result,home){
  if(!Array.isArray(result?.data)||result.data.length!==1)throw invalid();
  const entry=result.data[0];
  if(entry?.cwd!==home||!Array.isArray(entry.skills)||!Array.isArray(entry.errors))throw invalid();
  const invalidRows=[];
  const skills=entry.skills.flatMap(row=>{
    const {name,description,path:file,scope,enabled,pluginId=null,shortDescription,interface:ui,dependencies}=row??{};
    if(!nonempty(name)||typeof description!=='string'||!nonempty(file)||!path.isAbsolute(file)||
       file.includes('\0')||path.basename(file)!=='SKILL.md'||!scopes.has(scope)||
       typeof enabled!=='boolean'||(pluginId!==null&&!nonempty(pluginId))){
      invalidRows.push({path:nonempty(file)&&path.isAbsolute(file)&&!file.includes('\0')?file:'',message:invalid().message});
      return [];
    }
    const skill={name,description,path:file,scope,enabled,pluginId};
    if(typeof shortDescription==='string')skill.shortDescription=shortDescription;
    if(ui&&typeof ui==='object'&&!Array.isArray(ui))skill.interface=ui;
    if(Array.isArray(dependencies?.tools))skill.dependencies={tools:dependencies.tools};
    return skill;
  });
  if(invalidRows.length&&!skills.length)throw invalid();
  const errors=entry.errors.map(issue=>{
    if(typeof issue?.path!=='string'||typeof issue?.message!=='string')throw invalid();
    return {path:issue.path,message:issue.message};
  });
  return {skills,errors:errors.concat(invalidRows)};
}

// Use the user's home as the only skills/list root so the app's own project cannot add skills.
export async function readCodexInventory({home=os.homedir(),signal}={}){
  if(signal?.aborted)throw Error('已取消 Codex 技能扫描');
  home=path.resolve(home);
  const codexHome=(home===os.homedir()&&process.env.CODEX_HOME)||path.join(home,'.codex');
  const env={HOME:home,CODEX_HOME:codexHome,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:os.tmpdir(),LANG:'en_US.UTF-8'};
  return new Promise((resolve,reject)=>{
    const child=childProcess.spawn(codexExecutable,['app-server','--listen','stdio://'],{
      cwd:home,env,stdio:['pipe','pipe','ignore']
    });
    let settled=false,closed=false,waitingFor=1,size=0,pending='';
    const decoder=new TextDecoder('utf-8',{fatal:true});
    const abort=()=>finish(Error('已取消 Codex 技能扫描'));
    const timeout=setTimeout(()=>finish(Error('读取 Codex 技能清单超时，请稍后重新扫描')),15_000);
    let forceStop;
    function finish(error,value){
      if(settled)return;
      settled=true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort',abort);
      if(!closed){
        child.stdin?.end();
        child.kill();
        forceStop=setTimeout(()=>{if(!closed)child.kill('SIGKILL')},1000);
        forceStop.unref();
      }
      if(error)reject(error);
      else resolve(value);
    }
    child.once('close',()=>{
      closed=true;
      clearTimeout(forceStop);
      finish(Error('Codex 在返回技能清单前退出'));
    });
    child.on('error',()=>finish(Error('无法启动 Codex，请检查本机安装和权限')));
    const disconnect=()=>finish(Error('Codex 技能清单连接已关闭'));
    child.stdin?.on('error',disconnect);
    child.stdout?.on('error',disconnect);
    signal?.addEventListener('abort',abort,{once:true});
    const send=message=>child.stdin?.write(JSON.stringify(message)+'\n');
    function receive(message){
      if(!message||typeof message!=='object')throw invalid();
      if(message.id!==waitingFor||message.method!==undefined)return;
      if(message.error)throw Error('Codex 无法提供技能清单，请检查本机配置和版本');
      if(!message.result||typeof message.result!=='object')throw invalid();
      if(waitingFor===1){
        waitingFor=2;
        send({method:'initialized'});
        send({id:2,method:'skills/list',params:{cwds:[home],forceReload:true}});
      }else finish(null,inventory(message.result,home));
    }
    child.stdout?.on('data',chunk=>{
      if(settled)return;
      size+=chunk.length;
      if(size>16*1024*1024)return finish(Error('Codex 技能清单超过 16 MB 上限'));
      try{
        pending+=decoder.decode(chunk,{stream:true});
        let newline;
        while(!settled&&(newline=pending.indexOf('\n'))!==-1){
          const line=pending.slice(0,newline);
          pending=pending.slice(newline+1);
          if(line.trim())receive(JSON.parse(line));
        }
      }catch(error){finish(error instanceof SyntaxError||error instanceof TypeError?invalid():error)}
    });
    send({id:1,method:'initialize',params:{
      clientInfo:{name:'skillmanager',version:'1'},capabilities:{experimentalApi:true}
    }});
  });
}
