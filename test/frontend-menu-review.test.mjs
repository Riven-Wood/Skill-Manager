import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as selection from '../web/selection.mjs';
import * as scanResults from '../web/scan-results.mjs';
import {createSettings} from '../web/settings.mjs';
import {copySkills} from '../web/copy.mjs';
import {createLibrary} from '../web/library.mjs';
import {menuOrderKey,menuNodes} from '../src/menu-order.mjs';

// Unit harness for the actual UI event handlers; native dragging is tested separately.
function harness(scenario, search='?mode=quick'){
  const handlers={};
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').split('await start();')[0];
  const resolve=(request,data)=>{
    const byId=new Map([...data.skills,...(data.catalog?.items||[])].map(s=>[s.id,s]));
    return request.items.map(({id})=>{
      const item=byId.get(id);
      if(!item||['disabled','missing','pending'].includes(item.codexStatus))throw Error('入口不可用');
      return item;
    });
  };
  const context={createLibrary,...selection,...scanResults,createSettings,copySkills,resolve,URL,URLSearchParams,location:{search},window:{},document:{body:{classList:{add(){},contains(){return false}}},addEventListener:(event,handler)=>{handlers[event]=handler},querySelector:()=>({open:false,focus(){},classList:{add(){}}})},setupMenuDrag(){},setTimeout,clearTimeout,handlers,console};
  return vm.runInNewContext(source+'\n'+scenario,{...context,AbortSignal});
}
const state=()=>({profiles:[{id:'a',bundleId:'bundle-a'},{id:'b',bundleId:'bundle-b'}],agents:[{id:'a',repoId:'r1'},{id:'b',repoId:'r2'}],repos:[{id:'r1',name:'One'},{id:'r2',name:'Two'}],skills:[{id:'alpha',repoId:'r1',categoryId:null,name:'alpha',description:'a',path:'/alpha'},{id:'beta',repoId:'r2',categoryId:null,name:'beta',description:'b',path:'/beta'}],categories:[],plugins:[],pluginCategories:[],jobs:[],menuOrder:{}});

test('quick-panel foreground-agent changes clear stale selections and skill filters',()=>{
  const result=harness(`state=${JSON.stringify(state())}; repoId='r1'; page='agents'; selected='alpha'; category='old-category'; query='old-search'; showCategories=true;searchComposing=true;render=()=>{};window.setActiveBundle('bundle-b');({repoId,page,selected,category,query,showCategories,searchComposing});`);
  assert.equal(result.repoId,'r2');assert.equal(result.page,'skills');assert.equal(result.selected,null);assert.equal(result.category,'all');assert.equal(result.query,'');
  assert.equal(result.showCategories,false);assert.equal(result.searchComposing,false);
});

test('Enter never copies a skill excluded by the current quick-panel filter',async()=>{
  const data=state();data.skills[1].repoId='r1';
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';query='beta';selected='alpha';render=()=>{};let copies=[];copy=async text=>copies.push(text);(async()=>{await handlers.keydown({key:'Enter'});return copies})()`);
  assert.equal(result.length,0);
});

test('快速连续回车只复制一次，切换目标后忽略上次尚未完成的核对',async()=>{
  const result=await harness(`state=${JSON.stringify(state())};repoId='r1';
    const calls=[],writes=[],hidden=[];
    const gate=Promise.withResolvers();
    action=async(method,args)=>{
      calls.push(method);
      if(method==='resolveCopy'){await gate.promise;return resolve(args[0],state)}
    };
    render=()=>{};copy=async text=>writes.push(text);toast=()=>{};
    window.webkit={messageHandlers:{native:{postMessage:({action})=>hidden.push(action)}}};
    (async()=>{
      updateSearch('alpha');
      const enter=()=>handlers.keydown({key:'Enter',preventDefault(){}});
      const a=enter(),b=enter();
      window.setActiveBundle('bundle-b');
      updateSearch('beta');
      gate.resolve();
      await Promise.all([a,b]);
      const early={calls:[...calls],writes:writes.length,hidden:hidden.length};
      await Promise.all([enter(),enter()]);
      return {early,calls,writes,hidden};
    })()`);
  assert.deepEqual({...result.early,calls:[...result.early.calls]},{calls:['resolveCopy'],writes:0,hidden:0});
  assert.deepEqual([...result.calls],['resolveCopy','resolveCopy','recordUsage']);
  assert.equal(result.writes.length,1);
  assert.match(result.writes[0],/「beta」/);
  assert.deepEqual([...result.hidden],['hide']);
});

