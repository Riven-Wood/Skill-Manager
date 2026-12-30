import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const engine=process.argv[2]||'webkit';
const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const {syncCatalog}=await import(new URL('src/skill-catalog.mjs',project));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-index-ui-')));
let browser,server,page;
const errors=[];
try{
  const inventory={skills:[],errors:[]};
  let offline=false,disabled=false;
  server=await startServer({home,root:path.join(home,'store'),inventory:async()=>{
    if(offline)throw Error('测试清单不可用');
    const entries=(server.manager.state.domainEntries??[]).map(e=>({name:e.name,path:path.join(e.target,'SKILL.md'),
      description:e.condition,scope:'user',enabled:!disabled}));
    return {...inventory,skills:[...inventory.skills,...entries]};
  },watch:false,dispatch:false});
  const m=server.manager,repo=m.repo('default');
  m.updatePreferences({autoClassify:false,autoDiscover:false,textSize:'large'});
  const samples=[
    ['法律实务/合同','起草合同','根据交易安排起草合同初稿。'],
    ['法律实务/合同','合同审查','核对合同的权利义务和违约责任。'],
    ['法学研究/检索','资料查找','查找争议焦点对应的规范与资料。'],
    ['文档处理','格式检查','核对文档标题层级与版式。'],
    ['文档处理','旧版排版','已停止使用的技能。']
  ];
  for(const [category,name,description] of samples){
    const dir=path.join(repo.path,category,name);
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'SKILL.md');
    fs.writeFileSync(file,'---\nname: '+name+'\ndescription: '+description+'\n---\n未公开的技能正文');
    inventory.skills.push({name,description,path:file,scope:'user',enabled:name!=='旧版排版'});
  }
  m.scan();
  m.connectAgent('codex',{sourceDirs:[path.join(home,'.codex','skills')],name:'Codex'});
  syncCatalog(m,repo.id,inventory);
  const find=name=>m.state.skills.find(s=>s.name===name);
  const current=find('合同审查'),related=find('资料查找');
  const before=m.snapshot();
  const url=server.url+'/#token='+server.token;
  browser=await playwright[engine].launch();
  page=await browser.newPage({viewport:{width:1190,height:785},colorScheme:engine==='webkit'?'light':'dark'});
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.writes=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      if(window.refused)throw Error('没有剪贴板权限');
      window.writes.push(text);
    }}});
  });
  const field=s=>page.locator(s),click=s=>field(s).click();
  const shot=async name=>{
    if(process.env.INDEX_CAPTURE)await page.screenshot({path:path.join(process.env.INDEX_CAPTURE,engine+'-'+name+'.png')});
  };
  const status=fragment=>page.waitForFunction(value=>document.querySelector('#si-status')?.innerText.includes(value),fragment);
  const open=async()=>{
    await click('.toolbar [data-do=skill-index]');
    await field('#si-text').waitFor();
  };
  const select=async id=>{await click('#si-rules');await click('[data-si-skill="'+id+'"]')};
  const fits=async()=>assert.ok(await field('#skillIndexDialog').evaluate(dialog=>
    [dialog,...dialog.querySelectorAll('header,nav,footer,#si-body,.si-pane,.si-rail')].every(el=>el.scrollWidth<=el.clientWidth+2)));
  await page.goto(url);
  await field('#search').fill('合同');
  await click('[data-check="'+current.id+'"]');
  await open();
  assert.equal(await field('#si-agent').inputValue(),'codex');
  assert.match(await field('#si-summary').innerText(),/4 个技能/);
  assert.doesNotMatch(await field('#si-text').innerText(),/合同审查|未公开的技能正文/);
  assert.ok(!fs.existsSync(path.join(m.root,'indexes')));
  await fits();
  await shot('overview');
  await click('#si-raw');
  const initialText=await field('#si-source').textContent();
  assert.match(initialText,/技能总索引/);
  assert.doesNotMatch(initialText,/合同审查|未公开的技能正文/);
  await click('#si-raw');
  await field('[data-si-open]').filter({hasText:'法律实务'}).click();
  assert.equal(await field('.si-entry').count(),2);
  await click('[data-si-edit="'+current.id+'"]');
  assert.ok(await field('#si-when').isVisible());
  await click('#si-issues');
  assert.match(await field('#si-body').innerText(),/旧版排版/);
  await select(current.id);
  await field('#si-when').fill('用户已提供文本，需要审查现有合同。');
  await field('#si-avoid').fill('只要求拟定全新合同。');
  await click('#si-add-link');
  await field('[data-si-type]').selectOption('required');
  await field('[data-si-target]').selectOption(related.id);
  await field('[data-si-condition]').fill('先核实涉及的规范。');
  assert.ok(await field('#si-copy').isDisabled());
  await shot('rules');
  await click('#si-add-domain');
  await field('#si-name').fill('合同复核');
  await field('#si-condition').fill('交付前复查起草成果。');
  await click('#si-preview');
  await field('#si-text:visible').waitFor();
  assert.match(await field('#si-text').textContent(),/先核实涉及的规范/);
  await shot('manual');
  await click('#si-raw');
  const manual=await field('#si-source').textContent();
  assert.match(manual,/先核实涉及的规范/);
  assert.ok(manual.includes(current.path+'/SKILL.md'));
  await click('#si-raw');
  assert.ok(!fs.existsSync(path.join(m.root,'indexes')));
  await page.evaluate(()=>{window.closeAttempt=window.requestEditorClose()});
  await click('#si-keep');
  assert.equal(await page.evaluate(()=>window.closeAttempt),false);
  await click('#si-save');
  await field('#si-copy:enabled').waitFor();
  await click('#si-copy');
  await page.waitForFunction(()=>window.writes.length===1);
  const guide=await page.evaluate(()=>window.writes[0]);
  const file=guide.split('\n').find(line=>line.endsWith('总索引.md'));
  assert.ok(file&&fs.existsSync(file));
  assert.doesNotMatch(guide,/未公开的技能正文|合同审查/);
  const overview=fs.readFileSync(file,'utf8');
  assert.match(overview,/合同复核/);
  const links=[...overview.matchAll(/\]\(\.\/([^()]+\.md)\)/g)];
  assert.equal(links.length,4);
  for(const [line,name] of links){
    const text=fs.readFileSync(path.join(path.dirname(file),name),'utf8');
    assert.doesNotMatch(text,/未公开的技能正文|旧版排版/);
    if(overview.split('\n').find(s=>s.includes(line)).includes('合同复核'))assert.equal(text,manual);
  }
  assert.deepEqual(m.state.refs,before.refs);
  assert.deepEqual(m.state.skills,before.skills);
  await click('#si-entries');
  const domain=name=>field('[data-si-entry-domain]').filter({hasText:name});
  await domain('法律实务').click();
  assert.ok(await field('#si-entry-preview').isDisabled());
  await click('#si-entry-edit');
  assert.ok(await field('#si-condition').evaluate(el=>el===document.activeElement));
  await click('#si-entries');
  await domain('合同复核').click();
  await click('#si-entry-preview');
  await field('#si-confirm[open]').waitFor();
  assert.match(await field('#si-entry-plan').innerText(),/\.codex\/skills\/sm-domain-/);
  await shot('entry-plan');
  await click('#si-keep');
  assert.equal(m.state.domainEntries?.length??0,0);
  await click('#si-entry-preview');
  await click('#si-discard');
  await field('#si-entry-status').filter({hasText:'可使用'}).waitFor();
  const installed=m.state.domainEntries[0];
  assert.equal(fs.realpathSync(installed.path),installed.target);
  await fits();
  await shot('entry-ready');
  disabled=true;
  await click('#si-entry-refresh');
  await field('#si-entry-status').filter({hasText:'已停用'}).waitFor();
  await click('#si-close');
  await page.setViewportSize({width:850,height:570});
  offline=true;
  await click('.toolbar [data-do=skill-index]');
  await status('测试清单不可用');
  await click('#si-entries');
  await field('#si-entry-status').filter({hasText:'待核对'}).waitFor();
  await fits();
  await shot('entry-offline');
  await click('#si-entry-preview');
  await field('#si-confirm[open]').waitFor();
  await click('#si-discard');
  await status('已撤下');
  assert.ok(!fs.existsSync(installed.path));
  assert.deepEqual(m.state.domainEntries,[]);
  offline=false;
  disabled=false;
  await click('#si-close');
  assert.equal(await field('#search').inputValue(),'合同');
  assert.ok(await field('[data-check="'+current.id+'"]').isChecked());
  await open();
  await fits();
  await select(current.id);
  assert.match(await field('#si-when').inputValue(),/已提供文本/);
  assert.equal(await field('[data-si-type]').inputValue(),'required');
  await fits();
  await shot('small');
  await field('#si-when').fill('本次未保存的限制');
  m.updatePersonal(current.id,{displayName:'合同审查新名称'});
  await click('#si-save');
  await status('变化');
  assert.equal(await field('#si-when').inputValue(),'本次未保存的限制');
  await click('#si-preview');
  await status('最新清单');
  assert.match(await field('#si-text').textContent(),/本次未保存的限制/);
  assert.match(await field('#si-text').textContent(),/合同审查新名称/);
  assert.ok(await field('#si-copy').isDisabled());
  await page.keyboard.press('Escape');
  await click('#si-discard');
  await field('#skillIndexDialog').waitFor({state:'detached'});
  await open();
  await page.evaluate(()=>{window.refused=true});
  await click('#si-copy');
  await status('复制失败');
  assert.equal(await page.evaluate(()=>window.writes.length),1);
  await page.evaluate(()=>{window.refused=false});
  await click('#si-copy');
  await page.waitForFunction(()=>window.writes.length===2);
  await click('#si-close');
  const other=m.createRepo('第二个仓库');
  m.setUnifiedRepos([repo.id,other.id]);
  await page.reload();
  await click('.toolbar [data-do=skill-index]');
  await field('#si-repo').waitFor();
  assert.equal(await field('#si-repo').inputValue(),'');
  assert.ok(await field('#si-copy').isDisabled());
  await field('#si-repo').selectOption(other.id);
  await field('#si-text').waitFor();
  assert.doesNotMatch(await field('#si-text').innerText(),/合同复核|法律实务/);
  assert.ok(await field('#si-copy').isDisabled());
  await field('#si-repo').selectOption(repo.id);
  await field('#si-copy:enabled').waitFor();
  assert.match(await field('#si-text').innerText(),/合同复核/);
  assert.deepEqual(errors,[]);
  console.log(engine,'索引范围、编辑、手册、入口发布与离线撤下、未保存保护、复制与冲突恢复通过');
}catch(error){
  if(page){
    console.log(errors,await page.locator('#si-status').allTextContents());
    if(process.env.INDEX_CAPTURE)await page.screenshot({path:path.join(process.env.INDEX_CAPTURE,engine+'-error.png')});
  }
  throw error;
}finally{
  await browser?.close();
  await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
