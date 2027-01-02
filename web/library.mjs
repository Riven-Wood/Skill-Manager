const normalize = value => String(value || '').normalize('NFKC').toLowerCase();
let wordSegmenter,graphemeSegmenter;

function queryWords(term) {
  wordSegmenter ??= new Intl.Segmenter('zh', {granularity:'word'});
  return term.split(/\s+/).flatMap(part => {
    const words = Array.from(wordSegmenter.segment(part)).filter(w=>w.isWordLike).map(w=>w.segment);
    return words.length > 1 && words.some(w=>w.length > 1) ? words : [part];
  });
}

function matchesAbbreviation(name, term) {
  let index = 0;
  for (const char of term) {
    const found = name.indexOf(char,index);
    if (found < 0) return false;
    index = found + char.length;
  }
  return true;
}

function matchRanges(value,term,words) {
  if (!value) return [];
  const normalized=value.normalize('NFKC');
  const text=normalized.toLowerCase();
  const ranges=[];
  for(const word of words.length>1&&text.includes(term)?[term]:words){
    const start=text.indexOf(word);
    if(start!==-1)ranges.push([start,start+word.length]);
  }
  if(!ranges.length)return ranges;
  ranges.sort((a,b)=>a[0]-b[0]||b[1]-a[1]);
  // NFKC can expand one character into several. Never slice the original at a normalized offset.
  if(normalized!==value||text.length!==value.length){
    graphemeSegmenter??=new Intl.Segmenter('zh',{granularity:'grapheme'});
    const offsets=[];
    for(const {segment,index} of graphemeSegmenter.segment(value)){
      const span=[index,index+segment.length];
      const length=normalize(segment).length;
      for(let i=0;i<length;i++)offsets.push(span);
    }
    if(offsets.length!==text.length)return [];
    return ranges.map(([start,end])=>[offsets[start][0],offsets[end-1][1]]);
  }
  return ranges;
}

function matchRank({names,text}, term, words) {
  if (names.includes(term)) return 0;
  if (names.some(name=>name.startsWith(term))) return 1;
  if (names.some(name=>name.includes(term))) return 2;
  if (words.every(word=>names.some(name=>name.includes(word)))) return 3;
  if (words.length===1 && names.some(name=>matchesAbbreviation(name,term))) return 4;
  if (words.every(word=>text.includes(word)||names.some(name=>name.includes(word)))) return 5;
  return -1;
}

const alphabet=new Intl.Collator('zh-CN',{numeric:true});
const byName=(a,b)=>alphabet.compare(a.displayName||a.name,b.displayName||b.name)||a.id.localeCompare(b.id);
const recentFirst=(a,b)=>(b.lastUsedAt||0)-(a.lastUsedAt||0)||(b.useCount||0)-(a.useCount||0)||
  byName(a,b);
const preferred=(a,b)=>Number(!!b.favorite)-Number(!!a.favorite)||recentFirst(a,b);
const orders={name:byName,used:recentFirst,count:(a,b)=>(b.useCount||0)-(a.useCount||0)||recentFirst(a,b)};