test('主窗口复制成功后刷新失败，仍明确告知调用指令已经复制',async()=>{
  const result=await harness(`state=${JSON.stringify(state())};repoId='r1';const messages=[];
    action=async(method,args)=>method==='resolveCopy'?resolve(args[0],state):undefined;
    copy=async()=>{};toast=text=>messages.push(text);refresh=async()=>{throw Error('暂时中断')};
    (async()=>{await handlers.click({target:{closest:()=>({dataset:{copySkill:'alpha'}})}});return messages})()`,'');
  assert.match(result.join(' '),/已复制.*暂时中断/);
});

function markup(data,overrides={}){
  const source=fs.readFileSync(new URL('../web/menu.js',import.meta.url),'utf8').replace(/^import .*\n/,'').replace(/^export /gm,'');
  const args={state:data,repoId:'r1',agentId:'a',page:'skills',selected:null,category:'all',expanded:new Set(['skills','skills:root','skills:child','skills:unclassified']),...overrides};
  return vm.runInNewContext(source+'\nmenuMarkup(args)',{menuNodes,args});
}

test('menu renders nested categories and persisted sibling ordering',()=>{
  const data=state();data.skills[1].repoId='r1';data.skills.forEach(s=>s.categoryId='child');
  data.categories=[{id:'root',repoId:'r1',name:'Root',parentId:null},{id:'child',repoId:'r1',name:'Child',parentId:'root'}];
  data.menuOrder[menuOrderKey('r1','skills','child')]=['skill:beta','skill:alpha'];
  const html=markup(data);
  assert.match(html,/data-menu-branch="skills:root"/);
  assert.match(html,/data-menu-branch="skills:child"/);
  assert.ok(html.indexOf('data-menu-id="beta"')<html.indexOf('data-menu-id="alpha"'));
  assert.ok(html.indexOf('data-menu-id="child"')<html.indexOf('data-menu-id="beta"'));
});

test('skill menu ignores old plugin inventory and only exposes the current repository',()=>{
  const data=state();data.plugins=[{id:'legacy',name:'Legacy plugin',repoId:'r1',installed:true,categoryId:null}];
  const html=markup(data);
  assert.match(html,/aria-label="技能库菜单"/);
  assert.match(html,/data-menu-id="alpha"/);
  assert.ok(!html.includes('data-menu-id="beta"'));
  assert.ok(!html.includes('data-menu-id="legacy"'));
  assert.ok(!html.includes('插件菜单'));
});

test('menu escapes labels and preserves collapsed category state',()=>{
  const data=state();data.skills[0].name='<img src=x onerror=alert(1)>';data.categories=[{id:'root',repoId:'r1',name:'"Folder"',parentId:null}];
  const html=markup(data,{expanded:new Set(['skills'])});
  assert.ok(!html.includes('<img'));
  assert.doesNotMatch(html,/data-menu-id="alpha"/);
  assert.match(markup(data),/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html,/data-menu-branch="skills:root" hidden/);
  assert.match(html,/&quot;Folder&quot;/);
});

test('quick-panel setup links open the manager without replacing the skill picker',async()=>{
  const result=await harness(`state=${JSON.stringify(state())};let calls=[];window.webkit={messageHandlers:{native:{postMessage:value=>calls.push(value)}}};render=()=>{throw Error('quick picker should not navigate')};(async()=>{await handlers.click({target:{closest:()=>({dataset:{page:'agents'}})}});return {page,calls}})()`);
  assert.equal(result.page,'skills');assert.equal(result.calls[0].action,'manage');
});
test('native settings return to previous values when preference persistence fails',async()=>{
 const data=state();data.preferences={shortcut:'default',menuBar:true};
 const result=await harness(`state=${JSON.stringify(data)};let calls=[],messages=[];window.webkit={messageHandlers:{native:{postMessage:value=>{calls.push(value);return Promise.resolve(true)}}}};render=()=>{};toast=message=>messages.push(message);action=async()=>{throw Error('save failed')};(async()=>{await handlers.change({target:{id:'',dataset:{pref:'shortcut'},value:'alternate'}});return {calls,messages}})()`);
 assert.equal(result.calls.length,2);assert.equal(JSON.parse(result.calls[0].value).shortcut,'alternate');assert.equal(JSON.parse(result.calls[1].value).shortcut,'default');assert.match(result.messages[0],/save failed/);
});

test('personal name and note are searchable while repository browsing leaves bindings unchanged',async()=>{
 const data=state();data.skills[0].displayName='合同审查';data.skills[0].note='检查付款期限';
 const result=await harness(`state=${JSON.stringify(data)};repoId='r1';query='付款';render=()=>{};const found=skills().map(s=>s.id);(async()=>{await handlers.click({target:{closest:()=>({dataset:{browse:'r2'}})}});return {found,repoId,binding:state.agents[0].repoId}})()`);
 assert.equal(result.found[0],'alpha');assert.equal(result.repoId,'r2');assert.equal(result.binding,'r1');
});

