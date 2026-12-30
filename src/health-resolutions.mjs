import fs from 'node:fs';
import path from 'node:path';
import {within} from './skill-files.mjs';

function stillPresent(root,{file,target,type}){
  if(!file||file.split('/').includes('..')||path.isAbsolute(file)&&!target)return false;
  const location=path.resolve(root,file);
  try{
    if(fs.realpathSync.native(location)!==(target||location))return false;
    const st=fs.statSync(location);
    if(type==='directory')return st.isDirectory();
    if(type==='executable')fs.accessSync(location,fs.constants.X_OK);
    return st.isFile()&&st.size>0&&['file','executable'].includes(type);
  }catch{return false}
}

// A contextual decision expires with the reviewed text. A relocated dependency
// must also be present on every check, even if the text has not changed.
export function resolvedReference(manager,skill,version,line,ref,issue='missing'){
  const review=manager.state.healthResolutions?.[skill.id];
  if(!version||review?.version!==version)return false;
  const entry=review.records.find(r=>(r.issue??'missing')===issue&&r.line===line&&r.ref===ref);
  if(!entry)return false;
  if(entry.kind==='verified')return !!entry.checks?.length&&entry.checks.every(check=>stillPresent(skill.path,check));
  if(entry.kind==='context')return !!line&&!!entry.reason;
  if(!entry.file||path.isAbsolute(entry.file)||entry.file.split('/').includes('..')||
     path.basename(entry.file)!==path.basename(ref))return false;
  let root;
  if(entry.kind==='skill')root=skill.path;
  if(entry.kind==='scripts'&&manager.home)root=path.join(manager.home,'.codex/scripts');
  if(entry.kind==='plugin'&&skill.source==='plugin'&&manager.home){
    const cache=path.join(manager.home,'.codex/plugins/cache');
    const parts=path.relative(cache,skill.path).split(path.sep);
    if(within(cache,skill.path)&&parts.length>=4)root=path.join(cache,...parts.slice(0,3));
  }
  if(!root)return false;
  const file=path.resolve(root,entry.file);
  try{
    return within(root,file)&&fs.realpathSync.native(file)===file&&fs.lstatSync(file).isFile();
  }catch{return false}
}
