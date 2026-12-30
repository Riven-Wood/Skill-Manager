import {resumeClassifications} from './organization.mjs';
import {domainIdentities} from './domain-identity.mjs';
export {scanSummary} from './scan-summary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const canonical=file=>fs.realpathSync.native(file);
const keyFor=value=>'entry-'+createHash('sha256').update(value).digest('hex').slice(0,32);


function pluginLocation(repoId,file,home) {
  const root=path.join(home,'.codex/plugins/cache');
  const parts=path.relative(root,file).split(path.sep);
  const cached=parts.length>=5&&parts[0]!=='..'&&!path.isAbsolute(parts[0]);
  const key=cached?parts.slice(3).join('/'):file;
  const location=JSON.stringify([repoId,...(cached?parts.slice(0,2):[]),key]);
  return {root,parts,cached,key,location};
}

// Older non-cache ids used the host name instead of the entry path. Keep the
// old id only when both the location and the previous source hash agree.
export function indexLegacyPlugins(state,home) {
  for(const item of state.catalog?.items||[]) {
    if(item.source!=='plugin'||item.codexConfirmedAt||!item.path)continue;
    const {cached,key,parts,location}=pluginLocation(item.repoId,path.join(item.path,'SKILL.md'),home);
    if(cached&&keyFor(JSON.stringify([item.repoId,parts[1]+'@'+parts[0],key]))===item.id)continue;
    state.legacyPluginIds??={};
    state.legacyPluginIds[item.id]={location,oldKey:cached?key:item.name};
  }
}

function pluginManifest(manifest,manifests) {
  if(manifests.has(manifest))return manifests.get(manifest);
  const stat=fs.lstatSync(manifest,{throwIfNoEntry:false});
  const fields={};
  if(stat?.isFile()&&stat.size<=256000){
    try {
      const meta=JSON.parse(fs.readFileSync(manifest,'utf8'));
      if(typeof meta.interface?.displayName==='string')fields.name=meta.interface.displayName;
      if(typeof meta.version==='string')fields.version=meta.version;
      fields.description=[meta.description,meta.interface?.shortDescription].filter(v=>typeof v==='string').join(' ').slice(0,1200);
    }catch{/* The active entry still has its identifier and cache version. */}
  }
  manifests.set(manifest,fields);
  return fields;
}

function pluginInfo(file,entry,home,repoId,manifests) {
  const {root,parts,cached,key,location}=pluginLocation(repoId,file,home);
  if(!cached&&!entry.pluginId)return null;
  const inferred=parts[1]+'@'+parts[0];
  const pluginId=cached&&entry.pluginId&&entry.pluginId!==inferred?JSON.stringify([inferred,entry.pluginId]):entry.pluginId||inferred;
  const fields=cached?pluginManifest(path.join(root,...parts.slice(0,3),'.codex-plugin','plugin.json'),manifests):{};
  return {name:(entry.pluginId||inferred).split('@')[0],version:cached?parts[2]:'',description:'',...fields,pluginId,key,location};
}

function external(entry,file,repoId,home,legacy,manifests) {
  const plugin=pluginInfo(file,entry,home,repoId,manifests);
  const dir=path.dirname(file);
  const identity=plugin?[plugin.pluginId,plugin.key]:[file];
  let id=keyFor(JSON.stringify([repoId,...identity]));
  if(plugin&&legacy) {
    if(legacy[id]&&legacy[id].location!==plugin.location)id=keyFor(JSON.stringify([repoId,...identity,plugin.location]));
    for (const [oldId,record] of Object.entries(legacy)) {
      if(record.location===plugin.location&&oldId===keyFor(JSON.stringify([repoId,entry.pluginId,record.oldKey]))) {
        id=oldId;
        break;
      }
    }
  }
  const stat=fs.statSync(file);
  if(!stat.isFile())throw Error('技能入口不是普通文件');
  return {
    id,repoId,path:dir,slug:path.basename(dir),
    source:plugin?'plugin':'external',readOnly:true,codexStatus:entry.enabled?'enabled':'disabled',categoryId:null,
    name:entry.name,description:entry.description||entry.shortDescription||'',
    pluginName:plugin?.name,version:plugin?.version,
    searchAliases:[plugin?.name,plugin?.pluginId,plugin?.description,entry.interface?.displayName,entry.shortDescription].filter(Boolean).join(' '),
    revision:stat.mtimeMs+'-'+stat.size
  };
}