test('explicit search scope includes other categories without crossing repositories',()=>{
 const data=state();data.categories=[{id:'contracts',repoId:'r1',name:'合同',parentId:null}];data.skills[0].categoryId='contracts';data.skills.push({id:'gamma',repoId:'r1',categoryId:null,name:'gamma',description:'a'});
 const result=harness(`state=${JSON.stringify(data)};repoId='r1';category='contracts';query='a';searchScope='category';const local=skills().map(s=>s.id);searchScope='library';({local,global:skills().map(s=>s.id),category})`);
 assert.deepEqual([...result.local],['alpha']);assert.deepEqual([...result.global],['alpha','gamma']);assert.equal(result.category,'contracts');
});
test('quick home shows favorites and recent use while search still finds uncatalogued items',()=>{
 const data=state();data.skills[0].favorite=true;data.skills.push({id:'recent',repoId:'r1',categoryId:null,name:'used',description:'',lastUsedAt:100},{id:'unused',repoId:'r1',categoryId:null,name:'unused',description:''});
 const result=harness(`state=${JSON.stringify(data)};repoId='r1';quickHome=true;const home=skills().map(s=>s.id);query='unused';({home,found:skills().map(s=>s.id)})`);
 assert.deepEqual([...result.home],['recent','alpha']);assert.deepEqual([...result.found],['unused']);
});
test('duplicate aliases remain distinguishable and invocation uses exact original identity and file',async()=>{
 const data=state();data.skills[0].displayName='合同审查';data.skills.push({id:'other',repoId:'r1',categoryId:null,name:'alpha',displayName:'合同审查',description:'',slug:'alternate',path:'/alternate'});
 const result=await harness(`state=${JSON.stringify(data)};repoId='r1';let command;
 copy=async text=>command=text;action=async(m,a)=>m==='resolveCopy'?resolve(a[0],state):undefined;
 (async()=>{await copyInvocations([state.skills[2]]);return {label:duplicateLabel(state.skills[2]),command,markup:skillRow(state.skills[2])}})()`);
 assert.match(result.label,/alternate/);assert.match(result.command,/「alpha」/);assert.match(result.command,/\/alternate\/SKILL.md/);assert.match(result.markup,/合同审查/);
});

test('large list limits rendered rows while search and select all cover every match',async()=>{
  const data=state();
  data.skills=Array.from({length:406},(_,i)=>({id:'item-'+i,repoId:'r1',categoryId:null,name:'条目'+i,description:''}));
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';quickHome=false;render=()=>{};(async()=>{
    const initial=skillList(),button={dataset:{do:'more-results'}};
    await handlers.click({target:{closest:()=>button}});
    const more=skillList();
    await handlers.change({target:{id:'select-all',checked:true,dataset:{}}});
    const total=checked.size;
    updateSearch('条目405');
    return {initial,more,total,match:skills().map(s=>s.id)};
  })()`);
  assert.equal((result.initial.match(/class="skill-row /g)||[]).length,60);
  assert.equal((result.more.match(/class="skill-row /g)||[]).length,120);
  assert.equal(result.total,406);
  assert.deepEqual([...result.match],['item-405']);
});

test('quick picker preserves Chinese input composition and ignores Enter until committed',async()=>{
  const data=state();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';selected='alpha';let renders=0,copies=0;render=()=>renders++;copy=async()=>copies++;(async()=>{
    const field={id:'search',value:'a'};
    handlers.compositionstart({target:field});
    handlers.input({target:field,isComposing:true});
    await handlers.keydown({key:'Enter',isComposing:true});
    field.value='合同';handlers.compositionend({target:field});
    return {renders,copies,query};
  })()`);
  assert.deepEqual({...result},{renders:1,copies:0,query:'合同'});
});

test('launch token disappears from the address and is reused for same-tab reload',()=>{
  const result=harness(`let savedValue=null,cleanUrl=null;
    const sessionStorage={getItem:()=>savedValue,setItem:(_,value)=>savedValue=value};
    const supplied='a'.repeat(64);
    location.hash='#token='+supplied;location.pathname='/';location.search='?mode=quick';
    window.history={replaceState:(_,__,url)=>{cleanUrl=url;location.hash=''}};
    const first=readLaunchToken(),again=readLaunchToken();
    ({first,again,cleanUrl})`);
  assert.equal(result.cleanUrl,'/?mode=quick');assert.equal(result.first,'a'.repeat(64));assert.equal(result.again,result.first);
});

