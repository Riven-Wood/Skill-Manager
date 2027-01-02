import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const engine=process.argv[2]||'webkit';
const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-integration-')));
let server,browser,page,block=false,failAudit=false,aborted=false;
const calls=[];
async function runner({prompt,signal}){
  const {mode,goal,sources,plan}=JSON.parse(prompt.split('\n').at(-1));
  assert.equal(sources.length,2);
  assert(!prompt.includes('未选择的正文'));
  assert(!prompt.includes('机密资料'));
  calls.push(plan?'audit':mode);
  if(block)return new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Error('取消'))},{once:true}));
  if(plan)return {data:{summary:'核对原文中的限制条件和交付要求。',passed:!failAudit,issues:failAudit?['缺失关键例外，请补充。']:[]}};
  const [a,b]=sources,step=(title,sourceIds,body)=>({title,sourceIds,purpose:'核对材料，交付'+title,condition:title==='核对'?'收到合同后':'',body});
  return {data:{mode,goal,name:'合同审核流程',summary:'先核对再交付，合并重复核对。',conflicts:['同一事项只检查一次。'],gaps:[],
    steps:mode==='deep'?[step('核对',[a.id,b.id],'核对事实。[要求](references/check.md)'),step('报告',[b.id],'整理结果并交付报告。')]:
    [step('核对',[b.id],''),step('报告',[a.id],'')]}};
}
try{
  server=await startServer({home,root:home+'/data',watch:false,runner,dispatch:true,inventory:null});
  const m=server.manager,repo=m.repo('default');
  m.updatePreferences({autoClassify:false,autoDiscover:false,textSize:'large'});
  for(const [section,name] of [['法律/合同实务','合同起草'],['法律/合同实务','合同审查'],['法律/证据','证据整理'],
    ['办公/文档','排版'],['软件开发','测试'],['学术研究','文献综述'],['项目协作','交付清单'],['其他','总结']]){
    const dir=path.join(repo.path,section,name);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(dir+'/SKILL.md','---\nname: '+name+'\ndescription: 按要求完成'+name+'\n---\n'+(name.startsWith('合同')?'核对所需内容':'未选择的正文'));
    if(name==='合同起草'){
      fs.mkdirSync(dir+'/references');
      fs.writeFileSync(dir+'/references/check.md','机密资料');
    }
  }
  m.scan();m.connectAgent('codex',{sourceDirs:[home+'/agent']});
  const original=m.state.skills.map(s=>[s.id,s.hash,s.path]);
  browser=await playwright[engine].launch();
  page=await browser.newPage({viewport:{width:1110,height:790},colorScheme:engine==='webkit'?'light':'dark'});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.writes=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.writes.push(text)}})});
  const loc=s=>page.locator(s),click=s=>loc(s).first().click();
  const flow=op=>click('[data-flow="'+op+'"]'),wi=op=>click('[data-wi="'+op+'"]');
  const shot=async name=>{if(process.env.WF_CAPTURE)await page.screenshot({path:path.join(process.env.WF_CAPTURE,engine+'-'+name+'.png')})};
  const start=async mode=>{
    await flow('integrate');
    await loc('[name=mode][value='+mode+']').check();
    await wi('start');
  };
  await page.goto(server.url+'/#token='+server.token);
  await loc('.view-tabs').waitFor();
  assert.deepEqual(await loc('.view-tabs button').allTextContents(),['技能库','收藏','最近使用','工作流','技能审查']);
  assert.equal(await loc('.sidebar [data-menu-filter=favorites],.sidebar [data-menu-filter=recent],.sidebar [data-do=workflows],.sidebar [data-menu-filter=trash]').count(),0);
  await click('.favorite');
  await click('.view-tabs [data-menu-filter=favorites]');
  assert.equal(await loc('.skill-row').count(),1);
  assert.equal(await loc('[data-do=new-category]').count(),0);
  assert.equal(await loc('dialog[open]').count(),0);
  const favorite=await loc('.skill-title strong').first().innerText();
  await loc('#search').fill(favorite==='排版'?'测试':'排版');
  assert.equal(await loc('.skill-row').count(),0);
  await click('.view-tabs [data-menu-filter=recent]');
  assert.equal(await loc('.skill-row').count(),0);
  await click('[data-do=library]');
  await click('.row-copy');
  await page.waitForFunction(()=>window.writes.length===1);
  await page.evaluate(()=>window.writes.splice(0));
  await click('.view-tabs [data-menu-filter=recent]');
  await loc('.skill-row').first().waitFor();
  assert.equal(await loc('.skill-row').count(),1);
  assert.equal(await loc('dialog[open]').count(),0);
  await shot('recent');
  await click('[data-do=workflows]');await flow('new');
  await loc('[name=goal]').fill('审核合同并交付风险报告，保留专业判断依据。');
  const nativeClose=page.evaluate(()=>window.requestEditorClose());
  await flow('stay');
  assert.equal(await nativeClose,false);
  await click('.view-tabs [data-menu-filter=favorites]');
  await flow('stay');
  assert((await loc('[name=goal]').inputValue()).includes('风险报告'));
  await page.setViewportSize({width:850,height:570});
  const roots=loc('.wf-category-roots button');
  assert.ok(await roots.first().evaluate(b=>b.parentElement.scrollWidth>b.parentElement.clientWidth));
  await roots.last().focus();
  for(let i=await roots.count()-2;i>=0;i--){
    await page.keyboard.press(engine==='webkit'?'Shift+Alt+Tab':'Shift+Tab');
    assert.ok(await roots.nth(i).evaluate(button=>{
      const row=button.parentElement.getBoundingClientRect(),rect=button.getBoundingClientRect();
      return button===document.activeElement&&rect.left>=row.left-1&&rect.right<=row.right+1;
    }),'键盘焦点所在的分类应完整显示');
  }
  await page.setViewportSize({width:1110,height:790});
  await click('.wf-category-roots button[aria-label=法律]');
  assert.equal(await loc('.wf-results button').count(),3);
  await click('.wf-category-children button[aria-label=合同实务]');
  assert.equal(await loc('.wf-results button').count(),2);
  await loc('.wf-detail [type=search]').fill('起草');
  assert.equal(await loc('.wf-results button').count(),1);
  await click('.wf-results button');
  await click('.wf-add');
  assert.equal(await loc('.wf-results button').count(),2);
  assert.equal(await loc('.wf-results button:enabled').count(),1);
  await shot('categories');
  await click('.wf-results button:enabled');
  await flow('integrate');
  assert.deepEqual(calls,[]);
  assert.equal(await loc('dialog[open]').count(),0);
  await shot('choice');
  await wi('close');
  await start('shallow');
  await wi('accept');
  await loc('[data-wi=accept]').waitFor({state:'detached'});
  assert.deepEqual(calls,['shallow']);
  assert.equal(await loc('.wf-order b').first().innerText(),'合同审查');
  assert.equal(m.state.workflows?.length||0,0);
  block=true;
  await start('deep');
  await page.waitForFunction(()=>document.querySelector('.wi-panel h2')?.textContent.includes('正在'));
  for(let i=0;i<100&&calls.length<2;i++)await new Promise(r=>setTimeout(r,20));
  await wi('close');
  await loc('.wi-panel').waitFor({state:'detached'});
  assert(aborted);
  block=false;failAudit=true;
  await start('deep');
  await loc('.wi-audit').waitFor();
  assert(await loc('[data-wi=accept]').isDisabled());
  assert.match(await loc('.wi-audit').innerText(),/缺失关键例外/);
  await wi('close');
  failAudit=false;
  await start('deep');
  await loc('.wi-audit').waitFor();
  await shot('deep');
  assert.equal(await loc('.wi-plan > li').count(),2);
  assert.equal(m.state.workflows?.length||0,0);
  await loc('[name=packageName]').fill('合同审核独立包');
  await wi('accept');
  await loc('article[data-flow-id]').waitFor();
  assert.deepEqual(calls,['shallow','deep','deep','audit','deep','audit']);
  const [record]=m.state.workflows;
  assert.equal(record.mode,'deep');
  assert.equal(record.name,'合同审核独立包');
  assert.equal(fs.readFileSync(record.path+'/modules/01/references/check.md','utf8'),'机密资料');
  assert.deepEqual(m.state.skills.map(s=>[s.id,s.hash,s.path]),original);
  await flow('read');
  await loc('.wi-extra').waitFor();
  assert.match(await loc('.flow-manual').first().textContent(),/modules\/01\/SKILL.md/);
  await flow('back');
  await flow('copy');
  await page.waitForFunction(()=>window.writes.length===1);
  const text=await page.evaluate(()=>window.writes[0]);
  assert(text.includes(record.path+'/SKILL.md')&&!text.includes('modules/'));
  await flow('rebuild');assert.equal(await loc('.wf-order b').count(),2);
  await flow('back');
  await flow('remove');await flow('confirm');
  await loc('[data-flow=new]').waitFor();
  assert.equal(m.state.workflows.length,0);
  await flow('new');
  await loc('[name=goal]').fill('切换页面测试');
  await click('[data-page=settings]');await flow('discard');
  await click('[data-settings=trash]');await click('[data-page=skills]');
  await loc('.workflow-page [data-flow=new]').waitFor();
  assert.equal(await loc('dialog[open]').count(),0);
  assert.deepEqual(errors,[]);
  console.log(engine,'categories, simulated shallow/deep generation, cancellation, audit refusal, package and copy passed');
}catch(e){
  if(page)console.error((await page.locator('dialog[open]').allInnerTexts()).join(' ').slice(-490));
  throw e;
}finally{
  await browser?.close();await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
