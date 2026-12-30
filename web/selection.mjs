// Every window owns its own selection. Keep the original identity and name for
// entries that disappear between polling and confirmation.
export function selectionScope(category) {
  return ['trash','inactive'].includes(category) ? category : 'library';
}

export function createSelection() {
  const sets={library:new Map(),inactive:new Map(),trash:new Map()};
  let entries=sets.library;
  return {
    get size(){return entries.size},
    [Symbol.iterator](){return entries.keys()},
    has:id=>entries.has(id),
    get:id=>entries.get(id),
    add(item){if(!entries.has(item.id))entries.set(item.id,item)},
    delete:id=>entries.delete(id),
    clear:()=>entries.clear(),
    switchTo(category){entries=sets[selectionScope(category)]},
    reset(){for(const set of Object.values(sets))set.clear();entries=sets.library},
    update(list,on){
      for(const item of list)if(!item.readOnly){
        if(on)this.add(item);
        else this.delete(item.id);
      }
    }
  };
}

export function selectionSummary(ids,list) {
  const visible=new Set(list.map(s=>s.id));
  const current=ids.filter(id=>visible.has(id));
  const outside=ids.length-current.length;
  return {current,outside,visible};
}

export function affectedAgents(state,skill){
  const group=state.unifiedRepoIds||[];
  return state.agents.filter(a=>a.repoId===skill.repoId || group.includes(skill.repoId)&&group.includes(a.repoId));
}

export function expectedScope(state,items){
  return {
    items:items.map(({id,repoId,path,categoryId,hash,codexStatus,manual,deletedAt})=>
      ({id,repoId,path,categoryId,hash,codexStatus,manual,deletedAt})),
    trees:Object.fromEntries(state.repos.map(repo=>[repo.id,repo.treeVersion])),
    agents:state.agents.map(({id,repoId})=>({id,repoId})),
    unifiedRepoIds:state.unifiedRepoIds||[]
  };
}

export function selectionProblem(skill,view,category,operation){
  if(!skill)return '已移除或不在当前仓库范围';
  const scope=selectionScope(category);
  if(view.isTrashed(skill)!==(scope==='trash'))return view.isTrashed(skill)?'已进入回收站':'已恢复';
  if(view.isInactive(skill)!==(scope==='inactive'))return view.isInactive(skill)?
    (skill.codexStatus==='disabled'?'Codex 已停用':'Codex 未识别'):'启用状态已改变';
  if(skill.readOnly&&operation!=='copy')return '只读项，仅可复制';
  if(view.catalog&&skill.codexStatus==='pending'&&['review','copy','inspect'].includes(operation))return 'Codex 状态待确认，请重新扫描';
  if(skill.scanError&&['review','copy','inspect'].includes(operation))return '本次未更新，请检查文件并重新扫描';
  if(operation==='unlock'&&!skill.manual)return '已由自动分类管理';
  return '';
}