test('unchanged state refresh sends prior ETag and skips decoding or rendering',async()=>{
 const result=await harness(`state=${JSON.stringify(state())};repoId='r1';let rendered=0,read=0,headers;render=()=>rendered++;syncNativePreferences=async()=>{};
 const fetch=async(_,options)=>{headers=options.headers;return {status:stateTag?304:200,ok:true,headers:{get:()=>'"1"'},json:async()=>{read++;return state}}};
 (async()=>{await refresh();await refresh();return {rendered,read,tag:headers['If-None-Match']}})()`);
 assert.deepEqual({...result},{rendered:1,read:1,tag:'"1"'});
});

test('overlapping refreshes share one follow-up and a committed change wins over the earlier reply',async()=>{
  const data=state();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';
    const replies=[],renders=[];
    render=()=>renders.push(state.skills[0].name);syncNativePreferences=async()=>{};
    const fetch=()=>new Promise(done=>replies.push(name=>done({ok:true,headers:{get:()=>name},
      json:async()=>({...state,skills:[{...state.skills[0],name}]})})));
    (async()=>{
      const calls=[refresh(),refresh(),refresh()];
      const pending=replies.length;
      replies[0]('旧名称');
      await new Promise(resolve=>setTimeout(resolve,0));
      for(const reply of replies.slice(1))reply('新名称');
      await Promise.all(calls);
      return [pending,replies.length,renders,stateTag];
    })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),[1,2,['新名称'],'新名称']);
});

test('manual scan allows local search and coalesces clicks until completion',async()=>{
 const data=state();
 const result=await harness(`state=${JSON.stringify(data)};repoId='r1';render=()=>{};
 let finish, calls=0, refreshed=0;action=()=>{calls++;return new Promise(resolve=>finish=resolve)};
 refresh=async()=>refreshed++;toast=()=>{};
 (async()=>{const done=scanLibrary();const inProgress=scanButton('扫描',true);
 updateSearch('alpha');const matches=skills().length;await scanLibrary();finish();await done;
 return {calls,refreshed,matches,inProgress,after:scanButton('扫描',true)}})()`);
 assert.equal(result.calls,1);assert.equal(result.matches,1);assert.equal(result.refreshed,1);
 assert.match(result.inProgress,/disabled/);assert.doesNotMatch(result.after,/disabled/);
});

for(const mode of ['manager','quick'])test(`${mode} search ranks names, purposes and abbreviations within the selected scope`,()=>{
  const data=state();
  data.categories=[{id:'contracts',repoId:'r1',name:'合同'}];
  data.skills=[
    {id:'purpose',repoId:'r1',name:'clause-check',categoryId:'contracts',description:'核对付款期限',note:'识别履约风险'},
    {id:'alias',repoId:'r1',name:'review-contract',displayName:'合同审查',description:'识别风险'},
    {id:'elsewhere',repoId:'r2',name:'合同审查',description:'合同付款风险'}
  ];
  const result=harness(`state=${JSON.stringify(data)};repoId='r1';
    const run=q=>{query=q;return skills().map(s=>s.id)};
    const global=['合同付款风险','风险 合同 付款','合审','审合同','合同','ＲＥＶＩＥＷ','找不到'].map(run);
    category='contracts';searchScope='category';
    ({global,local:run('风险 合同')})`, mode==='quick'?'?mode=quick':'');
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{
    global:[['purpose'],['purpose'],['alias'],['alias'],['alias','purpose'],['alias'],[]],
    local:['purpose']
  });
});

test('search marks the original graphemes when Unicode expansion and composition cancel in length',()=>{
  const library=createLibrary(state(),'r1');
  for(const term of ['合同','📝']){
    const name='Ⅳ'+term+'Cafe\u0301';
    const ranges=library.highlights(term)(name);
    assert.deepEqual(ranges.map(([start,end])=>name.slice(start,end)),[term]);
  }
});

