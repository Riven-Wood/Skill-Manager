import {loadFeature,mountPage} from '/features.mjs';
import {createSelection,selectionScope,selectionSummary,selectionProblem,expectedScope,affectedAgents} from './selection.mjs';
import {changesMarkup,scanReport} from './scan-results.mjs';
import {copySkills} from './copy.mjs';
import {createSettings} from './settings.mjs';
import {categoryTargets} from '/menu-order.mjs';
import {mountCategoryPicker} from '/category-picker.mjs';
import {firstConnection,repoPicker,associationChoices,associationImpact,bindingImpact,connectionOptions} from '/repositories.mjs';
import {createLibrary} from '/library.mjs';
import {menuMarkup,setupMenuDrag,updateMenuSelection} from '/menu.js';
import {setupSidebarActions} from '/sidebar-actions.mjs';
const $=s=>document.querySelector(s),esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const quick=new URLSearchParams(location.search).get('mode')==='quick';if(quick)document.body.classList.add('quick');
let token,state,repoId='default',agentId='',category='all',page='skills',selected=null,query='',dialogAction,toastTimer,settingsTab='agents',undoId=null,nativePrefs='',searchScope='library',quickHome=quick,showCategories=false,selectionAnchor=null;
const expanded=new Set(['skills']);
let checked=createSelection(),renderPending=false,busy=false;
const hasNative = () => !!window.webkit?.messageHandlers?.native;
const native=(action,value='')=>window.webkit?.messageHandlers?.native?.postMessage({action,value});
const title=s=>s.displayName?.trim()||s.name;
async function request(url,options={}){const r=await fetch(url,{...options,headers:{'content-type':'application/json','x-skillmanager-token':token,...options.headers}});const data=await r.json();if(!r.ok)throw Error(data.error);return data}
async function action(method,args=[],expected){return (await request('/api/action',{method:'POST',body:JSON.stringify({method,args,expected})})).result}
function toast(text,undo=null){undoId=undo;$('#toast').innerHTML=`<span>${esc(text)}</span>${undo?'<button data-do="undo">撤销</button>':''}`;$('#toast').style.display='flex';clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').style.display='none',undo?12000:6000)}
let library,sidebarActions;
function currentLibrary() {
  if (!library || library.state!==state || library.repoId!==repoId || library.agentId!==agentId) library=createLibrary(state,repoId,agentId,quick);
  return library;
}
const categoryName = id => currentLibrary().categoryName(id);
let listOrder='default',searchOrigin=null;
const personalTab=()=>['favorites','recent'].includes(category);
const canSort=()=>!quick&&!['recent','inactive','trash'].includes(category)&&!activeSuite();
const skills = () => currentLibrary().results({query,category,searchScope,home:quick&&quickHome,order:canSort()?listOrder:'default'});
const skillById = id => currentLibrary().byId.get(id);
const activeSuite=()=>currentLibrary().suites.get(category);
const canCheck=s=>!currentLibrary().isInactive(s)||category==='inactive'&&!s.readOnly;
const selectable=list=>list.filter(s=>!s.readOnly&&canCheck(s));
const menuContext = () => ({state:currentLibrary().menuState,repoId,page,selected,category:quick&&quickHome?'home':category,expanded,quick});
const repos=value=>state.repos.map(r=>`<option value="${r.id}" ${r.id===value?'selected':''}>${esc(r.name)}</option>`).join('');
function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
const titleCounts = new WeakMap();
const sourceLabel = s=>s.source==='plugin'?['插件',s.pluginName,s.version].filter(Boolean).join(' · '):'外部技能 · Codex';
const inactiveLabel = s=>s.codexStatus==='disabled'?'Codex 已停用':s.codexStatus==='pending'?'待确认':'Codex 未识别';
const pending=s=>s?.codexStatus==='pending'&&!!currentLibrary().catalog;
function stateNotice(s){
  const prior={enabled:'已启用',disabled:'已停用',missing:'未识别'}[s.lastCodexStatus];
  const status=prior?'上次确认'+prior+(s.codexConfirmedAt?' · '+new Date(s.codexConfirmedAt).toLocaleString('zh-CN'):''):'尚无确认记录';
  return (pending(s)?`<p class="notice">Codex 状态待确认。${esc(status)}。</p>`:'')+
    (s.scanError?`<p class="notice">本次未更新 · ${esc(s.scanError)}</p>`:'')+
    (pending(s)||s.scanError||s.codexStatus==='missing'?scanButton('重新扫描'):'');
}
function duplicateLabel(s) {
  if (s.readOnly)return sourceLabel(s);
  const view=currentLibrary();
  const list=view.isTrashed(s)?view.trash:view.isInactive(s)?view.inactive:view.items;
  let counts = titleCounts.get(list);
  if (!counts) {
    counts = new Map();
    for (const skill of list) {
      const key = skill.repoId + '\0' + title(skill);
      counts.set(key,(counts.get(key)||0)+1);
    }
    titleCounts.set(list,counts);
  }
  const path = (view.combined?state.repos.find(r=>r.id===s.repoId)?.name+' / ':'')+categoryName(s.categoryId);
  return counts.get(s.repoId + '\0' + title(s))>1 ? (s.slug||s.id.slice(0,8))+' · '+path : path;
}
let selectedOwner='';
function settingsOwner(){
  if(repoId!=='unified')return repoId;
  const ids=state.unifiedRepoIds||[];
  const codex=state.agents.find(a=>a.id==='codex')?.repoId;
  return [selectedOwner,codex,...ids].find(id=>ids.includes(id))||state.repos[0].id;
}
function backgroundAgent(owner=settingsOwner()){
 const agents=state.background?.agents?.filter(a=>a.repoId===owner)||[];
 return agents.find(a=>a.available)||agents[0]||{
   available:false,
   reason:state.agents.some(a=>a.id==='codex')?'请在「Agent 与仓库」将 Codex 关联到当前仓库。':'请在「Agent 与仓库」接入 Codex，启用独立后台会话。'
 };
}
function classificationStatus(){
 const jobs=state.jobs.filter(j=>j.repoId===settingsOwner());
 const running=jobs.filter(j=>j.status==='running').length;
 const pending=jobs.filter(j=>j.status==='pending').length;
 const failed=jobs.filter(j=>j.status==='failed').length;
 const count=running+pending+failed;
 if(!state.preferences.autoClassify)return {text:'自动分类已暂停',detail:'开启后将继续处理待分类技能。',count};
 const agent=backgroundAgent();
 if(!agent.available)return {text:count?count+' 项暂时无法自动分类':'暂时无法自动分类',detail:agent.reason||'请检查 Codex 的接入状态。',count};
 if(running)return {text:agent.name+' 正在分类 '+running+' 项',detail:failed?failed+' 项未完成，可查看原因后重试。':'分类完成后将更新侧栏，文件位置不变。',count};
 if(failed)return {text:failed+' 项分类失败',detail:'请查看下方失败原因。重试不会影响已完成的分类。',count};
 if(pending)return {text:pending+' 项待分类',detail:state.background.active?'当前后台任务结束后将继续分类。':agent.name+' 将在独立会话中自动分类。',count};
 return {text:'当前没有待分类任务',detail:'新发现的技能将由 '+agent.name+' 在后台分类。',count:0};
}

const categoryTitle=()=>({all:'全部技能',none:'未分类',favorites:'收藏',recent:'最近使用',inactive:'未启用',trash:'回收站'}[category]||activeSuite()?.label||categoryName(category));
function empty(text,description){return `<div class="empty"><h2>${esc(text)}</h2><p>${esc(description)}</p></div>`}
function sidebar(){
  if(quick&&!showCategories)return '';
  return `<aside class="sidebar" aria-label="技能分类">
    ${quick?'':'<div class="brand"><img class="mark" src="/icon.png" alt="" width="32" height="32" draggable="false"><strong>Skill Manager</strong></div>'}
    ${quick?'':repoPicker(state,repoId)}
    <nav class="library-menus" aria-label="浏览技能">${menuMarkup(menuContext())}</nav>
    ${!quick?`<div class="sidebar-bottom">
      <button class="library-check" data-do="checks" aria-haspopup="dialog" title="在本机检查文件、引用和共享入口">${icon('health')}技能库体检</button>
      <button data-page="settings">${icon('settings')}设置</button>
    </div>`:''}
  </aside>`;
}

function binButtons(trashed,s=null,compact=false){
  const single=s?` data-single="${esc(s.id)}"`:'';
  const label=trashed?'移到废纸篓':'删除';
  const name=label+(s?' '+esc(title(s)):'所选技能');
  return (trashed?`<button data-bin="restoreSkills"${single} aria-haspopup="dialog">恢复</button>`:'')+
    `<button type="button" class="destructive${compact?' icon-button subtle':''}" data-bin="${trashed?'purgeSkills':'trashSkills'}"${single} title="${name}" aria-label="${name}" aria-haspopup="dialog">${icon('trash')}${compact?'':label}</button>`;
}
const categoryIcons=new Map([
  ['法律','law'],['法律实务','law'],['办公文档','skill'],['软件开发','code'],['教育与学习','book'],
  ['内容创作','art'],['网络检索与采集','network'],['学术研究','book']
]);
function skillGlyph(s){
  const category=categoryName(s.categoryId).split(' / ')[0];
  const glyph=s.readOnly?'plugin':categoryIcons.get(category)||'repo';
  return `<span class="skill-glyph" data-glyph="${glyph}" aria-hidden="true">${icon(glyph)}</span>`;
}
function markedText(value,ranges,excerpt=false){
  if(!ranges?.length)return esc(value);
  let cursor=excerpt&&ranges[0][0]>3?ranges[0][0]:0;
  let html=cursor?'<span class="match-prefix"><bdi>'+esc(value.slice(0,cursor))+'</bdi></span>':'';
  for(const [start,end] of ranges){
    if(end<=cursor)continue;
    html+=esc(value.slice(cursor,start))+'<mark>'+esc(value.slice(Math.max(cursor,start),end))+'</mark>';
    cursor=end;
  }
  return html+esc(value.slice(cursor));
}
function skillRow(s,hits=currentLibrary().highlights(query)){
  const view=currentLibrary(),inactive=view.isInactive(s),trashed=view.isTrashed(s),editable=!quick&&view.canManage(s);
  const draggable=editable&&!view.combined;
  const label=title(s),name=esc(label),path=(pending(s)?'待确认 · ':s.scanError?'未更新 · ':'')+duplicateLabel(s);
  const original=s.displayName&&label!==s.name&&!path.endsWith(' · '+s.name)?s.name:'';
  const nameHits=hits?.(label),originalHits=hits?.(original),pathHits=hits?.(path);
  let description=s.note||s.description||'暂无说明',descriptionHits;
  if(hits){
    const fields=[s.note,s.description];
    if(!nameHits.length&&!originalHits.length&&!pathHits.length)fields.push(s.searchAliases,s.slug);
    for(const field of fields){
      descriptionHits=hits(field);
      if(descriptionHits.length){description=field;break}
    }
  }
  return `<article class="skill-row ${highlighted===s.id?'highlighted ':''}${selected===s.id?'selected':''} ${checked.has(s.id)?'checked':''}" ${draggable?`draggable="true" data-menu-id="${s.id}" data-menu-kind="skill" data-menu-section="skills"`:inactive?`data-status="${s.codexStatus}"`:s.readOnly?`data-source="${esc(s.source)}"`:''}>
    ${draggable?`<span class="list-grip" aria-hidden="true">${icon('grip')}</span>`:''}
    ${quick?'':!canCheck(s)?'<span class="catalog-icon" aria-hidden="true"></span>':`<input type="checkbox" data-check="${s.id}" aria-label="选择 ${name}" ${checked.has(s.id)?'checked':''}>`}
    <button class="skill-main" draggable="${draggable}" data-skill="${esc(s.id)}" title="${name}${original?' · '+esc(original):''} · ${esc(path)}&#10;${esc(description)}" ${quick?'':`aria-expanded="${selected===s.id}"`}>
      ${skillGlyph(s)}
      <span class="skill-title"><strong>${markedText(label,nameHits)}</strong>${original&&(!hits||originalHits.length)?`<span class="original-name${hits?'':' secondary'}">${markedText(original,originalHits,true)}</span>`:''}</span>
      <span class="skill-desc">${trashed?'删除于 '+new Date(s.deletedAt).toLocaleString('zh-CN')+' · ':''}${markedText(description,descriptionHits,true)}</span>
      <span class="path-label" title="${esc(path)}">
        ${s.manual?`<span class="manual-mark" title="已固定分类，自动分类不会覆盖" aria-label="已固定分类">${icon('pin')}</span>`:''}
        <span>${markedText(path,pathHits,true)}</span>
      </span>
    </button>
    ${trashed?binButtons(true,s,true):inactive?`<span class="chip">${inactiveLabel(s)}</span>${s.readOnly||activeSuite()?'':binButtons(false,s,true)}`:`<div class="row-actions">
      <button class="row-copy" ${pending(s)||s.scanError?'disabled':''} data-copy-skill="${esc(s.id)}" aria-label="复制调用 ${name}" title="复制调用">${icon('copy')}<span>复制调用</span>${quick?'<kbd aria-hidden="true">↵</kbd>':''}</button>
      <button class="favorite ${s.favorite?'is-favorite':''}" data-favorite="${esc(s.id)}" aria-label="${s.favorite?'取消收藏':'收藏'} ${name}" title="${s.favorite?'取消收藏':'收藏'}" aria-pressed="${!!s.favorite}">${icon('star')}</button>
      ${editable?`<button class="icon-button row-more" data-skill-menu="${s.id}" aria-label="${name} 更多操作" title="更多操作" aria-haspopup="dialog">${icon('more')}</button>`:''}
    </div>`}
  </article>`;
}
const pageSize = 60;
let resultLimit = pageSize, previousListContext = '',highlighted=null;
const skillControl=id=>$('[data-skill="'+CSS.escape(id)+'"]');
function updateListContext() {
  const key = JSON.stringify([repoId,agentId,category,query,searchScope,listOrder,page,settingsTab,quickHome]);
  if (key === previousListContext) return false;
  previousListContext = key;highlighted=null;
  resultLimit = pageSize;
  return true;
}
const reviewable=s=>!s.readOnly&&!['missing','disabled','pending'].includes(s.codexStatus)&&!s.scanError;
function selectionTools(){
  if(!checked.size||quick)return '';
  const list=skills(),regular=!['inactive','trash'].includes(category),trash=category==='trash';
  const ids=[...checked],{outside}=selectionSummary(ids,list);
  const readonly=ids.filter(id=>skillById(id)?.readOnly).length;
  const expired=ids.filter(id=>selectionProblem(skillById(id),currentLibrary(),category,regular?'copy':'delete')).length;
  const cross=new Set(ids.map(id=>skillById(id)?.repoId)).size>1;
  return `<button data-do="selected" aria-haspopup="dialog" title="查看和调整已选技能">已选 ${ids.length} 项${outside?` · 筛选外 ${outside}`:''}${icon('step-next')}</button>
    ${regular?`<button class="primary" data-do="batch-copy" title="复制所选技能的调用指令">${icon('copy')}批量复制</button>
      <button data-do="batch-move" aria-haspopup="dialog" aria-label="批量移动" title="批量移动">${icon('folder')}<span>移动到…</span></button>
      <details class="batch-more"><summary aria-label="更多批量操作" title="更多批量操作">${icon('more')}</summary><div>
        ${!quick&&repoId!=='unified'?'<button data-do="create-workflow" aria-haspopup="dialog">创建工作流</button>':''}
        <button data-do="checks" aria-haspopup="dialog">体检已选技能</button>
        <button data-do="batch-unlock" aria-haspopup="dialog">恢复自动分类</button>
        ${binButtons(false)}
      </div></details>`:binButtons(trash)}
    <button class="subtle" data-do="clear-selection" title="取消选择" aria-label="取消选择">${icon('close')}</button>
    ${readonly||expired||cross&&regular?`<button class="selection-warning subtle" data-do="selected">${[expired&&expired+' 项状态已变化',readonly&&readonly+' 项只读',cross&&regular&&'跨仓库不能移动或审查'].filter(Boolean).join(' · ')}，查看并调整</button>`:''}`;
}
function syncChecks(){
  const all=$('#select-all');
  if(all){
    const choices=selectable(skills());
    all.checked=choices.length>0&&choices.every(s=>checked.has(s.id));
    all.indeterminate=!all.checked&&choices.some(s=>checked.has(s.id));
  }
  for(const box of document.querySelectorAll('[data-check]')){
    box.checked=checked.has(box.dataset.check);
    box.closest('.skill-row').classList.toggle('checked',box.checked);
  }
}
function updateChecks(){
  const tools=$('.batch-tools');
  if(!tools?.closest){render();return}
  const focus=document.activeElement;
  tools.innerHTML=selectionTools();
  syncChecks();
  if(!focus.isConnected)($('#select-all')||$('#search'))?.focus({preventScroll:true});
  const note=$('.outside-note');
  if(note&&!checked.size)note.remove();
  if(focus.closest('.skill-row'))revealRow(focus);
}
function revealRow(control){
  if(!control)return;
  const rect=control.closest('.skill-row').getBoundingClientRect(),content=$('.content');
  const bounds=content.getBoundingClientRect(),top=quick?$('.quick-tabs').getBoundingClientRect().bottom:$('#skill-results .page-title').getBoundingClientRect().bottom;
  const bottom=bounds.bottom;
  if(rect.top<top)content.scrollTop+=rect.top-top-5;
  else if(rect.bottom>bottom)content.scrollTop+=rect.bottom-bottom+5;
}
function showDetail(id){
  const previous=selected,searching=document.activeElement.id==='search';
  const old=$('.skill-row.selected');
  old?.classList.remove('selected');
  old?.querySelector('[data-skill]').setAttribute('aria-expanded','false');
  $('.skill-row.highlighted')?.classList.remove('highlighted');
  selected=id;
  highlighted=searching?id??highlighted??previous:null;
  const control=skillControl(id??highlighted??previous);
  if(id&&control){
    control.closest('.skill-row').classList.add('selected');
    control.setAttribute('aria-expanded','true');
  }
  if(highlighted)control?.closest('.skill-row').classList.add('highlighted');
  if(!inTrash())updateMenuSelection(category,selected);
  if(id!==previous){
    $('.workspace-body > .detail')?.remove();
    if(id)$('.workspace-body').insertAdjacentHTML('beforeend',details());
  }
  if(!searching)(control||$('#search'))?.focus({preventScroll:true});
  revealRow(control);
}
function showMore(focusFirst=false){
  const start=resultLimit;
  resultLimit+=pageSize;
  render({append:true});
  if(focusFirst){
    const control=skillControl(skills()[start].id);
    control.focus({preventScroll:true});
    revealRow(control);
  }
}
function resultRows(list,start=0){
  const home=quick&&quickHome&&!query.trim(),hits=currentLibrary().highlights(query);
  return list.slice(start,resultLimit).map((s,i)=>{
    const section=home&&(!i||!!list[i-1].favorite!==!!s.favorite);
    return (section?'<h2 class="quick-section">'+(s.favorite?'收藏':'最近使用')+'</h2>':'')+skillRow(s,hits);
  }).join('');
}
function moreResults(total){
  return total>resultLimit?`<button class="more-results" data-do="more-results">继续显示（剩余 ${total-resultLimit} 个）</button>`:'';
}
function orderControl(){
  const choices=[['default',query.trim()?'相关性':'默认顺序'],['name','按名称'],['used','最近调用'],['count','调用次数']];
  return `<label class="order-by">${icon('sort')}<select id="list-order" aria-label="技能排序" title="只调整显示顺序">
    ${choices.map(([value,label])=>`<option value="${value}" ${listOrder===value?'selected':''}>${label}</option>`).join('')}
  </select></label>`;
}
function skillList(before=''){
  return `<main class="content${inTrash()?' settings-content':''}"${inTrash()?' aria-label="回收站"':''}>
    ${before}
    <div id="skill-results">${skillResults()}</div>
  </main>${quick?'':`<div class="list-tools batch-tools" role="group" aria-label="批量操作">${selectionTools()}</div>`}`;
}
function skillResults(){
  const list=skills(),searching=!!query.trim(),home=quick&&quickHome&&!searching;
  const inactive=category==='inactive',trash=category==='trash',regular=!inactive&&!trash,choices=!quick?selectable(list):[];
  const heading=searching?'搜索结果':home?'常用技能':categoryTitle();
  const suite=activeSuite();
  const searchIn=currentLibrary().searchCategory(category,searchScope);
  const subtitle=searching?(searchIn==='all'?'整个技能库':categoryTitle()):
    suite?list.filter(currentLibrary().isInactive).length+' 个未启用':category==='recent'?'按复制调用时间排序':'';
  const custom=regular&&!suite&&!['all','none','favorites','recent'].includes(category);
  const libraryEmpty=!currentLibrary().items.length;
  const firstLaunch=!quick&&libraryEmpty&&category==='all'&&!searching&&!state.agents.length&&
    state.repos.length===1&&!state.trash?.length&&!currentLibrary().inactive.length;
  const branch=custom&&state.categories.find(c=>c.id===category);
  const emptyView=()=>{
    if(firstLaunch)return firstConnection(state);
    let symbol='folder',text='此分类暂无技能',hint='将技能拖到左侧分类，或在技能详情中选择“移动到”。';
    let button=quick?'':'<button data-do="browse-all">查看全部技能</button>';
    if(searching){
      symbol='search';
      text='没有匹配的技能';
      const broader=regular&&!suite&&searchIn!=='all';
      hint=trash?'这里只搜索当前仓库回收站中的技能。':inactive?'这里只搜索未启用的技能。':suite?'这里只搜索当前套件中的技能。':broader?'当前只搜索“'+categoryTitle()+'”。可以保留关键词，扩大搜索范围。':'试试名称、简称或用途关键词。';
      button=`<div class="actions">${broader?'<button class="primary" data-do="search-library">搜索整个技能库</button>':''}<button data-do="clear-search">清空搜索</button></div>`;
    }else if(trash){
      button='';symbol='trash';
      text='回收站为空';
      hint='从当前仓库删除的技能会保存在这里。';
    }else if(libraryEmpty&&currentLibrary().inactive.length){
      text='暂无已启用的技能';
      hint='扫描后未发现可用技能。';
      button=quick?'<button data-do="manage">打开管理窗口</button>':'<button data-menu-filter="inactive">查看未启用技能</button>';
    }else if(libraryEmpty){
      symbol='repo';
      text='此仓库暂无技能';
      const connected=state.agents.some(a=>a.repoId===repoId||repoId==='unified'&&state.unifiedRepoIds.includes(a.repoId));
      hint=quick?'请在管理窗口检查技能目录，或切换到其他 Agent。':connected?'请核对已接入的技能目录，添加技能后重新扫描。':'接入 Agent 后，即可在这里整理和调用已安装的技能。';
      button=quick?'<button data-do="manage">打开管理窗口</button>':'<button class="primary" data-settings="agents">管理仓库与 Agent</button>';
    }else if(home||category==='favorites'){
      symbol='star';
      text=home?'还没有常用技能':'还没有收藏';
      button='<button data-do="browse-all">查看全部技能</button>';
      hint=home?'搜索或浏览全部技能，收藏和最近使用的技能会显示在这里。':'点击技能旁的星标，即可将它加入收藏。';
    }else if(category==='recent'){
      symbol='recent';
      text='还没有使用记录';
      hint='复制调用后，技能会按使用时间排在这里。';
    }else if(category==='none'){
      text='所有技能都已分类';
      hint='未归入分类的技能会出现在这里。';
    }else if(quick){
      hint='选择其他分类，或搜索整个技能库。';
    }
    return `<div class="empty-view">${icon(symbol)}${empty(text,hint)}${button}
      ${checked.size?'<p class="outside-note">已选技能都在筛选范围外，可在下方核对或调整。</p>':''}</div>`;
  };
  const tabs=quick?`<nav class="quick-tabs" aria-label="快捷筛选">
    ${[['home','常用'],['favorites','收藏'],['recent','最近使用'],['all','浏览全部']].map(([id,label])=>{
      const active=(searching?searchIn:quickHome?'home':category)===id;
      const action=id==='home'?'data-do="quick-home"':id==='all'?'data-do="browse-all"':`data-menu-filter="${id}"`;
      return `<button ${action} class="${active?'active':''}" aria-current="${active}">${label}</button>`;
    }).join('')}
    ${searching||custom||category==='none'?`<span class="quick-scope" role="status" title="${esc(subtitle||categoryTitle())}">${esc(subtitle||categoryTitle())} · ${list.length} 项</span>`:''}
    ${currentLibrary().items.length?`<button data-do="choose-copy" aria-haspopup="dialog" title="搜索并组合多个技能的调用指令">${icon('copy')}多选复制</button>`:''}
  </nav>`:'';
  const header=quick?tabs+`<h1 class="sr-only">${esc(heading)} · ${list.length} 项</h1>`:`
    <div class="page-title">
      ${choices.length?`<label class="select-all" title="全选当前结果中可管理的 ${choices.length} 个技能"><input type="checkbox" id="select-all" ${choices.every(s=>checked.has(s.id))?'checked':''} aria-label="全选当前可管理的技能"></label>`:''}
      <div class="heading"><h1 title="${esc(heading)}">${esc(heading)}</h1>
        <p class="muted" role="status">${list.length} 项${subtitle?`<span title="${esc(subtitle)}"> · ${esc(subtitle)}</span>`:''}</p>
      </div>
      ${canSort()?`<div class="order-tools">${libraryEmpty?'':orderControl()}
        ${!personalTab()&&!query.trim()&&repoId!=='unified'?`<button data-do="new-category" data-parent-id="${custom?esc(category):''}" aria-haspopup="dialog" title="新建分类" aria-label="新建分类">${icon('plus')}<span>新建分类</span></button>`:''}
      </div>`:''}
    </div>`;
  return `${header}
    ${!quick&&repoId==='unified'&&regular?`<div class="unified-scope"><span>${icon('repo')}${esc(state.repos.filter(r=>state.unifiedRepoIds.includes(r.id)).map(r=>r.name).join('、'))}</span>
      <button class="subtle" data-do="unify">调整范围</button></div>`:''}
    ${branch?.scanError?`<p class="notice">${esc(branch.scanError)}</p>`:''}
    ${inactive?'<p class="muted inactive-hint">这里保留已停用或本次未被 Codex 识别的技能记录。扫描不会删除原文件。</p>':''}
    ${trash&&list.length?'<p class="muted inactive-hint">回收站中的技能已停用。移到 macOS 废纸篓后，无法再从这里恢复。</p>':''}
    <div class="list${searching?' with-query':''}" role="region" aria-label="${esc(heading)}">${resultRows(list)||emptyView()}</div>
    ${moreResults(list.length)}`;
}
function sharedHint(s){
  const group=state.unifiedRepoIds||[];
  if(!group.includes(s.repoId))return '';
  const agents=state.agents.filter(a=>group.includes(a.repoId)&&state.refs.some(r=>r.skillId===s.id&&a.sourceDirs.some(d=>r.path.startsWith(d+'/')))).map(a=>a.name);
  return `<p class="share-hint">所属仓库 · ${esc(state.repos.find(r=>r.id===s.repoId)?.name)}${agents.length?'<br>修改对 '+esc(agents.join('、'))+' 生效':''}</p>`;
}
function suiteLink(s){
  const suite=currentLibrary().suiteBySkill.get(s.id);
  if(!suite)return '';
  return `<button class="detail-link suite-link" data-menu-filter="${esc(suite.key)}" title="查看全部套件成员">${icon('repo')}套件 · ${esc(s.suite)}（${suite.items.length}）</button>`;
}
function details(){
 const s=skillById(selected);
 if(!s||quick||(page!=='skills'&&!inTrash()))return '';
 if(currentLibrary().isTrashed(s)){
   return `<aside class="detail" aria-label="回收站技能详情">
    <div class="detail-top"><span>回收站</span><button class="subtle" data-do="close-detail" aria-label="关闭详情">${icon('close')}</button></div>
    <div class="detail-body">
      <h2>${esc(title(s))}</h2>
      <section><h3>删除时间</h3><p>${new Date(s.deletedAt).toLocaleString('zh-CN')}</p></section>
      <section><h3>原位置</h3><p class="mono">${esc(s.originalPath)}</p></section>
      ${s.note?`<section><h3>备注</h3><p class="detail-text">${esc(s.note)}</p></section>`:''}
      <section><h3>用途说明</h3><p class="detail-text">${esc(s.description||'暂无说明')}</p></section>
    </div>
    <div class="detail-footer">${binButtons(true,s)}</div>
   </aside>`;
 }
 if(!currentLibrary().canManage(s)){
   const inactive=currentLibrary().isInactive(s);
   return `<aside class="detail" aria-label="技能详情">
    <div class="detail-top"><span>技能详情</span><button class="subtle" data-do="close-detail" aria-label="关闭详情" title="关闭详情">${icon('close')}</button></div>
    <div class="detail-body">
      <h2>${esc(title(s))}</h2>
      ${suiteLink(s)}
      <section><h3>${inactive?inactiveLabel(s):esc(sourceLabel(s))}</h3>
       <p>${inactive?`用途分类 · ${esc(categoryName(s.categoryId))}`:'由 Codex 载入，文件仅供查看。'}</p>
       ${inactive&&s.codexStatus==='missing'?'<p class="muted">本次清单中没有此技能。请检查仓库文件的格式和接入路径，修正后重新扫描。</p>':''}
      </section>
      <section><h3>用途说明</h3><p class="detail-text">${esc(s.description||'暂无说明')}</p></section>
      <section><h3>${s.readOnly?'文件位置':'仓库文件'}</h3><p class="mono">${esc(s.path)}/SKILL.md</p>
       ${s.readOnly?`<button data-copy-path="${esc(s.path)}/SKILL.md">复制文件路径</button>`:''}</section>
      ${stateNotice(s)}
      ${!s.readOnly?'<button class="detail-link" data-do="history">版本历史</button>':''}
      ${inactive&&!s.readOnly?`<button data-do="classify">更改分类</button> ${activeSuite()?'':binButtons(false,s)}`:''}
    </div>
    <div class="detail-footer">${inactive?
      `${!s.readOnly&&s.codexStatus==='missing'?'<button data-do="edit">编辑正文</button>':''}${s.readOnly?'':'<button data-do="reveal">在访达中显示 ↗</button>'}`:
      `<button class="primary" ${pending(s)||s.scanError?'disabled':''} data-do="copy" >${icon('copy')}复制调用</button>`}
    </div>
   </aside>`;
 }
 return `<aside class="detail" aria-label="技能详情">
  <div class="detail-top"><span>技能详情</span><button class="subtle" data-do="close-detail" aria-label="关闭详情" title="关闭详情">${icon('close')}</button></div>
  <div class="detail-body">
   <div class="detail-title">${skillGlyph(s)}<h2>${esc(title(s))}</h2><button class="icon-button subtle" data-rename="${s.id}" aria-label="重命名 ${esc(title(s))}" title="重命名">${icon('edit')}</button></div>
   ${s.displayName?`<p class="original-name">原名 ${esc(s.name)}</p>`:''}
   ${suiteLink(s)}${sharedHint(s)}${stateNotice(s)}
   <section><div class="detail-row"><h3>用途说明</h3><button class="detail-link" data-do="edit">编辑正文</button></div>
    <p class="detail-text">${esc(s.description||'暂无说明')}</p></section>
   <section class="detail-category">
    <div class="detail-row"><h3>分类</h3>${s.manual?'<button class="detail-link" data-do="unlock">恢复自动分类</button>':''}</div>
    <p>${icon('folder')}<span>${esc(categoryName(s.categoryId))}</span><span class="chip${s.manual?' manual':''}">${s.manual?'已固定':'自动管理'}</span></p>
   </section>
   <section><div class="detail-row"><h3>备注</h3><button class="detail-link" data-note="${s.id}">${s.note?'编辑备注':'添加备注'}</button></div>
    ${s.note?`<p class="detail-text">${esc(s.note)}</p>`:''}</section>
   <details class="file-info"${activeSuite()?' open':''}><summary>文件与来源</summary>
    <label>原名称</label><p>${esc(s.name)}</p><label>文件位置</label><p class="mono">${esc(s.path)}</p><label>已管理引用</label>
    ${state.refs.filter(r=>r.skillId===s.id).map(r=>`<p class="mono">${esc(r.path)}</p>`).join('')||'<p>仓库内技能</p>'}
    ${s.metadataNotice?`<p class="notice">${esc(s.metadataNotice)}</p>`:''}<button data-do="reveal">在访达中显示 ↗</button></details>
   <button class="detail-link" data-do="history" aria-haspopup="dialog">${icon('recent')}版本历史</button>
  </div>
  <div class="detail-footer managed-footer"><button class="primary" ${pending(s)||s.scanError?'disabled':''} data-do="copy"  title="复制后粘贴到 Agent 输入框">${icon('copy')}复制调用</button><button data-do="move">${icon('folder')}移动到…</button>${binButtons(false,s,true)}</div>
 </aside>`;
}

function referenceGroups(){
  const groups=new Map();
  if(!state.referenceIssues?.length)return groups;
  const owner=new Map(state.skills.map(s=>[s.id,s.repoId]));
  const paths=new Map(state.refs.map(r=>[r.path,owner.get(r.skillId)]));
  for(const issue of state.referenceIssues){
    const id=paths.get(issue.path);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id).push(issue);
  }
  return groups;
}
function inTrash(){return page==='settings'&&settingsTab==='trash'}
function trashContent(){
  return `<div class="workspace-body settings-trash">
    ${skillList(`
      <label class="search-wrap">${icon('search')}
        <input id="search" class="search" placeholder="搜索回收站" aria-label="搜索回收站" autocomplete="off" value="${esc(query)}">
        <button type="button" class="subtle" data-do="clear-search" aria-label="清空搜索" ${query?'':'hidden'}>${icon('close')}</button>
      </label>`)}${details()}</div>`;
}
function settingsView(){
  return createSettings({state,repoId,trashContent,settingsTab,settingsOwner,returnPage:returnPath.at(-1)?.page,icon,title,esc,empty,changeBanner,classificationStatus,
    backgroundAgent,scanButton,referenceGroups});
}
function toggleBranch(key){
  if(expanded.has(key))expanded.delete(key);
  else expanded.add(key);
}
function selectMenu(filter,id=null,kind=null){
  if(filter==='trash'&&!quick){showSettingsTab('trash');selected=id;if(id)render();return}
  if(quick)copyRequest=null;
  searchOrigin=null;returnPath.length=0;
  page='skills';query='';quickHome=filter==='home';category=quickHome?'all':filter;
  if(quick)searchScope=category==='all'?'library':'category';
  selected=kind==='skill'?id:null;
  if(activeSuite())expanded.add('suites');
  checked.switchTo(category);selectionAnchor=null;
  render();
  if(selected&&!quick)revealRow(skillControl(selected));
  if(quick)$('#search')?.focus();
}
let localScanPending=false,scanSummaries=null;
function currentReport(){
  return scanReport(scanSummaries,repoId==='unified'&&page!=='settings'?state.unifiedRepoIds:[settingsOwner()]);
}
function changeBanner(){
  if(quick||!scanSummaries)return '';
  const report=currentReport();
  return report.rows.length?`<div class="scan-summary" role="status"><span>${esc(report.text)}</span>
    <button data-do="view-changes">查看变化</button><button class="subtle" aria-label="关闭扫描提示" data-do="hide-changes">${icon('close')}</button></div>`:'';
}
function scanDetail(id){
  const view=currentLibrary(),s=skillById(id);
  if(!s)throw Error('技能已不在当前仓库。');
  closeDialog();
  selectMenu(view.isTrashed(s)?'trash':view.isInactive(s)?'inactive':'all',id,'skill');
  const index=skills().findIndex(item=>item.id===id);
  if(index>=resultLimit){resultLimit=index+1;render()}
  $(`[data-skill="${CSS.escape(id)}"]`)?.scrollIntoView({block:'nearest'});
}
function scanButton(label, toolbar = false) {
  const running = localScanPending || state.scanRunning;
  const text = running ? '正在扫描…' : label;
  const content = toolbar ? icon('refresh') + text : text;
  const style = toolbar ? ' class="subtle scan-button"' : '';
  return `<button data-do="scan"${style} aria-label="${text}" title="${text}" ${running ? 'disabled' : ''}>${content}</button>`;
}
async function scanLibrary() {
  if (localScanPending || state.scanRunning) return;
  localScanPending = true;
  render({patch:true});
  try {
    let result;
    try {
      result=await action('scan');
    } catch (error) {
      try { await refresh(); } catch { /* Keep the original scan error visible. */ }
      throw error;
    }
    await refresh();
    scanSummaries=result?.summaryByRepo||null;
    if(scanSummaries){
      const report=currentReport();
      if(!report.rows.length||page==='settings'||quick)toast(report.text);
    }
  } finally {
    localScanPending = false;
    render({patch:true});
  }
}
function issueBanner(){
 const owners=repoId==='unified'?state.unifiedRepoIds:[repoId];
 const groups=referenceGroups(),imports=(state.importIssues||[]).filter(i=>!i.repoId||owners.includes(i.repoId));
 const affected=owners.filter(id=>groups.has(id));
 if(affected.length){
   const count=affected.reduce((n,id)=>n+groups.get(id).length,0);
   const button=quick?'<button data-do="manage">打开管理窗口</button>':affected.length>1?
     '<button data-settings="history">按仓库查看</button>':`<button data-do="repair-preview" data-owner="${affected[0]}">查看并修复</button>`;
   return `<div class="issue-banner"><div><strong>${count} 处技能共享位置发生变化</strong><p>库内内容和分类仍保留，查看差异后可恢复共享。</p></div>${button}</div>`;
 }
  const warning=owners.includes(state.catalog?.repoId)?state.catalog?.warning:'';
 if(state.scanError||imports.length||warning)return `<div class="issue-banner"><div><strong>扫描有项目需要处理</strong><details><summary>查看原因</summary><p class="mono">${esc([state.scanError,warning,imports[0]?.error].filter(Boolean).join(' · '))}</p></details></div>${scanButton('重新扫描')}</div>`;
 return '';
}
// Refresh the existing result rows in place. The search field and the active
// editor are outside this region and keep their own selection and composition.
function reconcileChildren(previous,next){
  const key=node=>node.matches('.skill-row')?node.querySelector('[data-skill]').dataset.skill:
    node.matches('.quick-section')?node.textContent:node.id||node.classList[0];
  const byId=new Map([...previous.children].map(child=>[key(child),child]));
  let cursor=previous.firstElementChild;
  for(const candidate of [...next.children]){
    const row=byId.get(key(candidate))||candidate;
    if(row!==candidate){
      const wasCursor=cursor===row;
      patchRegion(row,candidate);
      if(wasCursor&&!row.isConnected)cursor=candidate;
    }
    const item=row.isConnected?row:candidate;
    if(cursor!==item)previous.insertBefore(item,cursor);
    cursor=item.nextElementSibling;
  }
  while(cursor){const old=cursor;cursor=cursor.nextElementSibling;old.remove()}
}
function patchRegion(previous,next){
  if(previous.isEqualNode(next))return;
  if(previous.matches('.workspace,.workspace-body,.workspace-body > main,#skill-results,.list')){
    if(previous.matches('.list')){
      previous.className=next.className;
      previous.setAttribute('aria-label',next.getAttribute('aria-label'));
    }
    reconcileChildren(previous,next);return;
  }
  const compatible=previous.childNodes.length===next.childNodes.length&&
    [...previous.childNodes].every((node,i)=>node.nodeName===next.childNodes[i].nodeName);
  if(!compatible){previous.replaceWith(next);return}
  if(previous.matches('details')&&previous.open)next.open=true;
  for(const attr of [...previous.attributes])if(!next.hasAttribute(attr.name))previous.removeAttribute(attr.name);
  for(const attr of next.attributes)if(previous.getAttribute(attr.name)!==attr.value)previous.setAttribute(attr.name,attr.value);
  if(previous.matches('input[type=checkbox]'))previous.checked=next.checked;
  const children=[...next.childNodes];
  children.forEach((child,i)=>{
    const old=previous.childNodes[i];
    if(child.nodeType===1)patchRegion(old,child);
    else if(old.nodeValue!==child.nodeValue)old.nodeValue=child.nodeValue;
  });
}
function updateApp(markup,patch){
  const app=$('#app');
  if(!patch||!app.firstElementChild){app.innerHTML=markup;return}
  const template=document.createElement('template');
  template.innerHTML=markup;
  patchRegion(app.firstElementChild,template.content.firstElementChild);
}
function rowFocus(){
  const active=document.activeElement,row=active.closest('.skill-row');
  if(!row)return;
  const controls=['check','favorite','skill','copy-skill','skill-menu','bin'];
  const key=controls.find(attr=>active.hasAttribute('data-'+attr));
  const id=row.querySelector('[data-skill]').dataset.skill;
  return ()=>{
    const target=skillControl(id)?.closest('.skill-row');
    const control=target?.querySelector('[data-'+key+']:enabled')||target?.querySelector('[data-skill]');
    (control||$('#search'))?.focus({preventScroll:true});
    if(control)revealRow(control);
  };
}
let workflowPage=null,workflowSeed=null;
function viewTabs(){
  if(quick)return '';
  const active=['workflows','review'].includes(page)?page:personalTab()?category:'library';
  return `<nav class="view-tabs" aria-label="主视图">
    ${[['library','grid','技能库'],['favorites','star','收藏'],['recent','recent','最近使用'],['workflows','workflow','工作流'],['review','review','技能审查']].map(([id,glyph,name])=>
      `<button type="button" ${id==='review'?'data-do="review"':id==='workflows'?'data-do="workflows"':id==='library'?'data-do="library"':'data-menu-filter="'+id+'"'} aria-current="${id===active}">${icon(glyph)}${name}</button>`).join('')}
  </nav>`;
}
function activePage(){
  return page==='workflows'?workflowPage:page==='review'?reviewPage:null;
}
function confirmPageClose(){
  const current=activePage();
  if(!current)return true;
  const overlay=$('dialog[open]:not(.health-check)');
  if(overlay){
    if(overlay.id==='dialog'&&!busy)showFormError(Error('请先完成或取消当前操作，再关闭窗口。'));
    return false;
  }
  $('.health-check[open]')?.close();
  return new Promise(resolve=>current.navigate(()=>resolve(true),()=>resolve(false),()=>{
    returnToPrevious(true);
    resolve(true);
  }));
}
function showWorkflowPage(seed=null){
  if(seed?.length>50)throw Error('每个工作流最多包含 50 步，请减少勾选的技能。');
  enterPage('workflows');
  selected=null;workflowSeed=seed;workflowPage=null;
  render();
}
function updateSidebar(){
  const template=document.createElement('template');
  template.innerHTML=sidebar();
  patchRegion($('.sidebar'),template.content.firstElementChild);
}
function drawWorkflows(saved){
  const side=saved?.sideScroll??$('.library-menus')?.scrollTop??0;
  if(workflowPage?.repoId===repoId&&$('.workflow-page')){
    updateSidebar();
    workflowPage.update();
  }else{
    workflowPage=null;
    updateApp(`<div class="shell">${sidebar()}<div class="workspace">${viewTabs()}<main class="workflow-page"></main></div></div>`,false);
    const host=$('.workflow-page');
    if(repoId==='unified'){
      host.innerHTML=`<section class="flow-choose"><h2>选择工作流所属仓库</h2><p>工作流中的技能须来自同一个仓库。</p>
        ${state.repos.filter(r=>state.unifiedRepoIds.includes(r.id)).map(r=>`<button data-workflow-repo="${esc(r.id)}">${icon('repo')}${esc(r.name)}</button>`).join('')}</section>`;
    }else{
      mountPage(host,'workflows','工作流',({openWorkflows})=>{
        workflowPage=openWorkflows({host,repoId,seed:workflowSeed,position:saved?.workflow,view:currentLibrary,action,refresh,copy,reveal,native:hasNative(),esc,icon,
          onExit:returnToPrevious});
        window.requestEditorClose=confirmPageClose;
        workflowSeed=null;
      });
    }
  }
  $('.library-menus').scrollTop=side;
}
function render({searchOnly=false,append=false,returnPosition=null,patch=false}={}){
 const deferred=renderPending;
 if(searchComposing||sidebarActions?.active||document.body.classList.contains('menu-dragging')||document.body.classList.contains('menu-saving')){renderPending=true;return}renderPending=false;
 const contextChanged=updateListContext();
 if(returnPosition){
   resultLimit=returnPosition.resultLimit;
   highlighted=returnPosition.highlighted;
 }
 if(append&&!deferred&&!contextChanged){
   const list=skills();
   $('#skill-results .list').insertAdjacentHTML('beforeend',resultRows(list,resultLimit-pageSize));
   $('#skill-results .more-results').outerHTML=moreResults(list.length);
   return;
 }
 const showEnterHint=!quick&&page==='skills'&&!!query.trim()&&skills().length>0;
 if (searchOnly && !deferred && $('#skill-results')) {
   const results=$('#skill-results'),next=results.cloneNode(false);
   next.innerHTML=skillResults();
   patchRegion(results,next);
   if(!quick)$('.batch-tools').innerHTML=selectionTools();
   if(quick)updateTarget();
   else if(!inTrash())$('.enter-hint').hidden=!showEnterHint;
   syncChecks();
   $('.content').scrollTop=0;
   $('.search-wrap [data-do="clear-search"]').hidden=!query;
   return;
 }
 if((page==='skills'||inTrash())&&(highlighted||selected)){
   const list=skills();
   for(const id of new Set([selected,highlighted])){
     if(!id)continue;
     const index=list.findIndex(s=>s.id===id);
     if(index>=resultLimit)resultLimit=(Math.floor(index/pageSize)+1)*pageSize;
   }
 }
 const contentScroll=returnPosition?.scroll??(contextChanged?0:$('.content')?.scrollTop||0);
 document.body.dataset.theme=state.preferences?.theme||'system';document.body.dataset.textSize=state.preferences?.textSize||'default';document.body.dataset.density=state.preferences?.density||'compact';
 if(page!=='review'&&reviewPage){reviewPage.dispose();reviewPage=null}
 if(page!=='workflows'){workflowPage=null;workflowSeed=null}
 if(!activePage()&&window.requestEditorClose===confirmPageClose)delete window.requestEditorClose;
 if(page==='workflows'){drawWorkflows(returnPosition);return}
 if(page==='review'){drawReview(returnPosition);return}
 if(page==='settings'){
   const focus=document.activeElement;
   const searchPosition=focus?.id==='search'?[focus.selectionStart,focus.selectionEnd]:null;
   updateApp(settingsView().settings(),patch&&!contextChanged);
   $('.settings-content').scrollTop=contentScroll;
   if(inTrash())syncChecks();
   if(inTrash()&&searchPosition){$('#search').focus({preventScroll:true});$('#search').setSelectionRange(...searchPosition)}
   else if(contextChanged||focus?.closest('.settings-tabs'))$('.settings-tabs [aria-current=true]').focus({preventScroll:true});
   else if(focus?.dataset.pref)$(`[data-pref="${focus.dataset.pref}"]`)?.focus({preventScroll:true});
   else if(focus?.id==='settings-owner')$('#settings-owner')?.focus({preventScroll:true});
   return;
 }
 const sideScroll=returnPosition?.sideScroll??$('.library-menus')?.scrollTop??0;
 const focusSearch=document.activeElement?.id==='search',cursor=$('#search')?.selectionStart,end=$('#search')?.selectionEnd;
 const restoreFocus=!contextChanged&&rowFocus();
 const status=quick?null:classificationStatus(),scoped=!personalTab()&&!activeSuite()&&!['all','inactive','trash'].includes(category);
 const owners=repoId==='unified'?state.unifiedRepoIds:[repoId],groups=referenceGroups();
 const issues=(state.importIssues||[]).filter(i=>!i.repoId||owners.includes(i.repoId)).length+
   owners.reduce((count,id)=>count+(groups.get(id)?.length||0),0);
 updateApp(`<div class="shell">
   ${sidebar()}
   <div class="workspace">
    ${viewTabs()}
    <header class="toolbar">
      ${quick?`<button class="subtle" data-do="toggle-categories" aria-expanded="${showCategories}">${icon('folder')}分类</button>`:''}
      <div class="search-wrap">
        ${icon('search')}
        <input id="search" class="search" placeholder="${personalTab()?'搜索'+categoryTitle():activeSuite()?'搜索当前套件':category==='trash'?'搜索回收站':category==='inactive'?'搜索未启用的技能':'搜索技能名称、用途或简称'}"  aria-label="搜索技能" aria-keyshortcuts="Meta+f Control+f" autocomplete="off" spellcheck="false" value="${esc(query)}">
        ${!quick?`<kbd aria-hidden="true">⌘ F</kbd><span class="enter-hint" ${showEnterHint?'':'hidden'}><kbd>↵</kbd> 详情</span>`:''}
        <button class="subtle" data-do="clear-search" aria-label="清空搜索" ${query?'':'hidden'}>${icon('close')}</button>
        ${scoped?`<select id="search-scope" aria-label="搜索范围">
          <option value="library" ${searchScope==='library'?'selected':''}>整个技能库</option>
          <option value="category" ${searchScope==='category'?'selected':''}>当前分类</option>
        </select>`:''}
      </div>
      ${quick?`<label class="agent-control">Agent <select id="agent" aria-label="当前 Agent"><option value="">未指定</option>${state.agents.map(a=>`<option value="${a.id}" ${a.id===agentId?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label>`:
        `<div class="library-tools" role="group" aria-label="技能库工具">
          <button class="subtle" data-do="skill-index" aria-haspopup="dialog" title="根据任务选择领域和技能，复制索引调用指令">${icon('book')}技能索引</button>
          ${scanButton('扫描',true)}
        </div>`}
    </header>
    <div class="workspace-body">
      ${skillList(`
        ${changeBanner()}${issueBanner()}
        ${!quick&&status.count?`<div class="classification-strip"><span>${esc(status.text)}</span><button class="subtle" data-settings="jobs">查看任务 →</button></div>`:''}
      `)}
      ${details()}
    </div>
    ${quick?`<footer class="statusbar">
      <span class="shortcuts"><kbd>↑</kbd><kbd>↓</kbd>选择技能<kbd>↵</kbd><span class="copy-key">复制调用</span><output id="copy-target"></output></span>
      <span class="quick-owner">${icon('repo')}<span>${currentLibrary().combined?'统一管理':esc(state.repos.find(r=>r.id===repoId)?.name)}</span></span>
      <button class="subtle" data-do="manage">管理仓库 ${icon('external')}</button>
    </footer>`:issues?`<footer class="statusbar">
      <button class="notice subtle" data-settings="history">${issues} 项需要处理 ${icon('external')}</button>
    </footer>`:''}
   </div>
 </div>`,patch&&!contextChanged);
 syncChecks();
 if(quick)updateTarget();
 if($('.library-menus'))$('.library-menus').scrollTop=sideScroll;if($('.content'))$('.content').scrollTop=contentScroll;
 if(focusSearch){$('#search').focus({preventScroll:true});$('#search').setSelectionRange(cursor,end)}
 if(restoreFocus)restoreFocus();
}

function updateTarget(){
  const target=selected&&skillById(selected);
  const output=$('#copy-target');
  output.value=target?(target.displayName&&target.name!==title(target)?target.name+' · '+title(target):title(target)):'';
  output.title=output.value;
}
function pointToQuickSkill(id){
  if(id!==selected)copyRequest=null;
  const control=skillControl(id);
  selected=control?id:null;
  $('.skill-row.selected')?.classList.remove('selected');
  control?.closest('.skill-row').classList.add('selected');
  updateTarget();
  revealRow(control);
}

async function syncNativePreferences(){if(!hasNative())return;const next=JSON.stringify({shortcut:state.preferences.shortcut,menuBar:state.preferences.menuBar});if(next!==nativePrefs){nativePrefs=next;try{await native('preferences',next)}catch(e){toast('快捷操作设置未生效：'+e.message)}}}
let stateTag='',refreshing,refreshAgain=false;
function visibleGroup(){
  const ids=state?.unifiedRepoIds||[];
  return repoId==='unified'||agentId&&ids.includes(repoId)?ids:[];
}
const sameGroup=(left,right)=>left.length===right.length&&left.every(id=>right.includes(id));
function refresh(){
  if(refreshing){
    refreshAgain=true;
    return refreshing;
  }
  refreshing=refreshLibrary();
  return refreshing;
}
async function refreshLibrary(){
  try{
    do{
      refreshAgain=false;
      try{await readLibrary()}
      catch(error){if(!refreshAgain)throw error}
    }while(refreshAgain);
    $('#connection-status').hidden=true;
  }finally{refreshing=null}
}
async function readLibrary() {
  const headers = {'x-skillmanager-token':token};
  if (stateTag) headers['If-None-Match'] = stateTag;
  const response = await fetch(quick?'/api/state?view=quick':'/api/state?view=library',{headers,signal:AbortSignal.timeout(15000)});
  if (response.status === 304 || refreshAgain) return;
  if (response.status === 403) throw Error('连接已失效，请从 App 或 CLI 的 url 命令重新打开技能库。');
  const next = await response.json();
  if (!response.ok) throw Error(next.error);
  if (refreshAgain) return;
  const firstLoad = !state;
  const oldRepo=repoId,oldAgent=agentId,oldGroup=visibleGroup();
  state = next;
  if (quick && firstLoad) resetQuickView(launchBundle);
  if(!quick&&firstLoad&&state.unifiedRepoIds?.length)repoId='unified';
  if (!(repoId==='unified'&&state.unifiedRepoIds?.length)&&!state.repos.some(r=>r.id===repoId)) repoId=state.repos[0].id;
  if (quick && agentId) {
    const bound=state.agents.find(a=>a.id===agentId);
    if (!bound || bound.repoId!==repoId) {
      agentId=bound?.id||'';
      repoId=bound?.repoId||state.repos[0].id;
      query='';category='all';quickHome=true;selected=null;
    }
  }
  const changedGroup=!firstLoad&&!sameGroup(oldGroup,visibleGroup());
  if(oldRepo!==repoId||oldAgent!==agentId||changedGroup){
    if(changedGroup&&(checked.size||selected||copyRequest))toast('统一管理范围已变化，请重新选择技能。');
    copyRequest=null;searchOrigin=null;resetSelection();returnPath.length=0;
    selected=highlighted=null;
    category=inTrash()?'trash':'all';query='';searchScope='library';listOrder='default';
  }
  validatePosition();
  render({patch:true});
  stateTag = response.headers.get('ETag') || '';
  await syncNativePreferences();
}
const dialogParents=[];
let afterDialogSave;
function closeDialog(){
  dialogParents.length=0;
  dialogAction=afterDialogSave=null;
  $('#dialog').close();
}
function backDialog(){
  const parent=dialogParents.pop();
  if(!parent){closeDialog();return}
  if(parent.picker){
    closeDialog();
    togglePicker(true);
    (parent.focus.isConnected?parent.focus:$('.repo-switch')).focus();
    return;
  }
  const dialog=$('#dialog');
  dialogAction=parent.action;
  afterDialogSave=parent.afterSave;
  dialog.replaceChildren(parent.form);
  dialog.scrollTop=parent.scroll;
  parent.focus.focus({preventScroll:true});
}
function showFormError(error){
  const message=$('#form-error');
  message.textContent=error.message;
  message.hidden=false;
  message.scrollIntoView({block:'nearest'});
}
async function submitDialog(){
  const submit=$('#submit');
  if(busy||!submit||submit.disabled||submit.hidden)return;
  try{
    await saveDialogAction(()=>dialogAction(values()),afterDialogSave);
  }catch(err){
    if(!$('#dialog').open){toast(err.message);return}
    showFormError(err);
  }
}
async function saveDialogAction(save,afterSave){
  const form=$('#dialog form');
  const launch=panelSession;
  const focus=document.activeElement;
  busy=true;
  form.inert=true;
  form.setAttribute('aria-busy','true');
  try{
    await save();
    if(!form.isConnected||!$('#dialog').open)return;
    closeDialog();
    try{await refresh()}
    catch(error){
      if(launch===panelSession)toast('操作已完成，技能库更新失败。'+error.message);
      return;
    }
    if(launch===panelSession)await afterSave?.();
  }finally{
    busy=false;
    form.inert=false;
    form.removeAttribute('aria-busy');
    if($('#dialog').open&&form.isConnected)focus?.focus({preventScroll:true});
  }
}
function modal(title,body,handler,submit='保存',afterSave=null){
  const dialog=$('#dialog');
  if(dialog.open){
    dialogParents.push({form:dialog.firstElementChild,action:dialogAction,afterSave:afterDialogSave,
      focus:document.activeElement,scroll:dialog.scrollTop});
  }else if($('#repo-list:not([hidden])')){
    dialogParents.push({picker:true,focus:document.activeElement});
    togglePicker(false);
    $('.repo-switch').focus();
  }
  dialogAction=handler;
  afterDialogSave=afterSave;
  dialog.classList.remove('wide-dialog');
  dialog.setAttribute('aria-labelledby','dialog-title');
  dialog.innerHTML=`<form method="dialog"><h2 id="dialog-title">${esc(title)}</h2>${body}
    <p class="error" id="form-error" role="alert" hidden></p>
    <footer>
      ${dialogParents.length?`<button type="button" class="subtle" data-do="back-modal">${icon('back')}返回</button>`:''}
      ${handler?`<button type="button" data-do="cancel-modal">取消</button><button type="button" id="submit">${esc(submit)}</button>`:
        '<button type="button" class="primary" data-do="cancel-modal">关闭</button>'}
    </footer></form>`;
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
  dialog.querySelector('input:not([disabled],[type=radio]), input[type=radio]:checked, textarea, select, #submit, button.primary')?.focus();
}

const input=(label,name,value='',type='input')=>`<label for="f-${name}">${label}</label>${type==='input'?`<input id="f-${name}" name="${name}" value="${esc(value)}">`:`<textarea id="f-${name}" name="${name}">${esc(value)}</textarea>`}`;
function values(){return Object.fromEntries(new FormData($('#dialog form')))}
async function copy(text){if(hasNative())await native('copy',text);else await navigator.clipboard.writeText(text)}
let copyRequest=null,panelSession=0;
async function copyInvocations(items){
  const key=JSON.stringify(items.map(item=>item?.id));
  if(copyRequest?.key===key)return null;
  const request={key,state};
  copyRequest=request;
  const isCurrent=resolved=>{
    if(copyRequest!==request)return false;
    if(resolved&&request.state!==state){
      const view=currentLibrary();
      for(const item of resolved){
        const latest=view.byId.get(item.id);
        if(!latest||latest.path!==item.path||latest.repoId!==item.repoId||latest.name!==item.name||
           selectionProblem(latest,view,'all','copy')||state.repos.find(r=>r.id===item.repoId)?.scanError)
          throw Error('未复制。技能位置或可用状态已变化，请重新选择。');
      }
    }
    return true;
  };
  try{
    const message=await copySkills({items,repoId,agentId,state,action,copy,isCurrent});
    return isCurrent()?message:null;
  }catch(error){
    if(isCurrent())throw error;
    return null;
  }finally{
    if(isCurrent())copyRequest=null;
  }
}
function finishCopy(message){
  if(!message)return;
  if(quick&&hasNative())return native('hide');
  toast(message+'，返回 Agent 粘贴即可');
}
async function useSkills(items){
  const message=await copyInvocations(items);
  if(!message)return;
  if(!quick||!hasNative()){
    try{await refresh()}
    catch(error){toast(message+'，技能库更新失败。'+error.message);return}
  }
  await finishCopy(message);
}
function chooseCopy(){
  copyRequest=null;
  const picked=new Set(checked);
  let message;
  modal('多选复制',`<div class="copy-picker">
    <input id="copy-search" type="search" aria-label="搜索可调用的技能" placeholder="搜索整个技能库，可多次搜索并勾选" value="${esc(query)}" autocomplete="off">
    <div id="copy-picked" aria-label="已选技能"></div>
    <div id="copy-results" role="group" aria-label="可调用的技能"></div>
  </div>`,async()=>{message=await copyInvocations(selectedForCopy([...picked]));
    if(!quick){clearSelection();for(const id of picked)checked.add(skillById(id));updateChecks()}},'复制调用',()=>finishCopy(message));
  const search=$('#copy-search'),results=$('#copy-results'),chips=$('#copy-picked'),submit=$('#submit');
  function updatePicked(){
    submit.disabled=!picked.size;
    submit.textContent=picked.size?`复制调用（${picked.size}）`:'复制调用';
    chips.innerHTML=Array.from(picked,id=>{
      const skill=skillById(id)||checked.get(id),name=esc(title(skill));
      return `<button type="button" data-remove="${esc(id)}" title="${esc(skill.path)}" aria-label="移除 ${name}"><span>${name}</span>${icon('close')}</button>`;
    }).join('');
  }
  function updateResults(){
    const list=currentLibrary().results({category:'all',query:search.value,searchScope:'library'}).filter(s=>!pending(s)&&!s.scanError);
    results.innerHTML=list.map(s=>`<label title="${esc(s.path)}">
      <input type="checkbox" value="${esc(s.id)}" ${picked.has(s.id)?'checked':''}>
      <span><strong>${esc(title(s))}</strong><small>${esc(duplicateLabel(s))}</small></span>
    </label>`).join('')||'<p class="group-empty">没有匹配的技能，请换个关键词。</p>';
    results.scrollTop=0;
  }
  search.oninput=updateResults;
  search.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){
      e.preventDefault();
      if(!e.repeat)results.querySelector('input')?.click();
    }
  };
  results.onchange=e=>{
    const box=e.target;
    if(box.checked)picked.add(box.value);else picked.delete(box.value);
    updatePicked();
    if(box.checked)chips.scrollTop=chips.scrollHeight;
  };
  chips.onclick=e=>{
    const button=e.target.closest('button');
    if(!button)return;
    picked.delete(button.dataset.remove);
    updatePicked();
    for(const box of results.querySelectorAll('input:checked'))box.checked=picked.has(box.value);
    search.focus();
  };
  updatePicked();
  updateResults();
  search.select();
}
async function organize(method,args,message='分类位置已保存',expected){
  const result=await action('organize',[{method,args}],expected);
  toast(message,result.undoId);
  return result;
}
function chooseCategory(owner,fieldName,selectedId,exclude=null){
  const host=$('#dialog .category-picker');
  const view=createLibrary(state,owner);
  mountCategoryPicker(host,{
    categories:categoryTargets(state,owner,exclude).filter(c=>!c.scanError),selectedId,fieldName,
    categoryName:view.categoryName,ownerName:state.repos.find(r=>r.id===owner).name,
    rootLabel:fieldName==='parentId'?'一级分类':'未分类'
  });
  host.querySelector('input[type=search]').focus({preventScroll:true});
}
function selectedForCopy(ids){
  const problems=[];
  for(const id of ids){
    const s=skillById(id);
    const reason=selectionProblem(s,currentLibrary(),category,'copy');
    if(reason)problems.push(title(s||checked.get(id)||{name:id})+' · '+reason);
  }
  if(problems.length)throw Error('未复制，请查看已选清单。'+problems.join('，'));
  return ids.map(skillById);
}
function removeProcessed(ids){
  for(const id of ids)checked.delete(id);
  if(!checked.has(selectionAnchor))selectionAnchor=null;
}
function selectionPreview(ids,operation,scope=category){
  const snapshot=state;
  const view=currentLibrary(),{visible,current,outside}=selectionSummary(ids,skills());
  const rows=ids.map(id=>{
    const live=skillById(id),s=live||checked.get(id)||{id,name:id};
    const reason=selectionProblem(live,view,scope,operation);
    const repo=state.repos.find(r=>r.id===s.repoId);
    const agents=affectedAgents(state,s).map(a=>a.name||a.id);
    const location=s.readOnly?sourceLabel(s):view.categoryName(s.categoryId);
    const summary=[repo?.name||s.repoId,location,agents.length?'关联 '+agents.join('、'):'未关联 Agent'].join(' · ');
    return {id,s,reason,html:`<li><div><strong>${esc(title(s))}</strong>
      ${visible.has(id)?'':'<span class="chip">筛选外</span>'}
      <small>${esc(summary)}</small><small>${esc(s.originalPath||s.path)}</small>
      ${reason?`<small class="notice">${esc(reason)}</small>`:''}</div>
      ${operation==='inspect'?`<button type="button" data-uncheck="${esc(id)}">移除</button>`:''}</li>`};
  });
  const toggle=operation!=='inspect'&&outside?`<label class="current-results"><input type="checkbox" name="onlyCurrent">
    仅处理当前结果中的已选项（${current.length} 项）</label>`:'';
  const markup=`<p>已选 ${ids.length} 项 · 筛选外 ${outside} 项</p>${toggle}
    <div class="selection-preview"></div>`;
  let active=rows,problem='',expected;
  function refreshPreview(onlyCurrent,extra){
    active=onlyCurrent?rows.filter(row=>visible.has(row.id)):rows;
    const targets=active.map(row=>row.s);
    const owners=new Set(targets.map(s=>s.repoId));
    const mixed=owners.size>1;
    const validGroup=[...owners].every(id=>snapshot.unifiedRepoIds?.includes(id));
    problem=!active.length?'当前结果没有已选项。':active.some(row=>row.reason)?'部分项目无法处理，请先调整选择。':
      mixed&&(['move','review','unlock','purgeSkills'].includes(operation)||!validGroup)?'请只选择同一仓库的技能。':'';
    expected=expectedScope(snapshot,targets);
    const host=$('#dialog .selection-preview');
    host.innerHTML=`<ul class="bin-list">${active.map(row=>row.html).join('')}</ul>
      ${extra?.(targets,problem)||''}
      ${problem&&operation!=='inspect'?`<p class="notice">${esc(problem)} <button type="button" data-do="adjust-selection">查看并调整</button></p>`:''}`;
    const submit=$('#submit');
    if(submit)submit.disabled=!!problem;
  }
  return {markup,mount(extra){
    const box=$('#dialog [name=onlyCurrent]');
    if(box)box.onchange=()=>refreshPreview(box.checked,extra);
    refreshPreview(false,extra);
  },confirm(){
    if(problem)throw Error(problem);
    return {ids:active.map(row=>row.id),targets:active.map(row=>row.s),expected};
  }};
}
function inspectSelection(){
  const preview=selectionPreview([...checked],'inspect');
  modal('已选技能',preview.markup+`<div class="actions">
    ${selectionScope(category)==='library'?'<button type="button" data-do="choose-copy">继续添加并复制</button>':''}
    <button type="button" data-do="clear-selection">全部取消</button></div>`);
  preview.mount();
}
function unlockForm(ids){
  const preview=selectionPreview(ids,'unlock');
  modal('恢复自动分类',preview.markup+`<p>${state.preferences.autoClassify?'解除手动保护后，符合条件的技能将加入分类队列。':'自动分类已暂停。解除保护后，符合条件的技能将保留为待处理。'}</p>`,
    async()=>{
      const confirmed=preview.confirm();
      const result=await action('unlockSkills',[confirmed.ids],confirmed.expected);
      removeProcessed(confirmed.ids);
      toast(`已解除 ${result.count} 项保护，${result.queued} 项待分类`);
    },'恢复自动分类');
  preview.mount();
}
function moveForm(ids,destination,scope=category){
  const preview=selectionPreview(ids,'move',scope);
  const target=destination?(destination.parentId?categoryName(destination.parentId):'未分类'):'';
  modal('移动技能',preview.markup+
    (destination?`<p>目标分类 · ${esc(target)}</p>`:'<div class="category-picker" role="group" aria-label="目标分类"></div>')+
    '<p class="muted">保存后将固定分类，文件位置和启用状态不变。</p>',
    async v=>{
      const confirmed=preview.confirm();
      await organize('moveSkills',[confirmed.ids,destination||v.categoryId||null],'分类位置已保存',confirmed.expected);
      removeProcessed(confirmed.ids);
      if(destination)expanded.add('skills:'+(destination.parentId||'unclassified'));
    },'移动');
  preview.mount((targets,problem)=>{
    if(destination)return;
    $('#dialog .category-picker').hidden=!!problem;
    if(!problem)chooseCategory(targets[0].repoId,'categoryId',targets[0].categoryId);
  });
}
function setupCategoryLocation(owner,parentId){
  const form=$('#dialog form'),name=form.elements.name;
  const levels=form.querySelector('.category-levels'),picker=form.querySelector('.category-picker');
  const repo=state.repos.find(r=>r.id===owner);
  const view=createLibrary(state,owner);
  const depths=new Map([[null,0]]),parents=[[]];
  for(const item of categoryTargets(state,owner)){
    if(item.scanError||!depths.has(item.parentId))continue;
    const depth=depths.get(item.parentId)+1;
    depths.set(item.id,depth);
    (parents[depth]??=[]).push(item);
  }
  const levelName=n=>(('一二三四五六七八九十'[n-1]||n)+'级');
  levels.innerHTML=parents.map((_,depth)=>`
    <label><input type="radio" name="level" value="${depth+1}" ${depth===depths.get(parentId)?'checked':''}>
      <span>${levelName(depth+1)}</span></label>`).join('');
  levels.querySelector(':checked').scrollIntoView({block:'nearest'});
  function preview(){
    const id=form.elements.parentId.value;
    const missing=!picker.hidden&&!id;
    const location=form.querySelector('.category-location strong');
    location.title=location.textContent=missing
      ?`请选择${levelName(Number(form.elements.level.value)-1)}分类作为上级`
      :[repo.name,id&&view.categoryName(id),name.value.trim()||'新分类'].filter(Boolean).join(' / ');
    location.scrollTop=location.scrollHeight;
    form.querySelector('#submit').disabled=missing||!name.value.trim();
    form.querySelector('#form-error').hidden=true;
  }
  function showParents(selectedId){
    const depth=Number(form.elements.level.value)-1;
    picker.hidden=depth===0;
    mountCategoryPicker(picker,{categories:parents[depth],selectedId,fieldName:'parentId',categoryName:view.categoryName});
    form.elements.parentId.onchange=()=>{preview();name.focus()};
    preview();
  }
  levels.onchange=()=>showParents();
  name.oninput=preview;
  showParents(parentId);
}
function expandCategoryPath(parentId){
  expanded.add('skills');
  for(let at=parentId;at;at=state.categories.find(item=>item.id===at)?.parentId)expanded.add('skills:'+at);
}
function scrollToCategory(id){
  $(`[data-menu-select="${id}"]`)?.scrollIntoView({block:'nearest'});
}
function createCategoryForm(parentId){
  const owner=repoId;
  let created;
  modal('新建分类',
    input('分类名称','name')+
    `<div id="level-label">分类层级</div>
     <div class="category-levels" role="radiogroup" aria-labelledby="level-label"></div>
     <div class="category-picker" role="group" aria-label="上级分类" hidden></div>
     <div class="category-location"><span>创建位置</span><strong aria-live="polite"></strong></div>`,
    async v=>{
      created=await action('createCategory',[{repoId:owner,name:v.name.trim(),parentId:v.parentId||null}]);
      expandCategoryPath(created.parentId);
    },'创建',()=>scrollToCategory(created.id));
  setupCategoryLocation(owner,parentId);
}
function branchMembers(c){
  const view=currentLibrary();
  const entries=state.skills.filter(s=>s.repoId===c.repoId&&view.descendant(s.categoryId,c.id));
  const nested=(state.catalog?.items||[]).filter(item=>entries.some(s=>item.path.startsWith(s.path+'/')));
  return [...entries,...nested];
}
function branchPreview(c,entries,parentId){
  const path=[state.repos.find(r=>r.id===c.repoId)?.name,parentId&&categoryName(parentId),c.name].filter(Boolean).join(' / ');
  return `涉及 ${entries.length} 个技能 · 目标分类 ${path}。文件位置和分类保护状态不变。`;
}
function moveCategoryForm(c){
  const entries=branchMembers(c);
  const expected=expectedScope(state,entries);
  modal('移动「'+c.name+'」','<div class="category-picker" role="group" aria-label="上级分类"></div><p id="branch-target" aria-live="polite"></p>',
    async v=>{
      const parentId=v.parentId||null;
      if(parentId!==c.parentId)await organize('updateCategory',[c.id,{parentId}],'分类位置已保存',expected);
      expandCategoryPath(parentId);
    },'移动',()=>scrollToCategory(c.id));
  chooseCategory(c.repoId,'parentId',c.parentId,c.id);
  const field=$('#dialog [name=parentId]');
  field.onchange=()=>$('#branch-target').textContent=branchPreview(c,entries,field.value);
  field.onchange();
}
async function moveDragged(payload){
  if(payload.kind==='skill'&&checked.has(payload.id)&&checked.size>1){
    moveForm([...checked],{parentId:payload.parentId,beforeKey:payload.beforeKey});
    return false;
  }
  if(payload.kind==='category'){
    const c=state.categories.find(c=>c.id===payload.id);
    if(c.parentId!==payload.parentId){
      const entries=branchMembers(c),expected=expectedScope(state,entries);
      modal('移动分类「'+c.name+'」','<p>'+esc(branchPreview(c,entries,payload.parentId))+'</p>',
        async()=>{
          await organize('moveMenuNode',[payload],'分类位置已保存',expected);
          expandCategoryPath(payload.parentId);
        },'移动',()=>scrollToCategory(c.id));
      return false;
    }
  }
  const result=await organize('moveMenuNode',[payload]);
  if(payload.kind==='skill')removeProcessed([payload.id]);
  return result;
}
async function saveSidebarName({repoId:owner,kind,id,parentId,name}){
  if(owner!==repoId||currentLibrary().combined)throw Error('仓库已切换，请重新选择。');
  if(!id)return (await action('createCategory',[{repoId:owner,parentId,name}])).id;
  if(kind==='category')await organize('updateCategory',[id,{name}],'分类名称已保存');
  else {
    const skill=skillById(id);
    await action('updatePersonal',[id,{displayName:name===skill.name?'':name}]);
    toast('技能显示名称已保存');
  }
  return id;
}
async function sidebarCommand(command,row){
  const {menuKind,menuId:id}=row.dataset;
  if(menuKind==='category'){
    const c=state.categories.find(item=>item.id===id&&item.repoId===repoId);
    if(!c)throw Error('分类已变化，请重新选择。');
    if(command==='move')return moveCategoryForm(c);
    if(command==='delete'){
      modal('删除空分类「'+c.name+'」？','<p>只能删除不含技能或子分类的空分类。磁盘上的文件不受影响。</p>',
        ()=>action('deleteCategory',[id]),'删除');
      $('#submit').classList.add('destructive');
      $('#dialog [data-do=cancel-modal]').focus();
    }
    return;
  }
  const skill=skillById(id);
  if(!currentLibrary().canManage(skill))throw Error('技能已变化，请重新选择。');
  if(command==='copy')return useSkills([skill]);
  if(command==='note')return noteForm(id);
  if(command==='delete')return binForm('trashSkills',[id]);
  if(command==='move')return moveForm(checked.has(id)&&checked.size>1?[...checked]:[id]);
}
function renameForm(id){const s=state.skills.find(x=>x.id===id);modal('重命名技能',input('自定义名称','displayName',title(s))+`<p class="muted">原名：${esc(s.name)}。仅改变管理界面名称，技能正文、分类和调用位置保持不变。</p>${s.displayName?`<button type="button" class="subtle" data-reset-name="${id}">恢复原名称</button>`:''}`,async v=>{const name=v.displayName.trim();if(!name)throw Error('请输入名称，或选择恢复原名称');if(name.length>120)throw Error('名称最多 120 个字符');await action('updatePersonal',[id,{displayName:name}]);toast('名称已保存')});$('#f-displayName').setAttribute('maxlength','120');$('#f-displayName').select()}
function noteForm(id){const s=state.skills.find(x=>x.id===id);modal('编辑用途备注',input('用途备注','note',s.note||'','textarea'),v=>action('updatePersonal',[id,{note:v.note}]))}
function skillMenu(id){
  const s=state.skills.find(x=>x.id===id);
  const batch=checked.has(id)&&checked.size>1&&[...checked].every(key=>skillById(key)?.repoId===s.repoId);
  modal(title(s),`<div class="skill-actions"><button type="button" data-rename="${id}">${icon('edit')} 重命名</button><button type="button" data-note="${id}">编辑备注</button><button type="button" data-copy-skill="${id}">${icon('copy')} 复制调用</button><button type="button" ${batch?'data-do="batch-move"':`data-move-skill="${id}"`}>${batch?`移动所选 ${checked.size} 项…`:'移动到…'}</button>${binButtons(false,s)}</div>`);
}
function binForm(method,ids){
 if(quick||!ids.length)throw Error('请先选择技能。');
 const view=currentLibrary(),deleting=method==='trashSkills',purging=method==='purgeSkills';
 const label=deleting?'移入回收站':purging?'移到废纸篓':'恢复';
 const detail=deleting?'技能文件夹将移入应用回收站，关联的 Agent 将停止使用这些技能。你可以在回收站恢复。':
    purging?'技能文件夹及其中的全部文件将移到 macOS 废纸篓，之后无法再从 Skill Manager 恢复。':
    '技能将回到当前仓库，并重新与关联的 Agent 共享。Codex 仍按自身设置决定是否启用。';
 const preview=selectionPreview(ids,method);
 modal(label+'所选技能？',`<p>${detail}</p>`+preview.markup,async()=>{
    const confirmed=preview.confirm();
    let result;
    try{result=await action(method,[confirmed.ids],confirmed.expected)}
    catch(error){await refresh();throw error}
    removeProcessed(confirmed.ids);
    if(confirmed.ids.includes(selected))selected=null;
    toast(`${result.count} 个技能已${label}`);
  },label);
 preview.mount(targets=>{
   const nested=deleting?[...view.items,...view.inactive].filter(item=>item.readOnly&&targets.some(s=>item.path.startsWith(s.path+'/'))):targets.flatMap(s=>s.nestedEntries||[]);
   return nested.length?`<p class="notice">文件夹内的 ${nested.length} 个嵌套技能也将一同${label}。\n${esc(nested.map(title).join('、'))}</p>`:'';
 });
 if(deleting||purging){
   $('#submit').classList.add('destructive');
   $('#dialog [data-do="cancel-modal"]')?.focus();
 }
}
async function repairPreview(trigger,owner=trigger.dataset.owner){
 const repo=state.repos.find(r=>r.id===owner);
 if(!repo)throw Error('仓库列表已变化，请重新选择。');
 const preview=await action('previewReferenceRepair',[{repoId:owner}]),allowed=preview.items.filter(i=>i.repairable);
 const labels={identical:'内容一致',different:'内容有差异',missing:'入口缺失或失效',blocked:'需要手动检查'},kinds={'external-only':'仅外部存在','library-only':'仅库内存在',changed:'内容或属性不同'};
 if(trigger&&!trigger.isConnected||$('dialog[open]'))return;
 modal('恢复技能共享 · '+repo.name,`<p>库内版本继续生效，现有名称和分类保留。修复前备份原入口，外部不同版本另存完整副本。</p><p class="muted">请关闭其他工具对同一 Agent 的管理，避免再次改写入口。</p><div class="repair-list">${preview.items.map((i,index)=>`<section class="repair-item"><label class="repair-choice"><input type="checkbox" name="repair-${index}" ${i.repairable?'checked':'disabled'}><strong>${esc(i.name)}</strong><span class="chip">${labels[i.status]}</span></label>${i.error?`<p class="error">${esc(i.error)}</p>`:''}<details><summary>位置与差异${i.changedFiles.length?` · ${i.changedFiles.length} 项`:''}</summary><p>Agent 入口</p><p class="mono">${esc(i.path)}</p><p>恢复到库内位置</p><p class="mono">${esc(i.target)}</p>${i.current?`<p>当前目标</p><p class="mono">${esc(i.current)}</p>`:''}${i.changedFiles.length?`<ul>${i.changedFiles.map(f=>`<li><span class="mono">${esc(f.path)}</span> · ${kinds[f.kind]}</li>`).join('')}</ul>`:''}</details></section>`).join('')||'<p>当前技能库的共享位置均正常。</p>'}</div>`,async v=>{const paths=preview.items.filter((item,index)=>item.repairable&&v[`repair-${index}`]).map(i=>i.path);if(!paths.length)throw Error('请至少选择一个可修复的项目');const result=await action('repairReferences',[{previewId:preview.id,paths}]);toast(`已恢复 ${result.count} 个共享位置，原入口和不同版本已备份。${result.scanError?'仍有其他扫描问题，请查看提示。':''}`)},'备份并由本应用管理');$('#dialog').classList.add('wide-dialog');$('#submit').disabled=!allowed.length;
}
function backgroundNotice(id){
 return id==='codex'&&state.preferences.autoClassify?'<p class="notice">已开启自动分类。关联后，Codex 将在后台处理该仓库待分类的技能，使用已登录账号的额度。</p>':'';
}
function togglePicker(show){
  const menu=$('#repo-list');
  if(!menu)return;
  menu.hidden=!show;
  if(show)menu.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
  $('.repo-switch').setAttribute('aria-expanded',String(show));
}
function menuKey(event){
  if(event.defaultPrevented||event.altKey||event.metaKey||event.ctrlKey)return false;
  const repository=event.target?.closest?.('.repository-context');
  const batch=event.target?.closest?.('.batch-more');
  const {key}=event;
  if(key==='Escape'){
    if($('#repo-list:not([hidden])')){togglePicker(false);$('.repo-switch').focus()}
    else if(batch?.open){batch.open=false;batch.querySelector('summary').focus()}
    else return false;
    event.preventDefault();
    return true;
  }
  if(!repository&&!batch||!['ArrowUp','ArrowDown','Home','End'].includes(key))return false;
  const menu=repository?$('#repo-list'):batch;
  const open=repository?!menu.hidden:menu.open;
  if(!open&&!key.startsWith('Arrow'))return false;
  event.preventDefault();
  if(repository)togglePicker(true);
  else batch.open=true;
  const items=[...menu.querySelectorAll('button:enabled')];
  const index=items.indexOf(event.target),last=items.length-1;
  const next=key==='Home'?0:key==='End'?last:key==='ArrowUp'?(index<=0?last:index-1):(index+1)%items.length;
  items[next]?.focus();
  return true;
}
function browse(id){
  if(repoId===id&&page==='skills')return;
  copyRequest=null;searchOrigin=null;returnPath.length=0;listOrder='default';
  repoId=id;agentId='';page='skills';category='all';selected=null;
  resetSelection();query='';searchScope='library';
  if(id==='unified'?state.unifiedRepoIds?.length:state.repos.some(r=>r.id===id))render();
}
function members(){
  return [...document.querySelectorAll('#dialog input[name=member]:checked')].map(box=>box.value);
}
const managementMode=()=>$('#dialog input[name=mode]:checked')?.value;
function updateGroup(){
  const shared=managementMode()==='group',before=state.unifiedRepoIds||[];
  const single=state.repos.length===1;
  const chosen=shared?members():[];
  const changed=chosen.length!==before.length||before.some(id=>!chosen.includes(id));
  const submit=$('#submit'),cancel=$('#dialog [data-do=cancel-modal]');
  const impact=$('#group-impact');
  if(single){
    impact.textContent=shared?'接入新 Agent 时可为它创建第二个仓库并开启共享。也可以先新建仓库，再选择共享范围。':
      '目前只有一个仓库。接入其他 Agent 时，可为它新建专属仓库，也可以共用现有仓库。';
    submit.hidden=true;
    cancel.textContent='关闭';
    return;
  }
  $('#scope-label').textContent=shared?'选择要共享技能的仓库':'各仓库独立使用';
  $('#scope-count').textContent=shared?'已选 '+chosen.length+' / '+state.repos.length:'共 '+state.repos.length+' 个仓库';
  for(const box of document.querySelectorAll('#dialog input[name=member]')){
    box.disabled=!shared;
    box.hidden=!shared;
  }
  impact.textContent=shared?associationImpact(state,chosen):before.length?
    '确认后将停止跨仓库共享，各仓库保留自己的技能和已做的修改。使用同一个仓库的 Agent 仍共用该仓库。':
    '同一仓库下的 Agent 共用技能。要让不同仓库共享技能，请选择「统一管理」。';
  submit.hidden=!changed&&!shared;
  submit.disabled=!changed||shared&&chosen.length<2;
  submit.textContent=shared?(before.length?'保存共享范围':'确认统一管理'):'停止跨仓库共享';
  cancel.textContent=changed?'取消':'关闭';
}
function groupForm(initial){
  modal('仓库管理方式',associationChoices(state,initial),async v=>{
    const chosen=v.mode==='group'?members():[];
    if(state.repos.length<2||v.mode==='group'&&chosen.length<2)throw Error('请至少选择两个仓库。');
    const result=await action('setUnifiedRepos',[chosen]);
    const next=chosen.length?'unified':repoId==='unified'?state.unifiedRepoIds[0]:repoId;
    if(page==='skills')browse(next);
    toast(result.warning||(chosen.length?'已统一管理 '+chosen.length+' 个仓库':'已停止跨仓库共享'));
  });
  if(state.repos.length===1){
    $('#submit').insertAdjacentHTML('beforebegin',
      '<button type="button" data-do="new-repo">新建仓库</button><button type="button" data-do="add-agent" class="primary">接入 Agent</button>');
  }
  updateGroup();
}
function repoNameForm(id){
  const repo=id&&state.repos.find(r=>r.id===id);
  if(id&&!repo)throw Error('仓库列表已变化，请重新选择。');
  const fromMode=$('#dialog[open] #group-mode')&&managementMode();
  const fromPicker=dialogParents[0]?.picker;
  const hint=repo?'只修改显示名称。技能文件、分类和 Agent 关联保持不变。':
    fromMode==='group'?'先创建独立仓库，再勾选要一起管理的仓库。':'新仓库创建后可单独使用，也可与其他仓库统一管理。';
  modal(repo?'重命名仓库':'新建仓库',input('仓库名称','name',repo?.name||'')+
    `<p class="muted">${hint}</p>`,async v=>{
      const name=v.name.trim();
      const saved=repo?await action('renameRepo',[id,name]):await action('createRepo',[name]);
      if(!repo&&!fromMode&&page==='skills')browse(saved.id);
      toast((repo?'仓库已重命名为':'已新建仓库')+'「'+saved.name+'」');
    },repo?'保存名称':'创建仓库',fromMode?()=>{
      if(fromPicker)togglePicker(true);
      groupForm(fromMode);
    }:null);
  const field=$('#f-name');
  field.maxLength=120;
  field.oninput=()=>{
    $('#form-error').hidden=true;
    $('#submit').disabled=!field.value.trim()||field.value.trim()===repo?.name;
  };
  field.oninput();field.select();
}
function updateConnection(){
  const mode=managementMode();
  $('#existing-storage').hidden=mode!=='existing';
  $('#new-storage').hidden=mode==='existing';
  $('#new-storage label').textContent=mode==='group'?'新仓库名称':'专属仓库名称';
  $('#connect-group').hidden=mode!=='group';
  const names=state.repos.filter(r=>members().includes(r.id)).map(r=>r.name);
  $('#connection-impact').textContent=mode==='existing'?bindingImpact(state,$('#storage-select').value):
    mode==='group'?(names.length?'将与'+names.join('、')+'共享可用技能。各仓库保留各自的文件，同名技能分别保留。':'请勾选至少一个已有仓库。'):
    '以后可以在「仓库管理方式」中开启共享。';
  $('#submit').disabled=mode==='group'&&!names.length;
}
function connectForm(p,initial){
  const extra=p?'':input('Agent 名称','name')+input('Agent ID（字母、数字、短横线）','id');
  const group=state.unifiedRepoIds||[];
  const choices=state.repos.map(r=>`<label>
    <input type="checkbox" name="member" value="${esc(r.id)}" ${group.includes(r.id)?'checked disabled':''}>
    <span><strong>${esc(r.name)}</strong><small>${esc(state.agents.filter(a=>a.repoId===r.id).map(a=>a.name).join('、')||'未关联 Agent')}</small></span>
    ${group.includes(r.id)?'<small>已统一</small>':''}</label>`).join('');
  modal(p?'接入 '+p.name:'接入自定义 Agent','<div class="connection-body">'+extra+connectionOptions(state,p,initial)+
    `<div id="connect-group" hidden><p>选择要共享技能的仓库</p><div class="repo-choices">${choices}</div></div>
    <p id="connection-impact" class="muted"></p>
    <details class="source-dirs" ${p?.sourceDirs.length?'':'open'}><summary>${p?.sourceDirs.length?'已找到 '+p.sourceDirs.length+' 个技能目录，查看或调整':'指定用户技能目录'}</summary>
    ${input('用户技能目录（每行一个）','dirs',(p?.sourceDirs||[]).join('\n'),'textarea')}</details>
    <p class="muted">接入前会备份原目录。</p>${backgroundNotice(p?.id)}</div>`,async v=>{
      const name=p?.name||v.name.trim(),id=p?.id||v.id.trim();
      if(!name||!id)throw Error('请填写 Agent 名称和 ID。');
      const options={name,kind:p?.id||'generic',sourceDirs:v.dirs.split('\n').map(s=>s.trim()).filter(Boolean)};
      if(v.mode==='existing')options.repoId=v.repoId;
      else {
        options.independentRepoName=v.independentRepoName.trim()||name;
        if(v.mode==='group')options.unifyWith=members();
      }
      const result=await action('connectAgent',[id,options]);
      if(page==='skills')browse(v.mode==='group'?'unified':result.repoId);
      toast(result.warning||name+' 已接入');
    },'接入并导入');
  if(initial==='group'&&state.repos.length===1)$('#connect-group input').checked=true;
  updateConnection();
}
let reviewPage,reviewSeed;
function showReview(ids,owner,recordId){
  enterPage('review');
  reviewSeed={ids,owner,recordId};
  reviewPage?.dispose();
  reviewPage=null;
  render();
}
function drawReview(saved){
  const side=saved?.sideScroll??$('.library-menus')?.scrollTop??0;
  if(reviewPage&&$('.review-page')){
    updateSidebar();
    $('.library-menus').scrollTop=side;
    return;
  }
  updateApp(`<div class="shell">${sidebar()}<div class="workspace">${viewTabs()}<main class="review-page" aria-labelledby="review-title"></main></div></div>`,false);
  $('.library-menus').scrollTop=side;
  const host=$('.review-page');
  mountPage(host,'review','技能审查',({openReview})=>mountReview(host,openReview));
}
function mountReview(host,openReview){
  const {ids,owner,recordId,position}=reviewSeed;
  const selectedItems=ids?.map(id=>skillById(id)||checked.get(id)).filter(Boolean)||[];
  const owners=new Set(selectedItems.map(s=>s.repoId));
  const chosen=owner||(owners.size===1?selectedItems[0].repoId:repoId);
  const repo=state.repos.find(r=>r.id===chosen);
  if(!repo){
    const choices=state.repos.filter(r=>state.unifiedRepoIds?.includes(r.id));
    host.innerHTML=`<section class="flow-choose"><h2 id="review-title">选择审查仓库</h2>
      <p>${owners.size>1?'已选技能分属多个仓库，请选择本次要审查的仓库。其他仓库的勾选会保留。':'每次审查同一仓库的技能。'}</p>
      ${choices.map(r=>{
        const count=selectedItems.filter(s=>s.repoId===r.id).length;
        return `<button data-owner="${esc(r.id)}">${icon('repo')}${esc(r.name)}${owners.size?' · 已选 '+count+' 项':''}</button>`;
      }).join('')}</section>`;
    host.onclick=e=>{
      const id=e.target.closest('[data-owner]')?.dataset.owner;
      if(id)showReview(ids,id);
    };
    return;
  }
  const snapshot=state;
  const available=state.skills.filter(s=>s.repoId===chosen&&reviewable(s));
  const byId=new Map(available.map(s=>[s.id,s]));
  const seed=selectedItems.filter(s=>s.repoId===chosen);
  const targets=ids?seed.map(s=>byId.get(s.id)).filter(Boolean):null;
  const visible=new Set(skills().map(s=>s.id));
  reviewPage=openReview({host,repo,targets,available,visible,recordId,position,agent:backgroundAgent(chosen),refresh,esc,icon,title,
    excluded:ids?seed.length-targets.length+ids.length-selectedItems.length:0,
    chooseRepo:repoId==='unified'?()=>showReview(ids?[]:null,'unified'):null,
    action:(method,args)=>{
      const req=args[0];
      const expected=req.op==='create'?expectedScope(snapshot,req.skillIds.map(id=>byId.get(id))):undefined;
      return action(method,args,expected);
    },
    onReselect:previous=>showReview(previous,chosen),
    onNew:()=>showReview([],chosen),
    onCreated:removeProcessed,onExit:returnToPrevious,
    manageAgents:()=>showSettingsTab('agents')});
  window.requestEditorClose=confirmPageClose;
}
function chooseAgent(initial=''){
  const profiles=state.profiles.filter(p=>!state.agents.some(a=>a.id===p.id));
  modal('接入 Agent',`<div class="repo-actions" data-initial-mode="${initial}">${profiles.map(p=>`<button type="button" data-connect="${p.id}">${esc(p.name)}<small>${p.sourceDirs.length?'已发现技能目录':'手动指定目录'}</small></button>`).join('')}
    <button type="button" data-do="custom-agent">${icon('plus')}自定义 Agent</button></div>`);
}
function bindingForm(a){
  modal('更换 '+a.name+' 的仓库',`<p>更换后将改用目标仓库的技能。原仓库保留，已有技能不会迁入目标仓库。</p>
    <label for="bind-storage">关联仓库</label><select id="bind-storage" name="repoId">${repos(a.repoId)}</select>
    <p id="binding-impact"></p>${backgroundNotice(a.id)}`,v=>action('bindAgent',[a.id,v.repoId]),'更换关联');
  const update=()=>{
    const id=$('#bind-storage').value;
    $('#binding-impact').textContent=bindingImpact(state,id);
    $('#submit').disabled=id===a.repoId;
  };
  $('#bind-storage').onchange=update;update();
}
function moduleContext(){
  return {state,action:(method,request)=>action(method,[request]),refresh,toast,reveal};
}
function showChecks(openChecks){
  return openChecks({...moduleContext(),repoId:repoId==='unified'?null:repoId,
    skillIds:category==='trash'?[]:[...checked],
    copy,rename:renameForm,
    async edit(item,prepare,onSaved){
      const [data,{openEditor}]=await Promise.all([
        request('/api/editor?id='+encodeURIComponent(item.id)+'&draft='),loadFeature('editor')]);
      const skill=state.skills.find(s=>s.id===item.id);
      if(!skill||skill.readOnly||item.readOnly||skill.path!==item.path||data.version!==item.version)
        throw Error('技能位置或正文已变化，请复查后再处理。');
      if(!$('.health-check[open]'))return;
      const correction=prepare(data.body.replace(/\r\n?/g,'\n'));
      openEditor({skillId:skill.id,name:title(skill),documentData:data,sharing:sharedHint(skill),
        request,action,copy,refresh,toast,correction,onSaved});
    },
    openSkill:(id,remove)=>{
      const open=()=>{
        try{
          if(!skillById(id)){
            const item=state.skills.find(s=>s.id===id)||state.catalog?.items.find(s=>s.id===id);
            if(!item)throw Error('技能已不在当前清单，请重新扫描。');
            browse(item.repoId);
          }
          scanDetail(id);
          if(remove)binForm('trashSkills',[id]);
        }catch(error){toast(error.message)}
      };
      const current=activePage();
      if(current)current.navigate(open);
      else open();
    },
    repair:async owner=>{
      await repairPreview(null,owner);
      const dialog=$('#dialog');
      if(dialog.open)await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));
    }
  });
}
async function reveal(value){if(hasNative())await native('reveal',value);else{await copy(value);toast('已复制文件夹路径')}}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');
 if(!b||busy||b.closest?.('dialog:not(#dialog),.workflow-page .flow-panel,.workflow-page .wi-panel'))return;
 const current=activePage();
 if(current){
   if(b.dataset.do===page)return;
   if(['library','workflows','review'].includes(b.dataset.do)||b.dataset.menuFilter||b.dataset.menuSelect||b.dataset.page||b.dataset.browse){
     current.navigate(()=>handleButton(e,b));
     return;
   }
 }
 return handleButton(e,b);
});
async function handleButton(e,b){
 try{
 if(b.id==='retry-launch'){location.reload();return}
 if(b.id==='retry-connection'){await poll();return}
 if(b.dataset.workflowRepo){
   if(repoId!=='unified'||!state.unifiedRepoIds.includes(b.dataset.workflowRepo))throw Error('统一管理范围已变化，请重新选择仓库。');
   repoId=b.dataset.workflowRepo;
   category='all';query='';agentId='';selectionAnchor=null;
   checked=createSelection();listOrder='default';searchOrigin=null;searchScope='library';
   showWorkflowPage();return;
 }
 if($('.batch-more')?.open)$('.batch-more').open=false;
 if(b.dataset.do==='repo-picker'){
   const show=$('#repo-list').hidden;
   togglePicker(show);
   if(show&&e.detail===0)$('#repo-list [aria-current=true]')?.focus();
   return;
 }
 if(b.closest?.('#repo-list, #dialog'))b.focus?.({preventScroll:true});
 if(b.dataset.browse){if(b.closest?.('#repo-list'))togglePicker(false);browse(b.dataset.browse);return}
 if(b.dataset.renameRepo){repoNameForm(b.dataset.renameRepo);return}
 if(b.dataset.do==='add-agent'){chooseAgent($('#dialog[open] #group-mode')?managementMode():'');return}
 if(b.dataset.do==='unify'){groupForm();return}
 if(b.id==='submit'){e.preventDefault?.();await submitDialog();return}
 if(b.dataset.page){
   if(quick&&b.dataset.page!=='skills'){if(hasNative())await native('manage');else location.href='/';return}
   if(b.dataset.page==='settings')showSettingsTab(settingsTab);
   else returnToPrevious();
   return;
 }
 if(b.dataset.settings){showSettingsTab(b.dataset.settings);return}
 if(b.dataset.menuSectionToggle){toggleBranch('skills');render();return}
 if(b.dataset.menuToggle){toggleBranch(b.dataset.menuToggle);render();return}
 if(b.dataset.menuFilter){
   if(b.dataset.menuFilter==='none')toggleBranch('skills:unclassified');
   selectMenu(b.dataset.menuFilter);
   return;
 }
 if(b.dataset.menuSelect){
   const id=b.dataset.menuSelect;
   if(b.dataset.menuKind==='category'){
     toggleBranch('skills:'+id);
     selectMenu(id);
   }else{
     const item=state.skills.find(x=>x.id===id);
     if(quick){pointToQuickSkill(id);await useSkills([item])}
     else selectMenu(item.categoryId||'none',id,'skill');
   }
   if(!quick)$(`[data-menu-select="${id}"]`)?.focus?.({preventScroll:true});
   return;
 }
 if(b.dataset.newCategory){sidebarActions.create(null);return}
 if(b.dataset.categoryMenu||b.dataset.skillMenu&&b.closest('.library-menus')){
   sidebarActions.open(b.closest('.menu-row'));return;
 }
 if(b.dataset.skill){
   if(quick){pointToQuickSkill(b.dataset.skill);await useSkills([skillById(b.dataset.skill)])}
   else if((e.metaKey||e.ctrlKey||e.shiftKey)&&canCheck(skillById(b.dataset.skill))){selectRange(b.dataset.skill,e.shiftKey);updateChecks()}
   else showDetail(b.dataset.skill);
   return;
 }
 if(b.dataset.uncheck){
   removeProcessed([b.dataset.uncheck]);updateChecks();closeDialog();
   if(checked.size)inspectSelection();
   return;
 }
 if(b.dataset.copyPath){
   await copy(b.dataset.copyPath);
   b.textContent='已复制路径';
   return;
 }
 if(b.dataset.scanDetail){scanDetail(b.dataset.scanDetail);return}
 if(b.dataset.rename){renameForm(b.dataset.rename);return}
 if(b.dataset.note){noteForm(b.dataset.note);return}
 if(b.dataset.bin){binForm(b.dataset.bin,b.dataset.single?[b.dataset.single]:[...checked]);return}
 if(b.dataset.skillMenu){skillMenu(b.dataset.skillMenu);return}
 if(b.dataset.copySkill){
   const item=skillById(b.dataset.copySkill);
   if(quick)pointToQuickSkill(b.dataset.copySkill);
   await useSkills([item]);
   if(b.isConnected&&b.closest('#dialog[open]'))closeDialog();
   return;
 }
 if(b.dataset.moveSkill){moveForm([b.dataset.moveSkill]);return}
 if(b.dataset.resetName){
   await saveDialogAction(()=>action('updatePersonal',[b.dataset.resetName,{displayName:''}]));
   toast('已恢复原名称');
   return;
 }

 if(b.dataset.favorite){const s=skillById(b.dataset.favorite);await action('updatePersonal',[s.id,{favorite:!s.favorite}]);await refresh();return}
 if(b.dataset.connect){connectForm(state.profiles.find(p=>p.id===b.dataset.connect),b.closest('[data-initial-mode]')?.dataset.initialMode);return}
 if(b.dataset.reveal){await reveal(b.dataset.reveal);return}
 if(b.dataset.undo){await action('undoOrganization',[b.dataset.undo]);await refresh();toast('已撤销，手动分类保护保留');return}
 if(b.dataset.detach){
   const {openDetach}=await loadFeature('detach');
   if(b.isConnected&&!$('dialog[open]'))openDetach(b.dataset.detach,moduleContext());
   return;
 }
 if(b.dataset.binding){bindingForm(state.agents.find(a=>a.id===b.dataset.binding));return}
 const s=skillById(selected);switch(b.dataset.do){
 case 'history':{
   const {openHistory}=await loadFeature('history');
   if(b.isConnected&&selected===s.id&&!$('dialog[open]'))
     openHistory(s.id,{...moduleContext(),openReview:id=>showReview(null,s.repoId,id)});
   break;
 }
 case 'skill-index':{
   const {openSkillIndex}=await loadFeature('skill-index');
   if(b.isConnected&&!$('dialog[open]'))openSkillIndex({...moduleContext(),repoId,copy,native:hasNative()});
   break;
 }
 case 'checks':{
   const {openChecks}=await loadFeature('health-check');
   if(b.isConnected&&!$('dialog[open]'))showChecks(openChecks);
   break;
 }
 case 'selected':inspectSelection();break;
 case 'adjust-selection':closeDialog();inspectSelection();break;
 case 'view-changes':{
   const report=currentReport();
   modal('扫描变化','<p>'+esc(report.text)+'</p>'+changesMarkup(report,state,currentLibrary(),esc));
   $('#dialog').classList.add('wide-dialog');break;
 }
 case 'hide-changes':scanSummaries=null;$('.scan-summary').remove();break;
 case 'batch-unlock':unlockForm([...checked]);break;
 case 'review':{
   if(page==='review')break;
   const ids=selectionScope(category)!=='library'?[]:checked.size?[...checked]:selected?[selected]:[];
   showReview(ids);
   break;
 }
 case 'review-history': showReview(null);break;
 case 'more-results':showMore(e.detail===0);break;
 case 'back-modal':backDialog();break;
 case 'cancel-modal':closeDialog();break;
 case 'repair-preview':b.disabled=true;await repairPreview(b);break;
 case 'toggle-categories':showCategories=!showCategories;render();$('#search')?.focus();break;
 case 'browse-all':selectMenu('all');break;
 case 'quick-home':selectMenu('home');break;
 case 'search-library':
   searchOrigin={category,searchScope};
   category='all';searchScope='library';quickHome=false;selectionAnchor=null;
   selected=quick?skills()[0]?.id??null:null;
   render();$('#search').focus();break;
 case 'clear-search':$('#search').value='';updateSearch('');$('#search')?.focus();break;
 case 'scan':await scanLibrary();break;
 case 'new-repo':repoNameForm();break;
 case 'new-category':createCategoryForm(b.dataset.parentId||null);break;
 case 'classify':moveForm([s.id],null,'inactive');break;
 case 'move':moveForm([s.id]);break;
 case 'batch-move':moveForm([...checked]);break;
 case 'clear-selection':if($('#dialog').open)closeDialog();clearSelection();updateChecks();break;
 case 'undo':await action('undoOrganization',[undoId]);await refresh();toast('已撤销，手动分类保护保留');break;
 case 'unlock':unlockForm([s.id]);break;
 case 'edit':{
   const [documentData,{openEditor}]=await Promise.all([
     request('/api/editor?id='+encodeURIComponent(s.id)),loadFeature('editor')]);
   if(selected===s.id&&page==='skills'&&!$('dialog[open]'))
     openEditor({skillId:s.id,name:title(s),documentData,sharing:sharedHint(s),request,action,copy,refresh,toast});
   break;
 }
 case 'personal':renameForm(s.id);break;
 case 'close-detail':showDetail(null);break;
 case 'copy':await useSkills([s]);break;
 case 'choose-copy':chooseCopy();break;
 case 'library':returnToPrevious(true);break;
 case 'workflows':
 case 'create-workflow':{
   const seed=b.dataset.do==='create-workflow'?selectedForCopy([...checked]):null;
   showWorkflowPage(seed);
   break;
 }
 case 'batch-copy':b.disabled=true;await useSkills(selectedForCopy([...checked]));break;
 case 'reveal':await reveal(s.path);break;
 case 'manage':if(hasNative())await native('manage');else location.href='/';break;
 case 'retry':b.disabled=true;await action('retry',[settingsOwner()]);await refresh();toast('已请求后台分类');break;
 case 'custom-agent':connectForm(null,b.closest('[data-initial-mode]')?.dataset.initialMode);break;
 case 'diagnostics':await copy(JSON.stringify({version:state.runtime?.version,root:state.root,agents:state.agents,skills:state.skills.length,references:state.refs.length,importIssues:state.importIssues,referenceIssues:state.referenceIssues,scanError:state.scanError,preferences:state.preferences},null,2));toast('已复制诊断信息');break;
 }
}catch(err){
  if($('#dialog').open&&b.closest?.('#dialog'))showFormError(err);
  else toast(err.message);
}finally{b.disabled=false}}
function clearSelection(){checked.clear();selectionAnchor=null}
function resetSelection(){checked.reset();selectionAnchor=null}
function selectRange(id,range){const ids=skills().filter(canCheck).map(s=>s.id),a=ids.indexOf(selectionAnchor),b=ids.indexOf(id);if(b<0)return;if(range&&a>=0&&b>=0){for(const key of ids.slice(Math.min(a,b),Math.max(a,b)+1))checked.add(skillById(key))}else{checked.has(id)?checked.delete(id):checked.add(skillById(id));selectionAnchor=checked.size?id:null}}
document.addEventListener('cancel',e=>{
  if(e.target.id!=='dialog')return;
  e.preventDefault();
  if(!busy)backDialog();
},true);
document.addEventListener('submit',async e=>{if(e.target.closest('#dialog')){e.preventDefault();await submitDialog()}});
function updateSearch(value) {
  if (query===value && !renderPending) return;
  if(quick)copyRequest=null;
  const restore=!value.trim()&&searchOrigin&&!inTrash();
  const searchOnly=!restore&&(page==='skills'||inTrash()) && (quick || !selected);
  query=value;
  if(restore){
    ({category,searchScope}=searchOrigin);
    searchOrigin=null;
    validatePosition();
  }
  if(!inTrash())page='skills';
  selected=quick && value.trim() ? skills()[0]?.id??null : null;
  render({searchOnly});
}
document.addEventListener('input',event=>{
  if(event.target.id==='search' && !event.isComposing && !searchComposing) updateSearch(event.target.value);
});
document.addEventListener('change',async e=>{try{
 if(e.target.id==='list-order'){
   listOrder=e.target.value;selectionAnchor=null;
   render();
   $('#list-order').focus({preventScroll:true});
   if(selected)revealRow(skillControl(selected));
   return;
 }
 if(e.target.id==='settings-owner'){selectedOwner=e.target.value;render()}
 if(e.target.id==='search-scope'){
   copyRequest=null;
   searchScope=e.target.value;
   selected=quick&&query.trim()?skills()[0]?.id??null:null;
   render();$('#search')?.focus();
 }
 if(e.target.id==='storage-select'||['member','mode'].includes(e.target.name)){
   if($('#repo-mode'))updateConnection();else updateGroup();
 }
 if(e.target.id==='agent'){panelSession++;resetSelection();agentId=e.target.value;const a=state.agents.find(a=>a.id===agentId);repoId=a?.repoId||state.repos[0].id;selectMenu('home')}
 if(e.target.dataset.check){
   const s=skillById(e.target.dataset.check);
   if(!s||!canCheck(s)||!skills().includes(s))return;
   if(e.target.checked)checked.add(s);else checked.delete(s.id);
   selectionAnchor=checked.size?s.id:null;
   updateChecks();
 }
 if(e.target.id==='select-all'){checked.update(selectable(skills()),e.target.checked);selectionAnchor=null;updateChecks()}
 if(e.target.dataset.pref){const k=e.target.dataset.pref,v=['autoDiscover','autoClassify','menuBar'].includes(k)?e.target.value==='true':e.target.value;
   const nativeChange=hasNative()&&['shortcut','menuBar'].includes(k),previous=JSON.stringify(state.preferences);
   if(nativeChange)await native('preferences',JSON.stringify({...state.preferences,[k]:v}));
   try{await action('updatePreferences',[{[k]:v}])}catch(error){if(nativeChange){try{await native('preferences',previous)}catch(rollback){throw Error(error.message+'；原生设置恢复失败：'+rollback.message)}}throw error}
   await refresh();
   const status=$('.settings-caption [role=status]');
   if(status&&$(`[data-pref="${k}"]`))status.textContent='已保存'}
}catch(err){toast(err.message);render()}});
for(const event of ['pointerdown','focusin'])document.addEventListener(event,e=>{
 if(!e.target.closest('.batch-more')&&$('.batch-more')?.open)$('.batch-more').open=false;
 if(!quick&&!e.target.closest('.repository-context')&&$('#repo-list:not([hidden])'))togglePicker(false);
});
document.addEventListener('contextmenu',e=>{
  if(quick||busy||repoId==='unified'||e.target.closest('input,textarea,.suite-nav'))return;
  const anchor=e.target.closest('.menu-row,.menu-section-row,.category-divider,.library-menus');
  if(anchor){
    e.preventDefault();
    sidebarActions.open(anchor,e);
    return;
  }
  const skill=e.target.closest('.skill-row[data-menu-id]');
  if(skill){e.preventDefault();skillMenu(skill.dataset.menuId)}
});
document.addEventListener('keydown',async e=>{try{if($('dialog:not(#dialog)[open]')?.open)return;if($('#dialog').open){if(e.defaultPrevented||e.target?.closest?.('.category-picker'))return;if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&document.activeElement?.tagName==='INPUT'&&!['checkbox','radio'].includes(document.activeElement?.type)){e.preventDefault();await submitDialog()}return;}
 if(e.isComposing || searchComposing || e.keyCode===229||sidebarActions?.active)return;
 if(!quick&&menuKey(e))return;
 if(page==='review'||page==='workflows'){
   const current=activePage();
   if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'&&current?.focusSearch())e.preventDefault();
   if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();if(current)current.escape();else returnToPrevious()}
   return;
 }
 if(page==='settings'){
   if(inTrash()&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){e.preventDefault();$('#search')?.select();return}
   if(e.key==='Escape'&&inTrash()&&(selected||query)){e.preventDefault();if(selected)showDetail(null);else updateSearch('');return}
   if(e.key==='Escape'&&inTrash()&&checked.size){e.preventDefault();clearSelection();updateChecks();return}
   if(e.key==='Escape'){e.preventDefault();returnToPrevious();return}
   else if(e.target?.closest('.settings-tabs')&&['ArrowUp','ArrowDown'].includes(e.key)){
     e.preventDefault();
     const tabs=[...document.querySelectorAll('.settings-tabs button')],index=tabs.indexOf(e.target);
     const next=tabs[(index+(e.key==='ArrowDown'?1:-1)+tabs.length)%tabs.length];
     if(next.dataset.settings)showSettingsTab(next.dataset.settings);
     else next.focus();
   }
   if(!inTrash()||!e.target?.closest?.('#search,.skill-row')||!['Enter','ArrowUp','ArrowDown'].includes(e.key))return;
 }
 if(!quick&&repoId!=='unified'&&!busy){
   const row=e.target?.closest?.('.menu-row[data-menu-id]');
   if(row&&e.key==='F2'){e.preventDefault();sidebarActions.rename(row);return}
   if(row&&(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')){
     e.preventDefault();sidebarActions.open(row);return;
   }
 }
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){e.preventDefault();$('#search')?.select();return}
 if(!quick && e.key==='Escape'){
   if(selected)showDetail(null);
   else if(query){$('#search').value='';updateSearch('')}
   else if(checked.size){clearSelection();updateChecks()}
   return;
 }
 if(!quick&&document.activeElement?.closest?.('.skill-row')&&['ArrowUp','ArrowDown'].includes(e.key)){
   e.preventDefault();
   const row=document.activeElement.closest('.skill-row');
   const list=skills(),index=list.findIndex(s=>s.id===row.querySelector('[data-skill]').dataset.skill);
   const at=index+(e.key==='ArrowDown'?1:-1);
   if(at<0){$('#search').focus();return}
   if(at>=list.length)return;
   const key=['check','favorite','copy-skill','skill-menu','skill'].find(k=>document.activeElement.hasAttribute('data-'+k));
   if(at>=resultLimit)showMore();
   const main=skillControl(list[at].id);
   const target=main.closest('.skill-row').querySelector('[data-'+key+']:enabled')||main;
   target.focus({preventScroll:true});revealRow(target);
   return;
 }
 if(!quick&&document.activeElement?.id==='search'&&['ArrowUp','ArrowDown'].includes(e.key)){
   e.preventDefault();
   const list=skills();
   if(!list.length)return;
   const index=list.findIndex(s=>s.id===highlighted);
   const at=Math.max(0,Math.min(list.length-1,index+(e.key==='ArrowDown'?1:-1)));
   highlighted=list[at].id;
   if(at>=resultLimit)showMore();
   $('.skill-row.highlighted')?.classList.remove('highlighted');
   const control=skillControl(highlighted);
   control.closest('.skill-row').classList.add('highlighted');
   revealRow(control);
   return;
 }
 if(!quick && (page==='skills'||inTrash()) && e.key==='Enter' && document.activeElement?.id==='search' && (highlighted||query.trim())) {
   e.preventDefault();
   const target=skills().find(s=>s.id===highlighted)??skills()[0];
   if(target)showDetail(target.id);
   return;
 }
 if(!quick&&e.key==='F2'&&currentLibrary().canManage(skillById(selected))&&!['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)){e.preventDefault();renameForm(selected);return}
 if(!quick){if((e.metaKey||e.ctrlKey)&&e.key==='z'&&!['INPUT','TEXTAREA'].includes(document.activeElement?.tagName)&&undoId){e.preventDefault();await action('undoOrganization',[undoId]);await refresh();toast('已撤销')}return}
 if(e.key==='Escape'){
   copyRequest=null;
   if(query){$('#search').value='';updateSearch('')}
   else await native('hide');
   return;
 }
 if(page!=='skills'||!['ArrowDown','ArrowUp','Enter'].includes(e.key)||['SELECT','BUTTON'].includes(document.activeElement?.tagName))return;
 const list=skills();let i=list.findIndex(s=>s.id===selected);
 if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   e.preventDefault();
   if (!list.length) return;
   i=Math.max(0,Math.min(list.length-1,i+(e.key==='ArrowDown'?1:-1)));
   if(i>=resultLimit)showMore();
   pointToQuickSkill(list[i].id);
 }
 const chosen=list.find(s=>s.id===selected);if(e.key==='Enter' && !e.repeat && chosen){e.preventDefault();await useSkills([chosen])}
}catch(err){toast(err.message)}});
const returnPath=[];
function enterPage(next){
  if(page===next)return;
  if(toastTimer&&!undoId){
    clearTimeout(toastTimer);
    toastTimer=null;
    $('#toast').style.display='none';
  }
  const prior=returnPath.findIndex(item=>item.page===next);
  if(prior>=0)returnPath.splice(prior,1);
  const focus=document.activeElement;
  returnPath.push({page,repoId,category,query,searchScope,selected,highlighted,resultLimit,settingsTab,
    listOrder,searchOrigin,checked,group:repoId==='unified'?[...state.unifiedRepoIds]:null,
    workflow:workflowPage?.position(),review:reviewPage?.position(),
    cursor:focus?.id==='search'?[focus.selectionStart,focus.selectionEnd]:null,
    scroll:$('.content')?.scrollTop||0,sideScroll:$('.library-menus')?.scrollTop||0});
  page=next;
}
function validatePosition(){
  checked.switchTo(category);
  if(!['all','recent','favorites','none','trash'].includes(category)&&
     !(category==='inactive'&&(currentLibrary().inactive.length||checked.size))&&
     !activeSuite()&&!currentLibrary().menuState.categories.some(c=>c.id===category)){
    category='all';selected=highlighted=null;
    checked.switchTo(category);
  }
  if(selected&&!skills().some(s=>s.id===selected))selected=null;
  if(highlighted&&!skills().some(s=>s.id===highlighted))highlighted=null;
}
function showSettingsTab(tab){
  const wasTrash=inTrash();
  enterPage('settings');
  if(tab==='trash'||wasTrash){
    const origin=returnPath.at(-1);
    category=tab==='trash'?'trash':origin?.category||'all';
    query=tab==='trash'?'':origin?.query||'';
    checked.switchTo(category);selectionAnchor=null;
  }
  settingsTab=tab;selected=null;render();
}
function returnToPrevious(libraryOnly=false){
  const saved=libraryOnly?returnPath.find(item=>item.page==='skills'):returnPath.pop();
  if(libraryOnly)returnPath.length=0;
  if(saved?.group){
    const ids=state.unifiedRepoIds||[];
    if(ids.length)repoId='unified';
    if(!sameGroup(saved.group,ids)){
      resetSelection();selectMenu('all');toast('统一管理范围已变化，请重新选择技能。');return;
    }
    checked=saved.checked;
  }
  if(!saved||saved.repoId!==repoId){selectMenu('all');$('#search')?.focus();return}
  ({page,category,query,searchScope,listOrder,searchOrigin,selected,highlighted}=saved);
  if(page==='settings')settingsTab=saved.settingsTab;
  if(page==='review'&&saved.review){
    const {repoId:owner,ids,recordId}=saved.review;
    reviewSeed={owner,ids,recordId,position:saved.review};
  }
  selectionAnchor=null;
  validatePosition();
  render({returnPosition:{...saved,highlighted}});
  if(page==='settings'&&!inTrash()){$('.settings-tabs [aria-current=true]')?.focus();return}
  if(page==='workflows'||page==='review'){$('.view-tabs [aria-current=true]')?.focus();return}
  const search=$('#search'),row=selected&&skillControl(selected);
  if(saved.cursor&&search)search.setSelectionRange(...saved.cursor);
  (saved.cursor?search:row||search)?.focus({preventScroll:true});
  if(row)revealRow(row);
}
window.showSettings=()=>{
  if(!quick&&state&&!$('dialog[open]')){
    const current=activePage();
    if(current)current.navigate(()=>showSettingsTab('appearance'));
    else showSettingsTab('appearance');
  }
};
let launchBundle = new URLSearchParams(location.search).get('activeBundle') || '';
function resetQuickView(bundle) {
  panelSession++;
  copyRequest=null;searchOrigin=null;searchScope='library';
  if($('#dialog').open&&$('.copy-picker'))closeDialog();
  const profile = bundle && state.profiles.find(p=>p.bundleId===bundle);
  const agent = state.agents.find(a=>a.id===profile?.id);
  agentId=agent?.id||'';repoId=agent?.repoId||state.repos[0].id;
  page='skills';quickHome=true;category='all';selected=null;query='';showCategories=false;
  searchComposing=false;expanded.clear();expanded.add('skills');resetSelection();
}
window.setActiveBundle=bundle=>{
  launchBundle=bundle;
  if(!state)return;
  resetQuickView(bundle);render();$('#search')?.focus();
  if (token) schedulePoll(0);
};
document.addEventListener('menu-idle',()=>{if(renderPending)render()});
if(!quick)setupMenuDrag({context:()=>({...menuContext(),selectedIds:[...checked]}),move:moveDragged,
  refresh,expand:key=>expanded.add(key),notify:message=>{if(message!=='分类位置已保存')toast(message)}});
function readLaunchToken() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const supplied = fragment.get('token');
  if (supplied !== null) window.history.replaceState(null,'',location.pathname + location.search);
  const value = supplied ?? sessionStorage.getItem('skillmanager-token');
  if (!/^[a-f0-9]{64}$/.test(value||'')) throw Error('请从 Skill Manager App 或 CLI 的 url 命令打开技能库。');
  if (supplied !== null) sessionStorage.setItem('skillmanager-token',value);
  return value;
}

let pollTimer;
function schedulePoll(delay=5000) {
  clearTimeout(pollTimer);
  if (!document.hidden) pollTimer=setTimeout(poll,delay);
}
async function poll() {
  try {
    if (!refreshing && !busy && !document.hidden && !sidebarActions?.active && !$('#repo-list:not([hidden]),.batch-more[open],dialog[open]') && !document.body.classList.contains('menu-dragging') &&
        !document.body.classList.contains('menu-saving') && !searchComposing) await refresh();
  } catch(error) {
    $('#connection-status span').textContent='无法更新技能库，当前显示上次读取的内容。'+error.message;
    $('#connection-status').hidden=false;
  }
  finally { schedulePoll(); }
}
let searchComposing=false;
document.addEventListener('compositionstart',event=>{if(event.target.id==='search')searchComposing=true});
document.addEventListener('compositionend',event=>{if(event.target.id==='search'){searchComposing=false;updateSearch(event.target.value)}});
async function start() {
  try {
    token=readLaunchToken();
    if(!quick){
      sidebarActions=setupSidebarActions({context:menuContext,render,refresh,save:saveSidebarName,command:sidebarCommand,notify:toast});
      document.addEventListener('dragstart',event=>{
        if(sidebarActions.active){event.preventDefault();event.stopImmediatePropagation()}
      },true);
    }
    await refresh();
    $('#search')?.focus();
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden&&quick){panelSession++;copyRequest=null}
      schedulePoll(0);
    });
    schedulePoll();
  } catch(error) {
    $('#app').innerHTML=`<main class="loading" role="alert"><h2>未能打开技能库</h2><p>${esc(error.message)}</p>
      <button type="button" class="primary" id="retry-launch">重新连接</button></main>`;
  }
}
await start();
