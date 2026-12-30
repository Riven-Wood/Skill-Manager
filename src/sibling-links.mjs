import fs from 'node:fs';
import path from 'node:path';
import {exists,identity,readBody,within} from './skill-files.mjs';

function localFile(root,file){
  if(!within(root,file))return false;
  let current=root;
  for(const part of path.relative(root,file).split(path.sep)){
    current=path.join(current,part);
    const entry=fs.lstatSync(current,{throwIfNoEntry:false});
    if(!entry||entry.isSymbolicLink())return false;
  }
  const stat=fs.statSync(file);
  return stat.isFile()||stat.isDirectory();
}

export function verifiedLocation(manager,skill,ref){
  if(!/^(?:\.\.\/|~\/|\/|\$)/.test(ref))return false;
  try{
    const raw=decodeURIComponent(ref.split('#')[0]);
    if(raw.startsWith('../'))return verifiedRelative(manager,skill,raw);
    if(raw.split('/').includes('..')||/[\x00*?<>|\\]/.test(raw))return false;
    const variable=raw.match(/^\$(?:\{(?:CLAUDE_)?SKILL_DIR\}|(?:CLAUDE_)?SKILL_DIR)\/(.+)$/);
    if(variable)return localFile(skill.path,path.resolve(skill.path,variable[1]));
    const file=raw.startsWith('~/')&&manager.home?path.join(manager.home,raw.slice(2)):raw;
    if(!path.isAbsolute(file))return false;
    if(within(skill.path,file))return localFile(skill.path,file);
    const entry=manager.state.refs.find(r=>within(r.path,file));
    if(!entry)return false;
    const peer=manager.state.skills.find(s=>s.id===entry.skillId&&s.repoId===skill.repoId);
    if(!peer||peer.path!==entry.target)return false;
    manager.checkRef(entry);
    manager.checkSkillDirectory(peer);
    return localFile(peer.path,path.join(peer.path,path.relative(entry.path,file)));
  }catch{return false}
}

function verifiedRelative(manager,skill,relative){
  if(/[\x00$*?{}<>~|\\]/.test(relative)||relative.replace(/^(?:\.\.\/)+/,'').split('/').includes('..'))return false;
  const file=path.resolve(skill.path,relative);
  if(skill.source==='plugin'&&manager.home){
    const cache=path.join(manager.home,'.codex/plugins/cache');
    const parts=path.relative(cache,skill.path).split(path.sep);
    if(!within(cache,skill.path)||parts.length<4)return false;
    return localFile(path.join(cache,...parts.slice(0,3)),file);
  }
  if(skill.readOnly)return false;
  const repo=manager.repo(skill.repoId);
  const link=repo.siblingLinks?.find(l=>l.path&&within(l.path,file));
  let target=file;
  if(link){
    if(identity(path.dirname(link.path))!==link.parentIdentity)return false;
    manager.checkRef(link);
    target=path.join(link.target,path.relative(link.path,file));
  }
  const peer=manager.state.skills.find(s=>s.repoId===repo.id&&within(s.path,target));
  if(!peer||link&&peer.id!==link.skillId)return false;
  manager.checkSkillDirectory(peer);
  return localFile(peer.path,target)&&fs.realpathSync.native(skill.path+'/'+relative)===target;
}

// Resolve legacy records from the last physical layout before categories become display-only.
export function upgradeSiblingLinks(manager){
  const {skills,categories,repos}=manager.state;
  for(const repo of repos){
    for(const link of repo.siblingLinks??[]){
      if(link.path)continue;
      const owner=skills.find(s=>s.repoId===repo.id&&s.categoryId===link.categoryId&&
        s.siblingTargets?.some(t=>t.id===link.skillId&&t.slug===link.slug));
      if(!owner)continue;
      const parent=path.dirname(owner.path);
      const prior=categories.find(c=>c.id===link.categoryId&&c.repoId===repo.id);
      if(!within(repo.path,parent)||(!prior?.identity&&parent!==repo.path))continue;
      link.path=path.join(parent,link.slug);
      link.parentIdentity=prior?.identity??identity(repo.path);
      delete link.categoryId;
    }
  }
}

function physicalParent(manager,repo,parent){
  if(!within(repo.path,parent))throw Error('技能引用超出仓库：'+parent);
  manager.safe(parent);
  return identity(parent);
}

// A directory name alone cannot establish which installed copy a reference meant.
function originalPeer(source,slug,previous,oldPaths,entries,byPath){
  const old=previous.get(source.id);
  const neighbor=old&&oldPaths.get(path.join(path.dirname(old.path),slug));
  if(neighbor)return neighbor.id;
  const matches=new Set();
  for(const ref of entries.get(source.id)??[]){
    const peer=byPath.get(path.join(path.dirname(ref.path),slug));
    if(peer)matches.add(peer.skillId);
  }
  if(matches.size===1)return matches.values().next().value;
}

