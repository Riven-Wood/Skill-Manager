export const menuOrderKey=(repoId,section,parentId=null)=>JSON.stringify([repoId,section,parentId]);
const byName = new Intl.Collator('zh-CN',{numeric:true});
export function menuNodes(state,repoId,section,parentId=null){
  if(section!=='skills')throw Error('仅支持技能菜单');
  const categories=state.categories,items=state.skills,kind='skill';
  const nodes=[...categories.filter(c=>c.repoId===repoId&&c.parentId===parentId).map(c=>({...c,kind:'category',key:`category:${c.id}`})),...items.filter(i=>i.repoId===repoId&&i.categoryId===parentId).map(i=>({...i,kind,key:`${kind}:${i.id}`}))];
  const order=state.menuOrder?.[menuOrderKey(repoId,section,parentId)]||[],rank=new Map(order.map((key,i)=>[key,i]));
  return nodes.sort((a,b)=>{
    const ra=rank.get(a.key),rb=rank.get(b.key);if(ra!==undefined||rb!==undefined)return (ra??Infinity)-(rb??Infinity);
    if(a.kind!==b.kind)return a.kind==='category'?-1:1;
    return byName.compare(a.name,b.name);
  });
}

// Keep the same sibling order as the sidebar. Skipping a branch also excludes all its descendants.
export function categoryTargets(state,repoId,exclude=null){
  const branches={categories:state.categories,menuOrder:state.menuOrder,skills:[]};
  const rows=[];
  function visit(parentId){
    for(const node of menuNodes(branches,repoId,'skills',parentId)){
      if(node.id===exclude)continue;
      rows.push(node);
      visit(node.id);
    }
  }
  visit(null);
  return rows;
}
