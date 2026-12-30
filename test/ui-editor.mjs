import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const body=value=>'---\nname: sample\ndescription: 技能说明\n---\n'+value;

async function run(engine){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-editor-ui-')));
  let server,browser;
  try{
    server=await startServer({home,root:path.join(home,'db'),watch:false,dispatch:false});
    const m=server.manager;
    m.updatePreferences({autoClassify:false,autoDiscover:false,textSize:'large'});
    const dir=path.join(m.repo('default').path,'sample'),file=path.join(dir,'SKILL.md');
    fs.mkdirSync(dir);fs.writeFileSync(file,body('初始正文'));
    m.scan();
    const errors=[];
    browser=await engine.launch();
    const context=await browser.newContext({viewport:{width:850,height:570},colorScheme:'dark'});
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(4500);
    await page.addInitScript(()=>{
      window.outputs=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.outputs.push(text)}});
    });
    const url=server.url+'/#token='+server.token;
    const editor=page.locator('#editor'),field=editor.locator('textarea');
    const button=name=>editor.locator('[data-edit="'+name+'"]');
    const click=name=>button(name).click();
    const pressEsc=()=>page.keyboard.press('Escape');
    const open=async()=>{
      await page.locator('[data-skill]').first().click();
      await page.locator('.detail [data-do=edit]').click();
      await field.waitFor();await page.waitForFunction(()=>document.querySelector('#editor textarea')?.readOnly===false);
    };
    const status=message=>page.waitForFunction(text=>document.querySelector('#editor [role=status]')?.textContent.includes(text),message);
    const closed=()=>editor.waitFor({state:'detached'});
    await page.goto(url);
    await page.evaluate(()=>{
      const locks=navigator.locks;
      const request=locks.request.bind(locks);
      // Keep WebKit's LockManager wrapper alive until the delayed request is released.
      const held=new Promise(done=>window.releaseFirstLock=()=>{
        delete locks.request;
        done();
      });
      locks.request=(...args)=>held.then(()=>request(...args));
    });
    await page.locator('[data-skill]').first().click();
    await page.locator('.detail [data-do=edit]').click();
    await field.waitFor();
    assert.equal(await field.evaluate(n=>n.readOnly),true);
    await pressEsc();
    await page.evaluate(()=>window.releaseFirstLock());
    await closed();
    await pressEsc();
    await page.locator('.detail').waitFor({state:'detached'});
    await open();
    await pressEsc();await closed();
    await open();
    await field.fill(body('临时输入'));
    await status('草稿已保存');
    await field.fill(body('初始正文'));
    await pressEsc();await closed();
    assert.equal(m.db.prepare('SELECT count(*) n FROM drafts').get().n,0);
    await open();
    await field.fill(body('临时本机修改'));
    await pressEsc();
    await button('keep').waitFor();
    await pressEsc();
    assert.equal(await field.inputValue(),body('临时本机修改'));
    assert.equal(await button('keep').isVisible(),false);
    const closeFromNative=()=>page.evaluate(()=>window.requestEditorClose());
    const closeRequest=closeFromNative();
    await click('keep');
    assert.equal(await closeRequest,true);
    await closed();
    assert.equal(fs.readFileSync(file,'utf8'),body('初始正文'));
    await open();
    assert.equal(await field.inputValue(),body('临时本机修改'));
    await field.fill(body('中断前已保存的修改'));
    await status('草稿已保存');
    const other=await page.context().newPage();
    other.setDefaultTimeout(4500);
    await other.goto(url);
    await other.locator('[data-skill]').first().click();
    await other.locator('.detail [data-do=edit]').click();
    await other.waitForFunction(()=>document.querySelector('#editor textarea')?.value.endsWith('初始正文'));
    await other.locator('#editor textarea').fill(body('另一窗口修改'));
    await other.keyboard.press('Escape');
    await other.locator('[data-edit=keep]').click();
    await other.locator('#editor').waitFor({state:'detached'});
    assert.equal(m.db.prepare('SELECT count(*) n FROM drafts').get().n,2);
    await other.close();
    await page.bringToFront();
    await page.goto('about:blank');
    await page.goto(url);await open();
    await page.waitForFunction(()=>document.querySelector('#editor textarea')?.value.endsWith('另一窗口修改'));
    await editor.locator('select').selectOption({index:2});
    await page.waitForFunction(()=>document.querySelector('#editor textarea').value.endsWith('中断前已保存的修改'));
    assert.equal(await field.inputValue(),body('中断前已保存的修改'));
    fs.writeFileSync(file,body('外部修改'));
    await click('save');
    await editor.locator('#compare').waitFor();
    const layout=await editor.evaluate(dialog=>{
      const message=dialog.querySelector('[role=status]');
      const save=dialog.querySelector('[data-edit=save]');
      return {height:message.clientHeight,required:message.scrollHeight,
        saveVisible:save.getBoundingClientRect().bottom<=dialog.getBoundingClientRect().bottom};
    });
    assert.ok(layout.height>=layout.required&&layout.saveVisible,
      '小窗口应完整显示冲突提示和保存按钮 '+JSON.stringify(layout));
    const versions=await editor.locator('pre').allTextContents();
    assert.match(versions[0],/初始正文/);assert.match(versions[1],/外部修改/);assert.match(versions[2],/中断前已保存的修改/);
    await click('copy');
    assert.deepEqual(await page.evaluate(()=>window.outputs),[body('中断前已保存的修改')]);
    await field.fill(body('合并第一次'));
    fs.writeFileSync(file,body('第二次外部修改'));
    await click('save');
    await editor.locator('pre').nth(1).getByText('第二次外部修改').waitFor();
    assert.equal(fs.readFileSync(file,'utf8'),body('第二次外部修改'));
    assert.equal(await field.inputValue(),body('合并第一次'));
    await field.fill(body('最终合并'));
    await click('save');await closed();
    assert.equal(fs.readFileSync(file,'utf8'),body('最终合并'));
    await open();
    await page.waitForFunction(()=>document.querySelector('#editor textarea')?.value.endsWith('另一窗口修改'));
    await field.fill('放弃这次修改');
    await click('close');await click('discard');await closed();
    await open();
    assert.equal(await field.inputValue(),body('最终合并'));
    const cancel=closeFromNative();
    assert.equal(await cancel,true);
    await closed();
    await open();
    await field.fill(body('试用磁盘版本'));
    fs.writeFileSync(file,body('磁盘获选'));
    await click('save');await click('adopt');await click('discard');
    await page.waitForFunction(()=>document.querySelector('#editor textarea').value.endsWith('磁盘获选'));
    await field.fill('草稿写入失败仍可复制');
    await page.route('**/api/action',route=>route.request().postDataJSON().method==='saveDraft'
      ?route.fulfill({status:400,json:{error:'模拟磁盘空间不足'}}):route.continue());
    const refused=closeFromNative();
    await click('keep');assert.equal(await refused,false);
    await status('模拟磁盘空间不足');
    await click('copy');
    assert.equal(await page.evaluate(()=>window.outputs.at(-1)),'草稿写入失败仍可复制');
    assert.equal(fs.readFileSync(file,'utf8'),body('磁盘获选'));
    assert.deepEqual(errors,[]);
    console.log(engine.name(),'editor passed');
  }finally{
    await browser?.close();await server?.close();fs.rmSync(home,{recursive:true,force:true});
  }
}

const engines=process.argv.slice(2).filter(v=>v!=='--bundle');
for(const name of engines.length?engines:['webkit','chromium'])await run(playwright[name]);