test('search exposes the matched field, keeps original text and escapes user content',()=>{
  const data=state();
  data.skills[0]={...data.skills[0],displayName:'合同审查',note:'日常工作',description:'逐项检查 <img> 条款中的付款风险。'};
  const result=harness(`state=${JSON.stringify(data)};repoId='r1';
    const show=q=>{query=q;return skillList()};
    ({purpose:show('付款 风险'),name:show('ＡＬＰＨＡ'),empty:show('')})`,'');
  assert.match(result.purpose,/&lt;img&gt;.*<mark>付款<\/mark><mark>风险<\/mark>/);
  assert.doesNotMatch(result.purpose,/<img>|<span class="original-name/);
  assert.match(result.name,/<mark>alpha<\/mark>/);
  assert.match(result.empty,/日常工作/);
  assert.doesNotMatch(result.empty,/<mark>/);
});

test('typing in the picker preselects the first match; Enter copies it and ignores empty results',async()=>{
  const data=state();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';render=()=>{};
    const copies=[];copy=async text=>copies.push(text);action=async(m,a)=>m==='resolveCopy'?resolve(a[0],state):undefined;refresh=async()=>{};toast=()=>{};
    (async()=>{
      updateSearch('alp');const active=selected;
      await handlers.keydown({key:'Enter',preventDefault(){}});
      updateSearch('missing');await handlers.keydown({key:'Enter'});
      return {active,copies,selected};
    })()`);
  assert.equal(result.active,'alpha');
  assert.equal(result.copies.length,1);
  assert.match(result.copies[0],/「alpha」.*\n技能文件：\/alpha\/SKILL.md\n\n我的任务：$/);
  assert.equal(result.selected,null);
});

test('a picker follows the selected Agent when another window switches its repository', async()=>{
  const data=state();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';agentId='a';query='alpha';selected='alpha';
    const next=JSON.parse(JSON.stringify(state));
    next.agents[0].repoId='r2';
    render=()=>{};syncNativePreferences=async()=>{};
    const fetch=async()=>({ok:true,headers:{get:()=>'"2"'},json:async()=>next});
    (async()=>{await refresh();return {repoId,agentId,query,selected}})()`);
  assert.deepEqual({...result},{repoId:'r2',agentId:'a',query:'',selected:null});
});

test('clearing search retains hidden selections and reports them in the toolbar',async()=>{
  const data=state();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';query='alpha';category='favorites';
    render=()=>{};checked.add(skillById('alpha'));
    (async()=>{await handlers.click({target:{closest:()=>({dataset:{do:'clear-search'}})}});
      return {query,checked:checked.size,hidden:skillList().includes('筛选外 1')};})()`,'');
  assert.deepEqual({...result},{query:'',checked:1,hidden:true});
});

test('classification follows the repository background connection and retries only its jobs',async()=>{
  const data=state();
  data.preferences={autoClassify:true,autoDiscover:true};
  data.background={agents:[{id:'codex',repoId:'r1',name:'Codex',available:true}]};
  data.jobs=[{repoId:'r1',skillId:'alpha',status:'pending'},{repoId:'r2',skillId:'beta',status:'pending'}];
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';
    const queued=settingsView().jobsList();
    state.jobs[0].status='failed';state.jobs[0].error='<bad>';
    const failed=settingsView().jobsList();
    const calls=[];action=async (m,args)=>calls.push([m,args]);refresh=async()=>{};toast=()=>{};
    (async()=>{
      await handlers.click({target:{closest:()=>({dataset:{do:'retry'}})}});
      state.preferences.autoClassify=false;
      const paused=settingsView().jobsList();
      repoId='r2';state.preferences.autoClassify=true;
      return {queued,failed,calls,paused,unbound:settingsView().jobsList()};
    })()`,'');
  assert.match(result.queued,/Codex/);
  assert.doesNotMatch(result.queued,/复制分类请求|等待 Agent/);
  assert.match(result.failed,/&lt;bad&gt;/);
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls)),[['retry',['r1']]]);
  assert.doesNotMatch(result.paused,/data-do="retry"/);
  assert.match(result.unbound,/data-settings="agents"/);
  assert.doesNotMatch(result.unbound,/data-do="retry"/);
});

function catalogFixture(){
  const data=state();
  data.agents.push({id:'codex',repoId:'r1'});
  data.categories=[
    {repoId:'r1',id:'old',name:'旧案由库',parentId:null},
    {repoId:'r1',id:'nested',name:'旧条目',parentId:'old'},
    {repoId:'r1',id:'empty',name:'空分类',parentId:null}
  ];
  data.skills.push(
    {repoId:'r1',id:'off',name:'旧案由',path:'/off',categoryId:'nested',codexStatus:'disabled',favorite:true,lastUsedAt:9},
    {repoId:'r1',id:'missing',name:'未识别',path:'/missing',categoryId:null,codexStatus:'missing'}
  );
  data.catalog={agentId:'codex',repoId:'r1',items:[{
    repoId:'r1',id:'case',name:'case-search',path:'/cache/v2/case',codexStatus:'enabled',source:'plugin',
    categoryId:null,pluginName:'类案检索',version:'1.1.1',searchAliases:'裁判规则',readOnly:true,favorite:true
  }]};
  return data;
}

