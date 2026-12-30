// Usage: NODE_PATH=... node test/ui-performance.mjs /path/to/previous-source
// The two services run in sequence against the same temporary files and a fresh copy of the old database.
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {strict as assert} from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const previous=await import(pathToFileURL(path.resolve(process.argv[2],'src/server.mjs')));
const oldVersion=JSON.parse(fs.readFileSync(path.resolve(process.argv[2],'package.json'))).version;
const currentVersion=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))).version;
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-performance-')));
const options={home,root:path.join(home,'db'),dispatch:false,watch:false,inventory:null};
const saved=path.join(home,'baseline.sqlite'),db=path.join(options.root,'manager.sqlite');
const stats=[[],[]];
let browser,server;
try{
  server=await previous.startServer(options);
  const m=server.manager;
  m.updatePreferences({autoDiscover:false,autoClassify:false});
  const root=m.repo('default').path;
  let size=0;
  for(let i=0;i<240;i++){
    const slug='资料'+String(i).padStart(3,'0'),dir=path.join(root,'文档',slug);
    const body='---\nname: '+slug+'\ndescription: 文件目录检索\n---\n测试文档';
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),body);
    size+=Buffer.byteLength(body);
    if(!i){
      const attachment=path.join(dir,'large.bin');
      fs.writeFileSync(attachment,'');fs.truncateSync(attachment,96*1024*1024);size+=fs.statSync(attachment).size;
    }
  }
  m.scan();
  const insert=m.db.prepare('INSERT INTO reviews VALUES(?,?,?,?)');
  for(let i=0;i<60;i++){
    const row={id:'review'+i,repoId:'default',task:'稿'.repeat(16000),createdAt:i,mode:'deep',phase:'ready',targets:[{id:m.state.skills[0].id,name:'资料000'}]};
    insert.run(row.id,row.repoId,JSON.stringify(row),JSON.stringify(row));
  }
  const fixture=m.snapshot();
  await server.close();
  fs.copyFileSync(db,saved);
  console.log({size,cpus:os.cpus().length,skills:fixture.skills.length,load:os.loadavg()});
  browser=await chromium.launch();
  for(let round=0;round<5;round++)for(const [index,start] of [previous.startServer,startServer].entries()){
    fs.copyFileSync(saved,db);
    server=await start(options);
    const {manager,url,token}=server;
    assert.deepEqual(manager.state.skills,fixture.skills);
    const row={};
    const pagedHistory=index||oldVersion!=='0.13.0';
    const errors=[];
    const page=await browser.newPage({viewport:{width:850,height:600}});
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(!r.ok()&&r.status()!==304)errors.push(r.url()+' '+r.status())});
    const mark=performance.now();
    await page.goto(url+'/#token='+token);
    await page.locator('[data-check]').first().waitFor();
    row.open=performance.now()-mark;
    const change=async values=>page.evaluate(list=>{
      const begin=performance.now();
      for(const term of list){
        const search=document.querySelector('#search');
        search.value=term;
        search.dispatchEvent(new Event('input',{bubbles:true}));
        if(!document.querySelector('.skill-row'))throw Error('没有检索结果');
        document.querySelector('.list').getBoundingClientRect();
      }
      return performance.now()-begin;
    },values);
    row.search=await change(['资料0','资料00','资料001','资料','资料1','资料12','资料123','']);
    const batch=await page.evaluate(()=>{
      const before=document.querySelector('[data-check]'),begin=performance.now();
      for(let i=0;i<12;i++){
        document.querySelectorAll('[data-check]')[i].click();
        document.querySelector('.list').getBoundingClientRect();
      }
      return {ms:performance.now()-begin,count:document.querySelectorAll('[data-check]:checked').length,firstRetained:before.isConnected};
    });
    assert.equal(batch.count,12);
    row.batch=batch.ms;
    row.retained=Number(batch.firstRetained);
    const post=async(method,args=[])=>{
      const begin=performance.now();
      const r=await fetch(url+'/api/action',{method:'POST',headers:{'x-skillmanager-token':token},body:JSON.stringify({method,args})});
      const body=await r.text();
      assert.equal(r.status,200);
      return {ms:performance.now()-begin,bytes:Buffer.byteLength(body),data:JSON.parse(body).result};
    };
    const scanning=post('scan');
    while(!JSON.parse(await (await fetch(url+'/api/state',{headers:{'x-skillmanager-token':token}})).text()).scanRunning){
      assert.ok(performance.now()-mark<6000);
    }
    row.duringScan=await change(['资料18','资料189']);
    assert.equal(await page.locator('.skill-row').count(),1);
    const result=await scanning;
    assert.equal(result.data.skills,240);
    row.scan=result.ms;
    if(pagedHistory){
      assert.equal(result.data.summary.error,0);
      const repeat=await post('scan');
      assert.equal(repeat.data.skills,240);
      assert.equal(repeat.data.summary.error,0);
      row.rescan=repeat.ms;
    }
    const first=await post('review',[{op:'list',repoId:'default',page:1}]);
    const items=pagedHistory?first.data.items:first.data;
    assert.equal(items.length,pagedHistory?30:60);
    assert.ok(items.every(item=>item.task.length===(pagedHistory?120:16000)));
    row.history=first.ms;row.bytes=first.bytes;
    const known=Object.fromEntries(items.map(item=>[item.id,'ready///']));
    const next=await post('review',[{op:'list',repoId:'default',page:1,known}]);
    if(pagedHistory)assert.equal(next.data.items.length,0);
    row.repeat=next.ms;row.repeatBytes=next.bytes;
    assert.deepEqual(errors,[]);
    await page.close();await server.close();
    stats[index].push(row);
  }
  for(const [i,rows] of stats.entries()){
    console.log(i?currentVersion:oldVersion,Object.fromEntries(Object.keys(rows[0]).map(key=>{
      const sorted=rows.map(r=>Number(r[key].toFixed(2))).sort((a,b)=>a-b);
      return [key,[sorted[2],sorted[0],sorted[4]]];
    })));
  }
}finally{await browser?.close();await server?.close();fs.rmSync(home,{recursive:true,force:true})}
