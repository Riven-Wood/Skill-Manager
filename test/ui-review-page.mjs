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
  const shot=async name=>{
    if(process.env.REVIEW_SHOTS)await page.screenshot({path:path.join(process.env.REVIEW_SHOTS,name+'.png')});
  };
  await page.goto(server.url+'/#token='+server.token);
  await page.locator('.view-tabs [data-do=review]').click();
  assert.deepEqual(await page.locator('.view-tabs button').allInnerTexts(),['技能库','收藏','最近使用','工作流','技能审查']);
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.ok(await op('create').isDisabled());
  await shot('optimize');
  await page.locator('.review-search').fill('合同');
  await page.locator('[data-target]').first().check();
  await click('integrate');
  assert.ok(await op('create').isDisabled());
  await click('pickAll');
  assert.ok(await op('create').isEnabled());
  const whole=key=>page.locator('[data-review=whole][data-purpose='+key+']').click();
  assert.equal(await op('whole').count(),3);
  await click('merge');
  await whole('integrate');
  assert.equal(await op('auto').getAttribute('aria-pressed'),'true');
  await shot('whole-integrate');
  await whole('split');
  assert.equal(await op('split').getAttribute('aria-pressed'),'true');
  await whole('optimize');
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
  await page.locator('[data-plan]').check();
  await click('apply');
  await page.locator('.review-confirm').waitFor();
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.match(await page.locator('.review-confirm').textContent(),/2 个技能将移入套件目录/);
  assert.doesNotMatch(await page.locator('.review-confirm').textContent(),/移入.*回收站/);
  assert.ok(!m.state.skills.some(s=>s.suite));
  await click('confirm');
  await page.locator('.review-page[data-phase=applied]').waitFor();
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
  assert.deepEqual(errors,[]);
  console.log(engine,'三种整库智能分析、55 项分批优化、自选范围、套件整理与恢复通过');
}finally{
  await browser?.close();
  await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