test('menu, search and quick results share one active catalog without changing other agents',()=>{
  const data=catalogFixture();
  const library=createLibrary(data,'r1');
  const results=(category,query='')=>library.results({category,query,searchScope:'library'}).map(s=>s.id);
  assert.deepEqual(results('all'),['alpha','case']);
  assert.deepEqual(results('all','裁判规则'),['case']);
  assert.deepEqual(results('all','旧案由'),[]);
  assert.deepEqual(results('inactive','旧案由'),['off']);
  assert.deepEqual(results('inactive','类案检索'),[]);
  assert.deepEqual(results('none'),['alpha']);
  assert.deepEqual(results('favorites'),['case']);
  assert.deepEqual(results('recent'),[]);
  assert.deepEqual(library.results({category:'all',query:'',home:true}).map(s=>s.id),['case']);
  const menu=markup(library.menuState);
  assert.match(menu,/技能库<span class="menu-count">2</);
  assert.match(menu,/未启用<span class="menu-count">2</);
  assert.match(menu,/空分类/);
  assert.doesNotMatch(menu,/旧案由|case-search/);
  assert.doesNotMatch(markup(library.menuState,{quick:true}),/未启用/);
  data.categories.push({repoId:'r1',id:'user-folder',parentId:'old',name:'留空的子目录'});
  const visible=createLibrary(data,'r1').menuState.categories.map(c=>c.id);
  assert.deepEqual(visible,['old','empty','user-folder']);
  const switched=harness(`state=${JSON.stringify(data)};repoId='r1';quickHome=false;agentId='codex';
    const own=skills().map(s=>s.id);agentId='a';const other=skills().map(s=>s.id);
    repoId='r2';agentId='';({own,other,elsewhere:skills().map(s=>s.id)})`);
  assert.deepEqual([...switched.own],['alpha','case']);
  assert.deepEqual([...switched.other],['alpha','off','missing']);
  assert.deepEqual([...switched.elsewhere],['beta']);
});

test('copying managed and plugin skills writes one prompt, rejects unavailable items, and records only successful copies',async()=>{
  const data=catalogFixture();
  data.skills[0].displayName='个人别名';
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';
    const writes=[],usage=[],errors=[];
    copy=async text=>writes.push(text);action=async(method,args)=>method==='resolveCopy'?resolve(args[0],state):usage.push([method,args]);
    (async()=>{
      const run=async ids=>{try{await copyInvocations(ids.map(skillById))}catch(e){errors.push(e.message)}};
      await run(['case','alpha']);
      await run(['alpha','off']);await run(['missing']);await run(['unknown']);
      copy=async()=>{throw Error('无法复制')};
      await run(['alpha','case']);
      return {writes,usage,errors};
    })()`,'');
  assert.equal(result.writes.length,1);
  assert.match(result.writes[0],/「case-search」.*\/cache\/v2\/case\/SKILL.md.*「alpha」.*\/alpha\/SKILL.md/s);
  assert.doesNotMatch(result.writes[0],/个人别名/);
  assert.deepEqual(JSON.parse(JSON.stringify(result.usage)),[['recordUsage',[['case','alpha']]]]);
  assert.equal(result.errors.length,4);
  assert.equal(result.errors[3],'无法复制');
});

test('read-only results never enter bulk management; unrecognized entries retain a repair action',async()=>{
  const data=catalogFixture();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';render=()=>{};const calls=[];
    action=async(method,args)=>method==='resolveCopy'?resolve(args[0],state):calls.push([method,args]);refresh=async()=>{};toast=()=>{};copy=async t=>calls.push(t);
    (async()=>{
      await handlers.change({target:{id:'select-all',checked:true,dataset:{}}});
      const picked=[...checked];
      const row=skillRow(skillById('case'));
      selected='case';const plugin=details();
      await handlers.click({target:{closest:()=>({dataset:{do:'copy'}})}});
      await handlers.click({target:{closest:()=>({dataset:{favorite:'case'}})}});
      selected='off';const disabled=details();selected='missing';
      return {picked,row,plugin,disabled,missing:details(),calls};
    })()`,'');
  assert.deepEqual([...result.picked],['alpha']);
  assert.match(result.row,/data-check/);
  assert.doesNotMatch(result.row,/data-skill-menu|draggable="true"|data-do="review"/);
  assert.doesNotMatch(result.plugin,/data-do="(?:edit|move|review)"/);
  assert.match(result.plugin,/插件 · 类案检索 · 1.1.1/);
  assert.doesNotMatch(result.disabled,/data-do="(?:copy|edit|move|review)"/);
  assert.match(result.missing,/Codex 未识别/);
  assert.match(result.missing,/data-do="edit"/);
  assert.match(result.calls[0],/\/cache\/v2\/case\/SKILL.md/);
  assert.deepEqual(JSON.parse(JSON.stringify(result.calls.slice(1))),[['recordUsage',['case']],['updatePersonal',['case',{favorite:false}]]]);
});