export function createLibrary(state,repoId,agentId='',quick=false) {
  const group=state.unifiedRepoIds||[];
  const combined=repoId==='unified'||!!agentId&&group.includes(repoId);
  const scope=new Set(combined?group:[repoId]);
  const origin=new Map((state.repos||[]).map(r=>[r.id,r.name]));
  const categories = new Map(state.categories.filter(c=>scope.has(c.repoId)).map(c=>[c.id,c]));
  const paths = new Map();
  function categoryName(id) {
    const category = categories.get(id);
    if (!category) return '未分类';
    if (!paths.has(id)) {
      const parent = category.parentId ? categoryName(category.parentId)+' / ' : '';
      paths.set(id,parent+category.name);
    }
    return paths.get(id);
  }
  function descendant(id,parent) {
    for (let at=id; at; at=categories.get(at)?.parentId) if (at===parent) return true;
    return false;
  }

  const codexRepo=state.catalog?.repoId;
  const catalog=codexRepo&&(scope.has(codexRepo)||group.includes(codexRepo)&&group.includes(repoId))&&(!agentId||agentId==='codex') ? state.catalog : null;
  const managed=[],inactive=[];
  for (const skill of state.skills) {
    if (!scope.has(skill.repoId)) continue;
    if(agentId&&agentId!=='codex'&&skill.repoId!==repoId&&['disabled','missing','pending'].includes(skill.codexStatus))continue;
    if(quick&&((catalog&&skill.codexStatus==='pending')||skill.scanError))continue;
    if (catalog&&['disabled','missing'].includes(skill.codexStatus)) inactive.push(skill);
    else managed.push(skill);
  }
  const extra=[];
  for(const item of catalog?.items||[]){
    if(!scope.has(item.repoId))continue;
    if(item.codexStatus==='enabled'||!quick&&item.codexStatus==='pending')extra.push(item);
    else if(!quick)inactive.push(item);
  }
  const items=managed.concat(extra);
  const trash=(state.trash||[]).filter(s=>scope.has(s.repoId)).sort((a,b)=>b.deletedAt-a.deletedAt);
  const byId=new Map([...items,...inactive,...trash].map(s=>[s.id,s]));
  const unavailable=new Set(inactive.map(s=>s.id));
  const deleted=new Set(trash.map(s=>s.id));
  const isTrashed=s=>deleted.has(s.id);
  const isInactive=s=>unavailable.has(s.id);
  const canManage=s=>!!s&&!s.readOnly&&!isInactive(s)&&!isTrashed(s);

  const suites=new Map(),suiteBySkill=new Map();
  if(!quick)for(const skill of [...managed,...inactive]){
    const name=skill.suite?.trim();
    if(skill.readOnly||!name)continue;
    const key='suite:'+skill.repoId+':'+name;
    if(!suites.has(key))suites.set(key,{key,label:combined?origin.get(skill.repoId)+' / '+name:name,items:[]});
    const suite=suites.get(key);
    suite.items.push(skill);
    suiteBySkill.set(skill.id,suite);
  }

  // Empty categories remain valid drop targets, even under a branch of disabled skills.
  const hidden=new Set();
  for(const skill of [...inactive,...trash]) {
    for(let id=skill.categoryId;id&&!hidden.has(id);id=categories.get(id)?.parentId)hidden.add(id);
  }
  function retainBranch(id){
    while(id&&hidden.delete(id))id=categories.get(id)?.parentId;
  }
  for(const skill of managed)retainBranch(skill.categoryId);
  for(const c of categories.values()){
    if(c.scanError)retainBranch(c.id);
    if(!hidden.has(c.id))retainBranch(c.parentId);
  }
  const menuState={
    workflowCount:state.workflows?.filter(w=>w.repoId===repoId).length||0,
    suites:[...suites.values()].sort((a,b)=>alphabet.compare(a.label,b.label)),
    categories:[...categories.values()].filter(c=>!hidden.has(c.id)),
    skills:managed,menuOrder:state.menuOrder,availableCount:items.length,inactiveCount:inactive.length,trashCount:trash.length
  };
  if(combined){
    // Only the navigation tree projects the selected sources into one namespace.
    menuState.combined=true;
    menuState.categories=menuState.categories.map(c=>({...c,repoId,name:c.parentId?c.name:origin.get(c.repoId)+' / '+c.name}));
    menuState.skills=managed.map(s=>({...s,repoId,displayName:s.categoryId?s.displayName:origin.get(s.repoId)+' / '+(s.displayName||s.name)}));
  }
  const fields = new Map();
  function searchable(skill) {
    if (!fields.has(skill)) {
      fields.set(skill,{
        names:[normalize(skill.name),normalize(skill.displayName)].filter(Boolean),
        text:normalize([origin.get(skill.repoId),skill.source,skill.slug,skill.note,skill.description,skill.pluginName,skill.searchAliases,
          skill.readOnly?'':categoryName(skill.categoryId)].join(' '))
      });
    }
    return fields.get(skill);
  }
  function filter(category) {
    if(suites.has(category))return suites.get(category).items;
    switch (category) {
      case 'all': return items;
      case 'favorites': return items.filter(s=>s.favorite);
      case 'recent': return items.filter(s=>s.lastUsedAt);
      case 'none': return managed.filter(s=>!s.categoryId);
      case 'inactive': return inactive;
      case 'trash': return trash;
      default: return items.filter(s=>descendant(s.categoryId,category));
    }
  }

  let previousKey, previousResult, previousTerm, previousWords;
  function searchWords(term){
    if(previousTerm!==term){
      previousTerm=term;
      previousWords=queryWords(term);
    }
    return previousWords;
  }
  function highlights(query) {
    const term=normalize(query).trim();
    if(!term)return null;
    const parts=searchWords(term);
    return value=>matchRanges(value,term,parts);
  }
  function searchCategory(category,searchScope){
    if (suites.has(category)||['favorites','recent','inactive','trash'].includes(category)) return category;
    return searchScope==='library'?'all':category;
  }
  function results({query,category,searchScope,home,order='default'}) {
    const term = normalize(query).trim();
    const scope = term ? searchCategory(category,searchScope) : category;
    const key = JSON.stringify([term,scope,home,order]);
    if (key===previousKey) return previousResult;
    const list = filter(scope);
    let result;
    if (term) {
      const words = searchWords(term);
      const groups = Array.from({length:6},()=>[]);
      for (const item of list) {
        const rank = matchRank(searchable(item),term,words);
        if (rank>=0) groups[rank].push(item);
      }
      result = orders[order]?groups.flat():groups.flatMap(group=>group.sort(preferred));
    } else if (home) {
      const recent = list.filter(s=>s.lastUsedAt&&!s.favorite).sort(recentFirst);
      const favorites=list.filter(s=>s.favorite).sort(recentFirst);
      // Keep the first row of both sections above the fold in the compact panel.
      if(favorites.length&&recent.length){
        result=recent.slice(0,3).concat(favorites).slice(0,12);
      }else result=(favorites.length?favorites:recent).slice(0,12);
    } else {
      result = !orders[order]&&['recent','favorites'].includes(scope) ? list.sort(recentFirst) : list;
    }
    if(orders[order])result=result.toSorted(orders[order]);
    previousKey = key;
    previousResult = result;
    return result;
  }
  return {state,repoId,agentId,combined,results,highlights,searchCategory,categoryName,descendant,menuState,suites,suiteBySkill,items,inactive,trash,byId,isInactive,isTrashed,canManage,catalog};
}
