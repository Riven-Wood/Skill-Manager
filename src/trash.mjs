import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {digest} from './core.mjs';

// macOS can move only part of a batch. Commit the intent first, then reconcile
// the source directories, including after a crash. Never retry a system move on launch.
export function reconcilePurge(manager) {
  const {state}=manager;
  if(!state.purging)return 0;
  const ids=new Set(state.purging);
  const moved=state.trash.filter(s=>ids.has(s.id)&&!fs.lstatSync(s.path,{throwIfNoEntry:false}));
  manager.tx(()=>{
    state.trash=state.trash.filter(s=>!moved.includes(s));
    delete state.purging;
    if(moved.length)manager.event(`已移至系统废纸篓：${moved.length} 个技能`);
  });
  for(const s of moved){
    // The per-skill container is empty after a successful handoff. Never recurse.
    try{manager.safe(s.path);fs.rmdirSync(path.dirname(s.path))}catch{/* Keep nonempty or inaccessible containers. */}
  }
  return moved.length;
}

export function purgeSkills(manager,ids) {
  const items=manager.selectSkills(ids,manager.state.trash);
  for(const s of items){
    if(s.path!==manager.trashPath(s))throw Error('回收站目录无效');
    manager.checkSkillDirectory(s);
    if(digest(s.path)!==s.hash)throw Error(`「${s.name}」移入回收站后文件有变化，请先恢复并核对。`);
  }
  manager.tx(()=>{manager.state.purging=ids});
  let error;
  try{
    const result=childProcess.spawnSync('/usr/bin/trash',items.map(s=>s.path),{encoding:'utf8',timeout:60000});
    if(result.error||result.status!==0)error=result.error?.message||result.stderr?.trim()||'系统未完成移动';
  }catch(e){error=e.message}
  const count=reconcilePurge(manager);
  if(count!==items.length)throw Error(`已移至系统废纸篓 ${count} 个，仍有 ${items.length-count} 个保留在回收站。${error||'请检查系统权限后重试。'}`);
  return {count};
}
