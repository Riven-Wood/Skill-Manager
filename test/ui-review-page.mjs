import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const engine=process.argv[2]||'webkit';
const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-review-page-')));
const samples=[
  ['合同起草','根据交易安排拟定条款，生成合同初稿'],
  ['合同审查','审查履约风险，提出具体的条款修改意见'],
  ['案例检索','检索裁判文书，核对案号、裁判要点与来源'],
  ['证据整理','按证明目的编排证据，生成证据目录'],
  ['文书排版','统一文书的字体、段落和页码格式'],
  ['法规检索','查找法律条文，核对公布时间及效力状态'],
  ['法律分析','梳理争议焦点、法律依据和论证过程']
];
let server,browser;
const errors=[],requests=[],processed=[];
async function runner({prompt,schema}){
  const input=JSON.parse(prompt.split('\n').at(-1));
  if(schema.properties.findings){
    processed.push(...input.skills.map(s=>s.id));
    return {data:{summary:'已逐个检查。',findings:[]}};
  }
  if(schema.properties.groups){
    const kinds=schema.properties.groups.items.properties.kind.enum;
    if(!kinds.includes('suite')||kinds.includes('merge')){
      assert.deepEqual(kinds,requests.at(-1).structureIntent==='split'?['split']:['merge','suite']);
      assert.equal(input.skills.length,7);
      return {data:{summary:'已分析全库。',groups:[]}};
    }
    assert.deepEqual(kinds,['suite']);
    assert.equal(input.skills.length,2);
    return {data:{summary:'这两项技能分工明确。',groups:[{kind:'suite',sourceIds:input.skills.map(s=>s.id),reason:'共同处理合同文本。'}]}};
  }
  assert.ok(schema.properties.suiteName);
  return {data:{suiteName:'合同服务',reason:'起草技能拟定合同，审查技能检查条款。可分别调用，也可在起草完成后审查。'}};
}
try{
  server=await startServer({home,root:path.join(home,'data'),watch:false,runner,inventory:null});
  const m=server.manager;
  m.updatePreferences({autoClassify:false,autoDiscover:false});
  for(const [name,description] of samples){
    const dir=path.join(m.repo('default').path,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: '+description+'\n---\n'+description);
  }
  m.scan();
  m.connectAgent('codex',{sourceDirs:[path.join(home,'agent')]});
  browser=await playwright[engine].launch();
  const page=await browser.newPage({viewport:{width:1180,height:790},reducedMotion:'reduce'});
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    if(r.method()!=='POST')return;
    const data=r.postDataJSON();
    if(data.method==='review'&&data.args[0].op==='create')requests.push(data.args[0]);
  });
  const op=name=>page.locator('[data-review="'+name+'"]');
  const click=name=>op(name).click();
  const returnFromSettings=async(phase='setup',rescan=false)=>{
    await page.locator('[data-page=settings]').click();
    await page.locator('.settings-content').waitFor();
    if(rescan){
      await page.locator('[data-settings=jobs]').click();
      await page.locator('.section-heading [data-do=scan]').click();
      await page.locator('.section-heading [data-do=scan]:enabled').waitFor();
    }
    await page.keyboard.press('Escape');
    await page.locator('.review-page[data-phase='+phase+']').waitFor();
  };
  const shot=async name=>{
    if(process.env.REVIEW_SHOTS)await page.screenshot({path:path.join(process.env.REVIEW_SHOTS,name+'.png')});
  };
  await page.goto(server.url+'/#token='+server.token);
  const initial=m.state.skills.find(s=>s.name==='法律分析').id;
  const other=m.state.skills.find(s=>s.name==='证据整理').id;
  const query=page.locator('.review-search');
  await page.locator('[data-check="'+initial+'"]').check();
  await page.locator('.view-tabs [data-do=review]').click();
  await click('clear');
  await query.fill('证据整理');
  await click('pickAll');
  await click('deep');
  await returnFromSettings();
  assert.equal(await query.inputValue(),'证据整理');
  assert.equal(await op('deep').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('[data-target]:checked').getAttribute('data-target'),other);
  assert.match(await page.locator('.review-cost summary').textContent(),/请选择或填写验证任务/);
  assert.ok(await op('create').isDisabled());
  await click('onlyPicked');
  await query.fill('整理');
  await returnFromSettings();
  assert.equal(await op('onlyPicked').getAttribute('aria-pressed'),'true');
  assert.equal(await query.inputValue(),'整理');
  await click('onlyPicked');
  assert.equal(await query.inputValue(),'证据整理');
  await click('clear');
  await returnFromSettings();
  assert.equal(await page.locator('.review-count').innerText(),'已选 0 项');
  assert.equal(requests.length,0);
  await click('close');
  await page.locator('[data-check="'+initial+'"]').uncheck();
  await page.locator('.view-tabs [data-do=review]').click();
  assert.deepEqual(await page.locator('.view-tabs button').allInnerTexts(),['技能库','收藏','最近使用','工作流','技能审查']);
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.ok(await op('create').isDisabled());
  await shot('optimize');
  await query.fill('不存在的技能');
  await query.press('Escape');
  assert.ok(await query.isVisible(),'清空搜索时不应离开审查页');
  assert.equal(await query.inputValue(),'');
  await query.fill('合同');
  await query.press('ArrowDown');
  assert.equal(await page.locator('[data-target]:focus').count(),1);
  await page.keyboard.press('Meta+f');
  assert.ok(await query.evaluate(field=>field===document.activeElement&&field.selectionStart===0&&field.selectionEnd===field.value.length),
    '审查时用 ⌘F 返回搜索框并选中原词');
  await query.press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await query.fill('文书排版');
  assert.match(await page.locator('.review-summary').innerText(),/2 项不在搜索结果中/);
  await click('onlyPicked');
  assert.equal(await page.locator('[data-target]').count(),2);
  await page.locator('[data-target]').first().press('Space');
  assert.equal(await page.locator('[data-target]:focus').count(),1);
  await click('onlyPicked');
  assert.equal(await query.inputValue(),'文书排版');
  await click('clear');
  await query.fill('无匹配项');
  await click('clearSearch');
  assert.equal(await page.locator('[data-target]').count(),7);
  assert.ok(await query.evaluate(el=>el===document.activeElement));
  await page.locator('.review-search').fill('合同');
  await page.locator('[data-target]').first().check();
  await click('integrate');
  assert.ok(await op('create').isDisabled());
  await click('pickAll');
  assert.ok(await op('create').isEnabled());
  const firstPick=page.locator('[data-target]').first();
  const pickOrder=await page.locator('[data-target]:checked').evaluateAll(inputs=>inputs.map(input=>input.dataset.target).reverse());
  await firstPick.uncheck();
  await firstPick.check();
  const whole=key=>page.locator('[data-review=whole][data-purpose='+key+']').click();
  assert.equal(await op('whole').count(),3);
  await click('merge');
  await whole('integrate');
  assert.equal(await op('auto').getAttribute('aria-pressed'),'true');
  await shot('whole-integrate');
  await whole('split');
  assert.equal(await op('split').getAttribute('aria-pressed'),'true');
  await whole('optimize');
  await returnFromSettings();
  assert.equal(await op('optimize').getAttribute('aria-pressed'),'true');
  await page.locator('.review-cost summary').filter({hasText:'预计分 1 批'}).waitFor();
  await shot('whole-optimize');
  assert.match(await page.locator('.review-count').textContent(),/7/);
  await click('custom');
  await click('split');
  assert.equal(await page.locator('[data-target]:checked').count(),2);
  await click('integrate');
  await click('suite');
  await page.locator('.review-search').fill('');
  await shot('suite');
  await click('history');
  await page.locator('[data-review=resume]').waitFor();
  await returnFromSettings('history');
  await click('resume');
  assert.equal(await op('suite').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('[data-target]:checked').count(),2);
  await page.locator('.review-search').fill('合同起草');
  await click('onlyPicked');
  assert.equal(await page.locator('[data-target]').count(),2);
  await click('onlyPicked');
  await page.setViewportSize({width:850,height:570});
  await shot('small');
  assert.equal(requests.length,0);
  await click('create');
  await page.locator('.structure-plan').waitFor();
  assert.equal(requests[0].structureIntent,'suite');
  assert.equal(requests[0].wholeLibrary,false);
  assert.deepEqual(requests[0].skillIds,pickOrder);
  await page.locator('[data-plan]').check();
  await returnFromSettings('ready');
  assert.ok(await page.locator('[data-plan]').isChecked());
  await click('apply');
  await page.locator('.review-confirm').waitFor();
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.match(await page.locator('.review-confirm').textContent(),/2 个技能将移入套件目录/);
  assert.doesNotMatch(await page.locator('.review-confirm').textContent(),/移入.*回收站/);
  assert.ok(!m.state.skills.some(s=>s.suite));
  await click('confirm');
  await page.locator('.review-page[data-phase=applied]').waitFor();
  assert.doesNotMatch(await page.locator('.review-body .healthy').innerText(),/回收站/);
  assert.equal(m.state.skills.filter(s=>s.suite==='合同服务').length,2);
  await click('history');
  await page.locator('.review-row').filter({hasText:'整理为技能套件'}).click();
  await click('restore');
  await click('confirm');
  await page.locator('.review-page[data-phase=restored]').waitFor();
  assert.ok(!m.state.skills.some(s=>s.suite));
  for(const [key,intent] of [['integrate','auto'],['split','split']]){
    await click('new');
    await whole(key);
    await click('create');
    await page.locator('.review-page[data-phase=ready]').waitFor();
    assert.equal(requests.at(-1).structureIntent,intent);
    assert.equal(requests.at(-1).wholeLibrary,true);
    assert.equal(requests.at(-1).skillIds.length,7);
  }
  for(let i=0;i<48;i++){
    const name='sample-'+i;
    const dir=path.join(m.repo('default').path,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 分批测试\n---\n正文');
  }
  m.scan();
  await page.reload();
  await page.locator('.view-tabs [data-do=review]').click();
  await click('deep');
  const list=page.locator('.review-list');
  const body=page.locator('.review-body');
  await list.evaluate(node=>node.scrollTop=160);
  await body.evaluate(node=>node.scrollTop=90);
  await returnFromSettings();
  assert.equal(await list.evaluate(node=>node.scrollTop),160);
  assert.equal(await body.evaluate(node=>node.scrollTop),90);
  await page.locator('.review-search').fill('合同');
  await click('pickAll');
  await whole('optimize');
  await page.locator('.review-cost summary').filter({hasText:'预计分 2 批'}).waitFor();
  assert.equal(processed.length,0);
  await click('create');
  await page.locator('.review-page[data-phase=ready]').waitFor();
  assert.equal(requests.at(-1).mode,'regular');
  assert.equal(requests.at(-1).expectedBatches,2);
  assert.equal(requests.at(-1).wholeLibrary,true);
  assert.equal(processed.length,55);
  assert.equal(new Set(processed).size,55);
  assert.match(await page.locator('.review-calls').textContent(),/实际已提交 2 次.*第 2 批/s);
  let failRefresh=true;
  await page.route('**/api/action',route=>{
    const {method,args}=route.request().postDataJSON();
    if(failRefresh&&method==='review'&&args[0].op==='list'){
      failRefresh=false;
      return route.fulfill({status:400,json:{error:'模拟列表刷新失败'}});
    }
    return route.continue();
  });
  await click('delete');
  await click('confirm');
  await page.locator('.review-notice.error').filter({hasText:'已删除审查记录，但列表未更新'}).waitFor();
  assert.equal(await op('delete').count(),0);
  await click('history');
  await page.locator('.review-row').first().waitFor();
  assert.equal(await page.locator('.review-row').filter({hasText:'整库优化'}).count(),0);
  await click('new');
  await query.fill('合同');
  await click('pickAll');
  await click('integrate');
  await click('merge');
  fs.appendFileSync(path.join(m.repo('default').path,'合同起草','SKILL.md'),'\n版本变化');
  await returnFromSettings('setup',true);
  assert.match(await page.locator('.review-notice').textContent(),/原选技能.*重新选择/);
  assert.equal(await op('merge').getAttribute('aria-pressed'),'true');
  assert.ok(await op('create').isDisabled());
  assert.equal(await page.locator('.review-count').innerText(),'已选 0 项');
  await click('pickAll');
  await whole('split');
  const added=path.join(m.repo('default').path,'新增技能');
  fs.mkdirSync(added);
  fs.writeFileSync(path.join(added,'SKILL.md'),'---\nname: 新增技能\ndescription: 新增\n---\n新增');
  await returnFromSettings('setup',true);
  assert.match(await page.locator('.review-notice').textContent(),/整库.*重新选择/);
  assert.equal(await page.locator('.review-count').innerText(),'已选 0 项');
  assert.ok(await op('create').isDisabled());
  await whole('split');
  assert.equal(await page.locator('.review-count').innerText(),'整库 56 项');
  assert.equal(requests.length,4);
  assert.deepEqual(errors,[]);
  console.log(engine,'审查范围和方式、记录与勾选恢复，版本和整库变化后要求重选，三种整库分析、55 项分批优化及套件整理与恢复通过');
}finally{
  await browser?.close();
  await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