function markStatus(skill,status,time) {
  if (status==='disabled'||skill.codexStatus==='disabled') skill.keepDisabledPath=true;
  if (status==='enabled') delete skill.keepDisabledPath;
  if (status==='pending') {
    if (skill.codexStatus&&skill.codexStatus!=='pending') skill.lastCodexStatus=skill.codexStatus;
  } else {
    skill.lastCodexStatus=status;
    skill.codexConfirmedAt=time;
  }
  skill.codexStatus=status;
}

export function catalogWarning(manager,repoId,message) {
  return manager.tx(()=>{
    const {state}=manager, old=state.catalog;
    const scope=manager.sharedRepoIds(repoId);
    const managed=state.skills.filter(s=>scope.includes(s.repoId));
    const identities=domainIdentities(manager);
    const items=old?.repoId===repoId?old.items.filter(item=>!identities.matchesDir(item.path)):[];
    const issues=managed.length||items.length?[]:[{repoId,agentId:'codex',path:manager.repo(repoId).path,error:message}];
    state.catalog={repoId,agentId:'codex',items,warning:message,issues};
    for (const skill of [...managed,...items]) markStatus(skill,'pending');
    resumeClassifications(manager,managed);
  });
}

// A missing row is conclusive only for a complete inventory. Preserve known
// read-only entries as well so a transient failure cannot erase their identity.
export function syncCatalog(manager,repoId,inventory,{inspectOnly=false}={}) {
  const {state,home}=manager;
  if (!Array.isArray(inventory?.skills)) throw Error('Codex 未返回有效技能清单');
  const identities=domainIdentities(manager);
  const scope=manager.sharedRepoIds(repoId);
  const managed=state.skills.filter(s=>scope.includes(s.repoId));
  const unrelated=state.repos.filter(r=>!scope.includes(r.id));
  const byDir=new Map(managed.map(s=>[s.path,s]));
  const previous=state.catalog?.repoId===repoId?state.catalog.items:[];
  const knownNested=new Map(previous.map(s=>[s.path,s]));
  const statuses=new Map(),items=new Map(),confirmedHeaders=new Map();
  const manifests=new Map();
  const errors=[...(inventory.errors||[])];
  const time=Date.now();
  for (const entry of inventory.skills) {
    if (!entry||typeof entry.scope!=='string'){
      errors.push({path:entry?.path,message:'清单中有无效入口'});
      continue;
    }
    if (entry.scope!=='user') continue;
    try {
      if (typeof entry.enabled!=='boolean'||!path.isAbsolute(entry.path)||path.basename(entry.path)!=='SKILL.md'||!entry.name)
        throw Error('Codex 返回的技能信息不完整');
      const file=canonical(entry.path);
      if (identities.matchesFile(file)) continue;
      if (file.startsWith(path.join(manager.root,'trash')+path.sep)||unrelated.some(r=>file.startsWith(r.path+path.sep))) continue;
      const dir=path.dirname(file), skill=byDir.get(dir);
      if (skill) {
        if(skill.metadataNotice){
          const matches=entry.name===skill.name&&entry.description===skill.description;
          confirmedHeaders.set(skill.id,matches&&confirmedHeaders.get(skill.id)!==false);
        }
        if (!entry.enabled||!statuses.has(skill.id)) statuses.set(skill.id,entry.enabled?'enabled':'disabled');
        continue;
      }
      const item=external(entry,file,repoId,home,state.legacyPluginIds,manifests);
      let ancestor=path.dirname(dir);
      while (ancestor!==path.dirname(ancestor)&&!byDir.has(ancestor)) ancestor=path.dirname(ancestor);
      const owner=byDir.get(ancestor);
      if (owner) {
        item.ownerId=owner.id;
        item.relativePath=path.relative(owner.path,dir);
        const prior=knownNested.get(dir);
        item.id=prior&&(!prior.ownerId||prior.ownerId===owner.id)?prior.id:
          keyFor(JSON.stringify([repoId,owner.id,item.relativePath]));
      }
      if (items.get(item.id)?.codexStatus==='disabled') continue;

      items.set(item.id,item);
    } catch(error) { errors.push({path:entry.path,message:error.message}); }
  }
  const apply=()=>{
    const issues=[];
    for (const error of errors) {
      if (!error.path||typeof error.path!=='string') continue;
      let location=error.path;
      try { location=canonical(location); } catch { /* A missing file can still be matched by its managed alias. */ }
      const ref=state.refs.find(r=>location===r.path||location.startsWith(r.path+path.sep));
      if (ref) location=ref.target+location.slice(ref.path.length);
      const dir=path.basename(location)==='SKILL.md'?path.dirname(location):location;
      const skill=byDir.get(dir);
      if (skill) statuses.set(skill.id,'pending');
      for (const item of items.values()) if (item.path===dir) {
        const old=knownNested.get(dir);
        if(old){item.codexStatus=old.codexStatus;item.lastCodexStatus=old.lastCodexStatus;item.codexConfirmedAt=old.codexConfirmedAt}
        else delete item.codexStatus;
        markStatus(item,'pending');
      }
      const origin=state.repos.find(r=>location.startsWith(r.path+path.sep));
      if (origin&&!scope.includes(origin.id)) continue;
      issues.push({path:location,repoId:origin?.id||repoId,agentId:'codex',error:String(error.message||error.error||'清单读取失败').slice(0,500)});
    }
    for (const s of managed) {
      markStatus(s,statuses.get(s.id)||(errors.length?'pending':'missing'),time);
      if(confirmedHeaders.get(s.id)&&['enabled','disabled'].includes(s.codexStatus))s.codexHeaderHash=s.hash;
      else delete s.codexHeaderHash;
    }
    for (const item of previous) if (!items.has(item.id)) {
      if (!errors.length&&(!item.ownerId||!fs.existsSync(path.join(item.path,'SKILL.md')))) continue;
      if (identities.matchesDir(item.path)) continue;
      markStatus(item,errors.length?'pending':'missing',time);
      items.set(item.id,item);
    }
    for(const item of items.values())if(item.codexStatus!=='pending')markStatus(item,item.codexStatus,time);
    const catalog={repoId,agentId:'codex',items:[...items.values()].sort((a,b)=>a.id.localeCompare(b.id)),issues};
    manager.personal.restore(catalog.items);
    if (errors.length) catalog.warning='Codex 有 '+errors.length+' 项无法读取。'+String(errors[0].message||errors[0].error||errors[0].path||'请核对技能文件。').slice(0,220);
    state.catalog=catalog;
    if(inspectOnly)return;
    resumeClassifications(manager,managed);
    if (scope.length>1&&!errors.length&&!scope.some(id=>manager.repo(id).scanError)) {
      const agents=state.agents.filter(a=>scope.includes(a.repoId));
      const codex=agents.find(a=>a.id==='codex');
      // Newly exposed entries require a second skills/list. Until it succeeds,
      // do not change sharing between the other agents based on absent rows.
      const count=state.refs.length;
      if (codex) manager.syncLinks([codex]);
      if (state.refs.length===count) manager.syncLinks(agents.filter(a=>a!==codex));
    }
    return catalog.warning;
  };
  return inspectOnly?apply():manager.tx(apply);
}