test('a rescan flags unavailable selections and reports changes for the displayed repository',async()=>{
  const data=catalogFixture();
  const result=await harness(`state=${JSON.stringify(data)};repoId='r1';render=()=>{};syncNativePreferences=async()=>{};
    category='all';selected='alpha';checked.add(skillById('alpha'));let message;
    const next=JSON.parse(JSON.stringify(state));next.skills[0].codexStatus='disabled';
    const fetch=async()=>({ok:true,headers:{get:()=>'"tag"'},json:async()=>next});
    action=async()=>({summary:{available:80},summaryByRepo:{r1:{available:1,changes:[{id:'alpha',type:'disabled',repoId:'r1',name:'alpha'}]},r2:{available:30,changes:[{id:'beta',type:'added'}]}}});
    toast=value=>message=value;
    (async()=>{await scanLibrary();return {message:changeBanner(),selected,checked:checked.size,html:skillList()}})()`,'');
  assert.equal(result.selected,null);
  assert.equal(result.checked,1);
  assert.match(result.html,/1 项状态已变化/);
  assert.match(result.message,/1 项可用.*本次涉及 1 项/);
});

test('trash is searchable per repository, excluded from normal results, quick panel and management',()=>{
  const data=catalogFixture();
  data.trash=[
    {repoId:'r1',id:'old1',name:'旧合同',categoryId:'nested',deletedAt:100,originalPath:'/旧案由库/旧合同',favorite:true},
    {repoId:'r1',id:'old2',name:'旧合同2',categoryId:null,deletedAt:200},
    {repoId:'r2',id:'foreign',name:'旧合同3',deletedAt:300}
  ];
  const library=createLibrary(data,'r1');
  const list=category=>library.results({category,query:'旧合同',searchScope:'library'}).map(s=>s.id);
  assert.deepEqual(library.results({category:'trash',query:''}).map(s=>s.id),['old2','old1']);
  assert.deepEqual(list('trash'),['old1','old2']);
  for(const category of ['all','favorites','inactive'])assert.deepEqual(list(category),[]);
  assert.doesNotMatch(markup(library.menuState),/回收站|收藏|最近使用|工作流/);
  assert.doesNotMatch(markup(library.menuState,{quick:true}),/回收站/);
  const html=harness(`state=${JSON.stringify(data)};repoId='r1';category='trash';selected='old1';skillList()+details()`,'');
  assert.match(html,/恢复/);
  assert.match(html,/废纸篓/);
  assert.doesNotMatch(html,/data-(?:copy-skill|favorite|skill-menu)|draggable="true"|data-do="(?:edit|review|move|copy)"/);
});

test('batch deletion covers only filtered managed items, requires confirmation, and refreshes on purge failure',async()=>{
  const data=catalogFixture();
  data.catalog.items.push({repoId:'r1',id:'nested',name:'附属技能',path:'/alpha/vendor/tool',readOnly:true,codexStatus:'enabled'});
  data.trash=[{repoId:'r1',id:'gone',name:'已删',deletedAt:900}];
  const output=await harness(`state=${JSON.stringify(data)};repoId='r1';render=()=>{};
    let calls=[],confirmations=[],refreshed=0;
    action=async(method,args)=>{calls.push([method,args]);if(method==='purgeSkills')throw Error('部分失败');return {count:args[0].length}};
    refresh=async()=>{refreshed++};toast=()=>{};
    const host={set innerHTML(value){confirmations[confirmations.length-1]+=value}};
    document.querySelector=s=>s==='#dialog .selection-preview'?host:{open:false,focus(){},classList:{add(){}}};
    modal=(title,body,handler)=>{confirmations.push(title+body);dialogAction=handler};
    const click=dataset=>handlers.click({target:{closest:()=>({dataset})}});
    const choose=()=>handlers.change({target:{id:'select-all',checked:true,dataset:{}}});
    (async()=>{
      await choose();
      const active=skillList();
      await click({bin:'trashSkills'});
      const before=calls.length;
      await dialogAction();
      selectMenu('inactive');updateSearch('旧案由');await choose();
      const inactive=skillList();
      await click({bin:'trashSkills'});await dialogAction();
      selectMenu('trash');await click({bin:'restoreSkills',single:'gone'});await dialogAction();
      await choose();await click({bin:'purgeSkills'});
      try{await dialogAction()}catch{}
      return {active,inactive,confirmations,before,calls,refreshed};
    })()`,'');
  assert.match(output.active,/data-bin="trashSkills"/);
  assert.match(output.inactive,/data-bin="trashSkills"/);
  assert.doesNotMatch(output.inactive,/data-do="(?:review|batch-move)"/);
  assert.equal(output.before,0);
  assert.match(output.confirmations[0],/附属技能/);
  assert.match(output.confirmations[3],/废纸篓/);
  assert.deepEqual(JSON.parse(JSON.stringify(output.calls)),[
    ['trashSkills',[['alpha']]],['trashSkills',[['off']]],['restoreSkills',[['gone']]],['purgeSkills',[['gone']]]
  ]);
  assert.ok(output.refreshed>0);
});

