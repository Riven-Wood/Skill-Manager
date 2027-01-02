import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const browserName=process.argv[2]||'webkit';
const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-history-ui-')));
let server,browser;
try{
  server=await startServer({home,root:path.join(home,'data'),watch:false,dispatch:false});
  const m=server.manager;
  m.updatePreferences({autoClassify:false,autoDiscover:false,textSize:'large'});
  const dir=path.join(m.repo('default').path,'sample');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: sample\ndescription: 详情\n---\n正文');
  m.scan();
  const {id,name}=m.state.skills[0];
  const put=m.db.prepare('INSERT INTO reviews VALUES (?,?,?,?)');
  const oldTask='验证'.repeat(8000);
  for(let i=0;i<31;i++){
    const record={id:'test'+i,repoId:'default',phase:'review',mode:'deep',task:i===30?oldTask:'任务'+i,
      createdAt:Date.now(),targets:[{id,name}],automation:{name:'Codex',status:'running'}};
    put.run(record.id,'default',JSON.stringify(record),JSON.stringify({...record,targets:[{id,name,path:dir}],rubric:'评分'}));
  }
  browser=await playwright[browserName].launch();
  const page=await browser.newPage({viewport:{width:850,height:600}});
  const errors=[],responses=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',async response=>{
    const request=response.request();
    if(request.method()==='POST'&&request.postDataJSON().method==='review'&&request.postDataJSON().args[0].op==='list'){
      responses.push((await response.json()).result);
    }
  });
  page.setDefaultTimeout(7000);
  await page.goto(server.url+'/#token='+server.token);
  const click=selector=>page.locator(selector).click();
  assert.equal(await page.locator('[data-do=review-history]').count(),0);
  await click('[data-page=settings]');
  await click('[data-do=review-history]');
  const row=page.locator('[data-id="test30"]');
  await row.waitFor();
  assert.equal(await page.locator('.review-row').count(),30);
  assert.equal((await row.locator('span span').textContent()).length,120);
  await click('[data-review=next]');
  await page.locator('[data-id="test0"]').waitFor();
  assert.equal(await page.locator('.review-row').count(),1);
  await click('[data-review=previous]');
  await row.click();
  await click('.review-criteria summary');
  assert.equal(await page.locator('.review-criteria .review-text').first().textContent(),oldTask);
  await click('[data-review=history]');
  await row.waitFor();
  await row.focus();
  const element=await row.elementHandle();
  m.db.prepare(`UPDATE reviews SET summary=json_set(summary,'$.automation.status','paused'),
    data=json_set(data,'$.automation.status','paused','$.automation.error','原范围已变化') WHERE id='test30'`).run();
  await page.locator('[data-id="test30"][data-status=paused]').waitFor();
  assert.ok(await element.evaluate(n=>n.isConnected&&n===document.activeElement));
  assert.deepEqual(responses.at(-1).items.map(item=>item.id),['test30']);
  const before=responses.length;
  // Simulate the document visibility signal delivered by a hidden WKWebView.
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:true}));
  await page.waitForTimeout(2700);
  assert.equal(responses.length,before);
  await page.evaluate(()=>{delete document.hidden});
  await click('[data-review=close]');
  await page.waitForTimeout(2700);
  assert.equal(responses.length,before);
  await click('[data-do=review-history]');
  await row.click();
  await click('[data-review=reselect]');
  await page.locator('.review-page[data-phase=setup]').waitFor();
  assert.match(await page.locator('.review-list').innerText(),/sample/);
  assert.equal(await page.locator('[data-target]:checked').count(),1);
  const templates=Promise.withResolvers(),record=Promise.withResolvers();
  await page.route('**/api/action',async route=>{
    const {method,args}=route.request().postDataJSON();
    const op=method==='review'&&args[0].op;
    if(op==='templates')templates.resolve(route);
    else if(op==='get'&&!args[0].known)record.resolve(route);
    else await route.continue();
  });
  await click('[data-review=deep]');
  const task=page.locator('.review-draft [name=task]');
  await task.fill('尚未保存的验证任务');
  await click('[data-review=history]');
  await row.waitFor();
  await (await templates.promise).fulfill({json:{result:[{id:'T',name:'迟到的模板',task:'旧任务',rubric:'旧规则'}]}});
  await row.click();
  const pending=await record.promise;
  await page.keyboard.press('Escape');
  await task.waitFor();
  await page.locator('.review-template').filter({hasText:'迟到的模板'}).waitFor();
  const late=page.waitForResponse(response=>response.request().postData()===pending.request().postData());
  await pending.continue();
  await (await late).finished();
  await task.press('Escape');
  await page.locator('.review-confirm').waitFor();
  await click('[data-review=back]');
  assert.equal(await task.inputValue(),'尚未保存的验证任务');
  await click('[data-review=close]');
  await click('[data-review=confirm]');
  await page.locator('.review-page').waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  console.log(browserName,'历史列表 31 条，旧任务 16000 字，增量返回 1 条，焦点保留，模拟隐藏与关闭后无轮询。迟到的模板正常显示，迟到的记录未替换编辑稿。');
}finally{
  await browser?.close();
  await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
