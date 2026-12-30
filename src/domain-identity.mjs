import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {hashFile,within} from './skill-files.mjs';

export function domainIdentities({root,state}){
  const dir=path.join(root,'domain-entries');
  const privateRoot=fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()?fs.realpathSync.native(dir):dir;
  const hashes=new Set(),sizes=new Set();
  for(const entry of [...(state.domainEntries??[]),...(state.retiredDomainEntries??[])]){
    if(!entry?.hash||!entry.size)continue;
    hashes.add(entry.hash);
    sizes.add(entry.size);
  }
  // A sync client may materialize a directory link as a complete regular copy.
  function matchesFile(file){
    if(within(privateRoot,file))return true;
    if(!hashes.size)return false;
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat?.isFile()||!sizes.has(stat.size))return false;
    const digest=createHash('sha256');
    hashFile(digest,file);
    return hashes.has(digest.digest('hex'));
  }
  function matchesDir(location){
    try{
      const real=fs.realpathSync.native(location);
      return matchesFile(path.join(real,'SKILL.md'));
    }catch(error){
      if(!['ENOENT','ENOTDIR','ELOOP','EACCES','EPERM'].includes(error.code))throw error;
      return within(privateRoot,location);
    }
  }
  return {privateRoot,matchesFile,matchesDir,matchesBody:hash=>hashes.has(hash)};
}

export function overlapsDirectory(a,b){
  return within(a,b)||within(b,a);
}

export function requireWithdrawnEntries(state,agentId,removedRepos){
  if(state.domainEntries?.some(e=>e?.agentId===agentId&&(!removedRepos||removedRepos.includes(e.repoId))))
    throw Error('请先在技能索引中撤下受影响的领域入口，再调整仓库或停止管理。');
}