export function syncSiblings(manager,repo,before){
  const skills=manager.state.skills.filter(s=>s.repoId===repo.id);
  const current=new Map(skills.map(s=>[s.id,s]));
  const locations=new Map(skills.map(s=>[s.path,s.id]));
  const prior=before.skills.filter(s=>s.repoId===repo.id);
  const previous=new Map(prior.map(s=>[s.id,s]));
  const oldPaths=new Map(prior.map(s=>[s.path,s]));
  const originals=manager.state.refs.filter(r=>r.backup&&current.has(r.skillId));
  const entries=Map.groupBy(originals,r=>r.skillId);
  const byPath=new Map(originals.map(r=>[r.path,r]));
  const refresh=!repo.siblingLinks||manager.active?.scannedRepos?.has(repo.id);
  const needed=new Map();
  const managed=new Set();
  const parents=new Map();
  for(const source of skills){
    let targets=source.siblingTargets??[];
    if(!source.scanError&&(refresh||previous.get(source.id)?.hash!==source.hash)){
      manager.checkSkillDirectory(source);
      const body=readBody(source.path).toString('utf8').replace(/<!--[\s\S]*?(?:-->|$)/g,'');
      const refs=new Map();
      for(const match of body.matchAll(/(?:^|[\s(<"'\x60])\.\.\/([\p{L}\p{N}_][\p{L}\p{N}_.-]{0,119})\/([\p{L}\p{N}_./-]+)/gmu)){
        const [,slug,file]=match;
        if(file.split('/').some(part=>!part||part.startsWith('.')))continue;
        if(!refs.has(slug))refs.set(slug,[]);
        refs.get(slug).push(file);
      }
      targets=[...refs].flatMap(([slug,files])=>{
        const known=targets.find(t=>t.slug===slug);
        if(known)return [known];
        const id=originalPeer(source,slug,previous,oldPaths,entries,byPath)??locations.get(path.join(path.dirname(source.path),slug));
        const peer=current.get(id);
        if(!peer||peer===source||peer.scanError)return [];
        manager.checkSkillDirectory(peer);
        return files.some(file=>localFile(peer.path,path.join(peer.path,file)))?[{slug,id}]:[];
      });
      if(targets.length)source.siblingTargets=targets;
      else delete source.siblingTargets;
    }
    // A renamed folder can still contain links removed from the source text in the same scan.
    const parent=path.dirname(source.path);
    const moved=previous.get(source.id)?.path!==source.path;
    const parentIdentity=targets.length||moved&&repo.siblingLinks?.length?physicalParent(manager,repo,parent):null;
    if(parentIdentity)parents.set(parentIdentity,parent);
    for(const {slug,id} of targets){
      const peer=current.get(id);
      if(!peer||peer.scanError)continue;
      if(path.basename(slug)!==slug||slug.startsWith('.'))throw Error('无效的技能引用：'+slug);
      const file=path.join(parent,slug);
      if(file===peer.path)continue;
      if(needed.has(file)&&needed.get(file).skillId!==id)throw Error('技能间的引用存在同名冲突：'+file);
      manager.checkSkillDirectory(peer);
      if(!localFile(peer.path,path.join(peer.path,'SKILL.md')))continue;
      needed.set(file,{path:file,parentIdentity,slug,skillId:id,target:peer.path});
    }
  }
  for(const link of repo.siblingLinks??[]){
    if(!link.path||path.basename(link.path)!==link.slug)throw Error('无法确认原技能引用位置：'+link.slug);
    const parent=parents.get(link.parentIdentity)??path.dirname(link.path);
    const file=path.join(parent,link.slug);
    if(!within(repo.path,file))throw Error('技能引用超出仓库：'+file);
    manager.safe(parent);
    if(!exists(file))continue;
    if(identity(parent)!==link.parentIdentity)throw Error('技能引用的父目录已被替换：'+parent);
    const peer=current.get(link.skillId);
    if(peer?.path===file){
      manager.checkSkillDirectory(peer);
      continue;
    }
    manager.checkRef({path:file,target:link.target});
    if(needed.get(file)?.target!==link.target)manager.unlink(file,link.target);
    else managed.add(file);
  }
  for(const [file,link] of needed){
    if(physicalParent(manager,repo,path.dirname(file))!==link.parentIdentity)
      throw Error('技能引用位置已变化：'+file);
    if(!managed.has(file))manager.link(file,link.target);
  }
  repo.siblingLinks=[...needed.values()];
}