test('matching names, personal names and abbreviations rank before purpose; ties are stable after refresh',()=>{
  const data=state();
  data.skills=[
    {id:'purpose',name:'工作',description:'合审',favorite:true,lastUsedAt:10},
    {id:'abbr',name:'合同审查'},
    {id:'prefix',name:'合审工具'},
    {id:'alias',name:'review',displayName:'合审',favorite:true,lastUsedAt:1},
    {id:'recent',name:'合审',lastUsedAt:9,useCount:2},
    {id:'used',name:'合审',lastUsedAt:9,useCount:3},
    {id:'z',name:'合审'},
    {id:'a',name:'合审'},
    {id:'d',name:'合审',codexStatus:'pending'}
  ].map(s=>({...s,repoId:'r1'}));
  data.catalog={repoId:'r1',items:[]};
  const list=()=>createLibrary(data,'r1','codex',true).results({category:'all',query:'合审'}).map(s=>s.id);
  const expected=['alias','used','recent','a','z','prefix','abbr','purpose'];
  assert.deepEqual(list(),expected);
  data.skills.reverse();
  assert.deepEqual(list(),expected);
  assert.ok(createLibrary(data,'r1').byId.has('d'));
  assert.ok(createLibrary(data,'r1','other',true).items.some(s=>s.id==='d'));
});

test('home always reserves recent non-favorites without duplicating a favorite',()=>{
  const data=state();
  data.skills=Array.from({length:20},(_,i)=>({id:''+i,repoId:'r1',name:'收藏'+i,favorite:true,lastUsedAt:i}));
  data.skills.push({id:'recent',repoId:'r1',name:'刚刚使用',lastUsedAt:99});
  const view=createLibrary(data,'r1');
  const home=view.results({category:'all',query:'',home:true});
  assert.equal(home.length,12);
  assert.equal(new Set(home.map(s=>s.id)).size,12);
  assert.equal(home[0].id,'recent');
  assert.equal(view.results({category:'favorites',query:''}).length,20);
});

test('unified scope keeps mixed selections and only permits cross-repo delete and restore within the group',async()=>{
  const data=state();data.unifiedRepoIds=['r1','r2'];
  const result=await harness(`state=${JSON.stringify(data)};repoId='unified';render=()=>{};
    const submit={},host={},toggle={};
    document.querySelector=s=>s==='#dialog .selection-preview'?host:s==='#submit'?submit:toggle;
    checked.update(skills(),true);updateSearch('alpha');
    const run=operation=>{
      const preview=selectionPreview([...checked],operation);
      preview.mount();
      const blocked=submit.disabled;
      toggle.checked=true;toggle.onchange();
      return [blocked,preview.confirm().ids];
    };
    const move=run('move'),review=run('review'),trash=run('trashSkills');
    const picked=[...checked];
    selectMenu('trash');const trashSize=checked.size;selectMenu('all');const back=[...checked];
    browse('r1');
    ({move,review,trash,picked,empty:trashSize,back,reset:checked.size})`,'');
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{
    move:[true,['alpha']],review:[true,['alpha']],trash:[false,['alpha']],
    picked:['alpha','beta'],empty:0,back:['alpha','beta'],reset:0
  });
});

test('scan summaries count one skill once and retain the old location after removal',()=>{
  const data=state();
  const removed={repoId:'r1',id:'lost',type:'removed',name:'旧技能',path:'/old/skill',reason:'已移除'};
  const report=scanResults.scanReport({r1:{available:3,changes:[removed,removed]},r2:{available:99,changes:[]}},['r1']);
  assert.equal(report.rows.length,1);
  assert.match(report.text,/3 项可用.*1 项/);
  const html=scanResults.changesMarkup(report,data,createLibrary(data,'r1'),String);
  assert.match(html,/旧技能.*移除/);
  assert.match(html,/data-copy-path="\/old\/skill"/);
  assert.doesNotMatch(html,/Two/);
});
