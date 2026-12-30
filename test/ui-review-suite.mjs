import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const engine=process.argv[2]||'webkit';
const playwright=createRequire(import.meta.url)('playwright');
const project=new URL(process.argv.includes('--bundle')?'../../Skill Manager.app/Contents/Resources/app/':'../',import.meta.url);
const {startServer}=await import(new URL('src/server.mjs',project));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-suite-ui-')));
let server,browser,page,skillId;
let count=0,failed=false;
const errors=[];
async function runner({prompt,schema}){
  const props=schema.properties;
  const record={session:'session-'+(++count),model:'模拟模型',leak:false,evidence:'单独运行'};
  let data;
  if(props.findings)data={summary:'初审建议',findings:[{skillId,kind:'edit',file:'SKILL.md',original:'初始内容',replacement:'明确内容',reason:'明确要求',issue:'表述不清'}]};
  if(props.output){
    if(!failed&&prompt.includes('任务甲')){
      failed=true;
      throw Error('模拟单项中断');
    }
    data={output:prompt.includes('明确内容')?'修改后':'正常内容'};
  }
  if(props.scores)data={scores:JSON.parse(prompt.split('\n').at(-1)).map(({output,id})=>({id,score:output==='修改后'?90:80,pass:true,reason:'符合要求'}))};
  if(props.groups)data={summary:'建议拆分',groups:[{sourceIds:[skillId],kind:'split',reason:'用途不同'}]};
  if(props.outputs)data={reason:'独立使用',outputs:['draft-one','draft-two'].map(name=>({name,description:'任务',body:'独立处理'}))};
  if(!data)throw Error('意外调用');
  return {...record,data};
}
try{
  server=await startServer({home,root:path.join(home,'db'),watch:false,runner,inventory:null});
  const m=server.manager;
  m.updatePreferences({autoClassify:false,autoDiscover:false,textSize:'large'});
  for(const name of ['draft','reader']){
    const dir=path.join(m.repo('default').path,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 任务\n---\n初始内容');
  }
  const other=path.join(m.repo('default').path,'reader','prompt.txt');
  const old=path.join(m.repo('default').path,'draft','SKILL.md');
  fs.writeFileSync(other,old);
  m.scan();
  m.connectAgent('codex',{sourceDirs:[path.join(home,'agent')]});
  skillId=m.state.skills.find(s=>s.name==='draft').id;
  browser=await playwright[engine].launch();
  page=await browser.newPage({viewport:{width:850,height:600},colorScheme:engine==='webkit'?'dark':'light'});
  page.setDefaultTimeout(13000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('禁止写入剪贴板')}}}));
  const locate=s=>page.locator(s),click=s=>locate(s).first().click(),op=key=>click('[data-review="'+key+'"]');
  const dialog=locate('.review-page');
  const fits=async()=>assert.ok(await dialog.evaluate(d=>{
    const box=d.getBoundingClientRect();
    return box.top>=0&&box.bottom<=innerHeight&&box.left>=0&&box.right<=innerWidth&&[d,...d.querySelectorAll('.review-body,.review-confirm')].every(el=>el.scrollWidth<=el.clientWidth+1);
  }));
  async function open(mode){
    await click('[data-skill="'+skillId+'"]');
    await click('.view-tabs [data-do=review]');
    assert.match(await locate('.review-plan').textContent(),/预计调用 1 次/);
    await op(mode);
  }
  await page.goto(server.url+'/#token='+server.token);
  let failOnce=true;
  await page.route('**/api/action',async route=>{
    const request=route.request().postDataJSON();
    if(failOnce&&request.method==='review'&&request.args[0].op==='templates'){
      failOnce=false;
      return route.fulfill({status:400,json:{error:'模拟读取失败'}});
    }
    return route.continue();
  });
  await open('deep');
  await locate('[data-review=reloadTemplates]').waitFor();
  const fill=(key,value)=>locate('.review-draft [name="'+key+'"]').last().fill(value);
  await fill('name','甲');
  await fill('task','任务甲');
  await fill('material','  甲材料 <b>原文</b>\n');
  await fill('rubric','措辞');
  await fill('standard','逐条达标');
  await op('saveTemplate');
  await locate('.review-template input:checked').waitFor();
  await op('reloadTemplates');
  await locate('.template-load:empty').waitFor({state:'attached'});
  assert.equal(await locate('.review-template input:checked').count(),1);
  await op('copyTemplate');
  await fill('name','乙');
  await fill('task','任务乙');
  await fill('material','乙材料');
  await op('saveTemplate');
  await locate('.review-template').first().locator('input').check();
  await fits();
  assert.match(await locate('.review-plan').textContent(),/15 次.*21 次/);
  await op('create');
  await fits();
  assert.match(await locate('.review-confirm').innerText(),/版本.*[0-9]/);
  assert.match(await locate('.review-confirm').textContent(),/甲材料 <b>原文<\/b>\n.*乙材料/s);
  await op('back');
  await op('create');
  assert.equal(count,0);
  await op('confirm');
  await locate('[data-finding]').check();
  assert.match(await locate('.selection-plan').textContent(),/还需 20 次/);
  await op('start');
  await locate('[data-review=retry]').waitFor();
  assert.match(await locate('.review-totals').textContent(),/已完成 1 \/ 2/);
  assert.match(await locate('.review-calls').textContent(),/实际已提交 12 次.*未完成 10 次/);
  assert.match(await locate('.review-calls').textContent(),/比原计划多 1 次.*甲 · 补做 9 次运行和 1 次盲评/s);
  await op('retry');
  await locate('.review-page[data-phase=ready]').waitFor();
  assert.equal(count,22);
  assert.match(await locate('.review-calls').textContent(),/实际已提交 22 次/);
  assert.match(await locate('.review-totals tbody tr').first().textContent(),/修改版相对原版200/);
  await click('.review-case-result summary');
  assert.match(await locate('.review-case-result').first().textContent(),/符合要求/);
  await fits();
  await op('close');

  await open('deep');
  await op('deleteTemplate');
  await op('confirmTemplateDelete');
  await op('editTemplate');
  await fill('material','新版材料');
  await fill('rubric','新版评分');
  await locate('.review-draft [data-review=saveTemplate]').last().click();
  await locate('.review-template input:checked').waitFor();
  await op('create');
  await op('confirm');
  await op('start');
  await locate('.review-page[data-phase=ready]').waitFor();
  assert.equal(count,30);
  await op('compare');
  await click('.review-row:not(:disabled)');
  await locate('.review-page[data-phase=compare]').waitFor();
  assert.match(await dialog.textContent(),/文字材料.*有差异.*新版材料.*甲材料/s);
  assert.match(await dialog.textContent(),/评分规则.*有差异.*新版评分.*措辞/s);
  await fits();
  await op('cancelCompare');
  await op('close');

  await open('split');
  await op('create');
  await locate('.reference-preview .structure-help').waitFor();
  assert.match(await locate('.reference-preview').textContent(),/prompt.txt/);
  await locate('[data-plan]').check();
  fs.writeFileSync(other,old+' 确认前更新');
  await op('apply');
  await locate('.review-confirm .structure-help').waitFor();
  assert.match(await locate('.review-confirm').textContent(),/引用或检查范围已变化.*确认前更新/s);
  await fits();
  fs.writeFileSync(other,old+' 改变引用');
  await op('confirm');
  await locate('.review-notice.error').waitFor();
  assert.match(await locate('.review-notice.error').textContent(),/引用/);
  assert.ok(fs.existsSync(old));
  await op('apply');
  await op('confirm');
  await locate('.review-page[data-phase=applied]').waitFor();
  await op('references');
  await locate('.reference-preview .structure-help').waitFor();
  assert.match(await locate('.reference-preview').textContent(),/改变引用/);
  assert.equal(fs.readFileSync(other,'utf8'),old+' 改变引用');
  assert.equal(count,32);
  await fits();
  assert.deepEqual(errors,[]);
  console.log(engine,'多任务模板、提交确认、失败后续办、评分、两次报告比较、引用变化阻止应用与应用后复查通过。');
}catch(error){
  if(page)console.error(errors,(await page.locator('.review-page').innerText({timeout:1000}).catch(()=>'' )).slice(-1200));
  throw error;
}finally{
  await browser?.close();
  await server?.close();
  fs.rmSync(home,{recursive:true,force:true});
}
