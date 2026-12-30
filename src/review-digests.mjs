import fs from 'node:fs';
import {Worker,parentPort,workerData} from 'node:worker_threads';
import {digest} from './skill-files.mjs';

// Only the service can select the directories. Keep the database and all
// writes on the service thread. No review text is sent to the worker.
export function reviewDigests(manager,ids,signal){
  if(!ids||ids.length<2)return;
  signal?.throwIfAborted();
  const paths=[];
  for(const id of new Set(ids)){
    try{paths.push(manager.skill(id).path)}
    catch{ /* The final scope check reports missing or replaced targets by name. */ }
  }
  if(!paths.length)return;
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{paths},execArgv:[]});
    const abort=()=>worker.terminate();
    signal?.addEventListener('abort',abort,{once:true});
    let result;
    worker.once('message',value=>{result=value});
    worker.once('error',reject);
    worker.once('exit',code=>{
      signal?.removeEventListener('abort',abort);
      if(signal?.aborted)reject(signal.reason);
      else if(code||!result)reject(Error('审查文件预检未完成，请重试。'));
      else resolve(result);
    });
  });
}

const stamp=s=>[s.dev,s.ino,s.ctimeMs,s.mtimeMs,s.mode,s.size].join('/');

export function checkedDigest(path,preflight){
  const result=preflight?.get(path);
  if(!result)return digest(path);
  if(result.error)throw Error(result.error);
  for(const [file,previous] of result.files){
    if(stamp(fs.lstatSync(file))!==previous)throw Error('预检期间文件已变化，请重新扫描。');
  }
  return result.hash;
}

if(parentPort&&workerData?.paths){
  const results=new Map();
  for(const dir of workerData.paths){
    const files=[];
    try{results.set(dir,{files,hash:digest(dir,(file,stat)=>files.push([file,stamp(stat)]))})}
    catch(error){results.set(dir,{error:error.message})}
  }
  parentPort.postMessage(results);
}
