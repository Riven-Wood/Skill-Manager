import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import {Manager,bodyVersion} from '../src/core.mjs';
import {checkSkills} from '../src/health-check.mjs';
import {mergeChecks} from '../web/health-check.mjs';

function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-checks-')));
  const manager=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{manager.close();fs.rmSync(home,{recursive:true,force:true})});
  return {manager,home,repo:manager.repo('default').path};
}
function install(dir,name,body='') {
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,'---\nname: '+name+'\ndescription: test\n---\n'+body);
  return file;
}
const ofKind=(report,kind)=>report.issues.filter(i=>i.kind===kind);
const inspect=manager=>checkSkills(manager,{repoId:'default'});

test('checks distinguish exact copies, real names, directory conflicts and shared aliases without modifying state or files',t=>{
  const {manager,home,repo}=setup(t);
  const paths=['a/shared','b/shared','c/other','d/perms','e/relative'].map(slug=>path.join(repo,slug));
  for(const [i,dir] of paths.entries()){
    install(dir,'same');
    fs.writeFileSync(path.join(dir,i===4?'other.txt':'notes.txt'),i===2?'different':'same',{mode:i===3?0o600:0o644});
  }
  const source=path.join(home,'source');
  manager.connectAgent('one',{sourceDirs:[source]});
  manager.connectAgent('two',{sourceDirs:[path.join(home,'two')]});
  const [first,second]=paths.map(p=>manager.state.skills.find(s=>s.path===p));
  manager.updatePersonal(first.id,{displayName:'personal'});
  const link=manager.state.refs.find(r=>r.agentId==='one'&&r.skillId===second.id);
  fs.unlinkSync(link.path);
  fs.symlinkSync(first.path,link.path);
  const before=structuredClone(manager.state),changes=manager.db.prepare('SELECT total_changes()').get();
  const report=inspect(manager);
  assert.equal(report.items.length,5);
  assert.deepEqual(ofKind(report,'duplicate').map(i=>new Set(i.ids)),[new Set([first.id,second.id])]);
  assert.equal(ofKind(report,'name')[0].ids.length,5);
  assert.match(ofKind(report,'name')[0].reason,/差异/);
  assert.equal(ofKind(report,'directory')[0].ids.length,2);
  assert.equal(ofKind(report,'entry').length,1);
  const issue=ofKind(report,'entry')[0];
  assert.equal(issue.path,link.path);
  assert.ok(issue.reason.includes(first.path)&&issue.reason.includes(second.path));
  assert.ok(issue.repair);
  assert.equal(fs.readlinkSync(link.path),first.path);
  assert.deepEqual(manager.state,before);
  assert.deepEqual(manager.db.prepare('SELECT total_changes()').get(),changes);
  assert.equal(manager.previewReferenceRepair({repoId:'default'}).items[0].path,link.path);
});

test('checks parse local references with locations, identify dynamic and out-of-scope references, and isolate invalid and unreadable skills',t=>{
  const {manager,repo}=setup(t);
  const dir=path.join(repo,'main');
  const main=install(dir,'one',[
    '[lost](missing.md#part) ![picture](assets/file%20name.png)',
    '[existing](<my notes.txt>) [online](https://example.com) [anchor](#start)',
    '[ref]: references/guide.md',
    '`python scripts/run.py`',
    '[unknown](../outside.md) `scripts/${name}.sh` [other](/tmp/unknown.txt)',
    '[broken]('+'a'.repeat(5000)
  ].join('\n'));
  fs.writeFileSync(path.join(dir,'my notes.txt'),'present');
  const unreadable=install(path.join(repo,'lost'),'lost');
  const invalid=install(path.join(repo,'changed'),'changed');
  const legacy=install(path.join(repo,'legacy'),'legacy');
  fs.writeFileSync(legacy,'# 旧式技能\n\n说明。');
  const untouched=install(path.join(repo,'broken'),'broken');
  fs.writeFileSync(untouched,'---\nname: [');
  manager.scan();
  fs.unlinkSync(unreadable);
  fs.writeFileSync(invalid,'---\nname: invalid\n---\n');
  const report=inspect(manager);
  assert.deepEqual(ofKind(report,'missing').map(i=>[i.path,i.line,i.reference]),[
    [main,5,'missing.md#part'],[main,5,'assets/file%20name.png'],[main,7,'references/guide.md'],[main,8,'scripts/run.py']
  ]);
  assert.deepEqual(new Set(ofKind(report,'uncertain').map(i=>i.reference)),new Set(['../outside.md','scripts/${name}.sh','/tmp/unknown.txt']));
  assert.deepEqual(ofKind(report,'legacy').map(i=>i.path),[legacy]);
  assert.deepEqual(new Set(ofKind(report,'format').map(i=>i.path)),new Set([untouched,invalid]));
  assert.equal(ofKind(report,'unreadable')[0].path,unreadable);
  assert.equal(fs.readFileSync(untouched,'utf8'),'---\nname: [');
  assert.equal(fs.existsSync(unreadable),false);
});

test('checks separate commands from paths and ignore output names, comments and trailing Chinese explanations',t=>{
  const {manager,repo}=setup(t);
  const dir=path.join(repo,'main');
  install(dir,'one',[
    '`./run.sh --dest out.json`，`./run.sh --overwrite > report.md`',
    '参见 ./log.txt：有关情况',
    '<!-- [旧链接](absent.md) -->',
    '<!-- 不再使用',
    'scripts/old.py',
    '--> [保留](current.md)',
    '`scripts/do.sh --file references/input.md`',
    '`./run.sh --source "references/my notes.txt" --output ./result.txt`',
    '`./my notes.txt`，`./missing notes.txt`',
    '`./run.sh --input=references/info.md --output=result.json`',
    '以 `<!--` 开始注释，参见 [说明](guide.md)'
  ].join('\n'));
  for(const name of ['run.sh','log.txt','my notes.txt'])fs.writeFileSync(path.join(dir,name),'present');
  manager.scan();
  assert.deepEqual(inspect(manager).issues.map(i=>[i.kind,i.line,i.reference]),[
    ['missing',10,'current.md'],['missing',11,'scripts/do.sh'],['missing',11,'references/input.md'],
    ['missing',12,'references/my notes.txt'],['missing',13,'./missing notes.txt'],
    ['missing',14,'references/info.md'],['missing',15,'guide.md']
  ]);
});

test('extension examples, setup preferences, project documents and generated outputs do not imply missing skill dependencies',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'examples'),'examples',[
    '处理 `.docx`、`.md` 和 `.pptx`。',
    '查看项目的 `CONTRIBUTING.md`。',
    '核对 `EXTEND.md` 配置。',
    '`.baoyu-skills/baoyu-cover-image/EXTEND.md`',
    '保存至 `outputs/.../NN-xxx.png`',
    '使用 `skills/some-command/SKILL.md` 示例。',
    'Save `outline.md`, see [workflow](references/workflow.md).',
    '写入 `输出.docx`，读取 `attachment.md`',
    '**Backup existing** `cover.png` if regenerating',
    'Read `ai-governance-legal/CLAUDE.md`.',
    '[说明](docs/CONTRIBUTING.md)'
  ].join('\n'));
  manager.scan();
  const result=inspect(manager);
  assert.deepEqual(ofKind(result,'missing').map(i=>i.reference),
    ['references/workflow.md','attachment.md','ai-governance-legal/CLAUDE.md','docs/CONTRIBUTING.md']);
  const checks=ofKind(result,'uncertain');
  assert.deepEqual(checks.map(i=>i.reference),['CONTRIBUTING.md','EXTEND.md','.baoyu-skills/baoyu-cover-image/EXTEND.md',
    'outputs/.../NN-xxx.png','skills/some-command/SKILL.md','outline.md','输出.docx','cover.png']);
  for(const [index,reason] of [/项目/,/配置/,/配置/,/示例/,/示例/,/输出/,/输出/,/备份/].entries())assert.match(checks[index].reason,reason);
});

test('documented short names resolve to installed files without relaxing real links or explicit paths',t=>{
  const {manager,repo}=setup(t);
  const dir=path.join(repo,'short');
  install(dir,'short',[
    'Scripts live in `scripts/` next to this file.',
    'Run `cut.py clip.mp4`, then `check.py`.',
    'See `helpers/build.py`. Run `build.py`.',
    '### references/',
    '- `guide.md`',
    '## Other',
    'Run `missing.py` and `./cut.py`.',
    '[direct](check.py) [guide](guide.md)',
    'Run `archived.py`.'
  ].join('\n'));
  for(const file of ['scripts/cut.py','scripts/_common/cut.py','scripts/check.py','helpers/build.py','references/guide.md','archive/archived.py']){
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),'present');
  }
  manager.scan();
  const findings=ofKind(inspect(manager),'missing');
  assert.deepEqual(findings.map(i=>i.reference),['missing.py','./cut.py','check.py','guide.md','archived.py']);
  assert.deepEqual(findings[2].candidates,['scripts/check.py']);
});

test('generated files, examples and slash commands are distinct from real inputs and links',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'tasks'),'tasks',[
    'Output includes `summary.json`, `stats.csv`. Read `required.md`.',
    '输出：','','- `草稿/记录.md`：按模板生成。','',
    '使用 `草稿/记录.md` 和 `summary.json`，并阅读 `templates/格式.md`。',
    'Before writing or updating `outline.md`, read `docs/input.md`.',
    'Check `outline.md`.',
    '- **Examples**: `references/example.md` for a schema, `assets/demo.png` for a logo.',
    'Use `/tasks`, `/tool:search`, or /other-skill.',
    '命令 `convert.py draft.docx --input references/in.md`',
    '语法为 `[说明](URL)`，另见 [链接](summary.json)。',
    '参见 [路径](/tasks) 和 `/tmp/a.md`。'
  ].join('\n'));
  manager.scan();
  const report=inspect(manager);
  assert.deepEqual(ofKind(report,'missing').map(i=>i.reference),[
    'required.md','templates/格式.md','docs/input.md','convert.py','references/in.md','summary.json'
  ]);
  assert.deepEqual(ofKind(report,'uncertain').map(i=>i.reference),['draft.docx','/tasks','/tmp/a.md']);
});

test('recognizes files from run directories and output lists without swallowing local dependencies',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'artifacts'),'artifacts',[
    'One run writes up to four files into `--out`:',
    '', '- `report.md` lists the result from `scripts/analyze.py`.',
    '- `facts.json` provides details.',
    'Use `report.md` when ready.',
    'run --output "$RUN_DIR/qa/review.json" --template templates/base.md',
    'Now review `qa/review.json` and `prompts/slide_XX.json`.',
    'Use `package.json` and `docs/package.json`.',
    'Read [the package](package.json).',
    'Run `tool.py --input /tmp`.',
    'Use or create `~/.config/options.json`.',
    'There is no `wrong.py`, no `another.py`.',
    'Examples: `scripts/run.py --file references/real.md`.',
    'Read `scripts/unavailable.py`.'
  ].join('\n'));
  manager.scan();
  const report=inspect(manager);
  assert.deepEqual(ofKind(report,'missing').map(i=>i.reference),[
    'scripts/analyze.py','templates/base.md','docs/package.json','package.json','tool.py','scripts/run.py','references/real.md','scripts/unavailable.py'
  ]);
  assert.deepEqual(ofKind(report,'uncertain').map(i=>i.reference),['prompts/slide_XX.json','package.json','/tmp','~/.config/options.json']);
});

test('generated work files and command outputs are not bundled dependencies',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'work'),'work',[
    '在案件目录追加 **`迭代记录.md`**，读取 `references/guide.md`。',
    '`草稿/选择.json` 生成后请确认。',
    '如需调整 `选择.json` 和 `迭代记录.md`，先看 `templates/选择.json`。',
    'Generate `new/files.json`. Read `files.json` for the original.',
    '## Output Modes',
    '- Site: `index.html` and `source.json`.',
    '## Usage',
    'Read `references/input.md`.',
    '```bash','tool --output results/query.json --input references/source.md','```',
    'Parse `results/query.json`.',
    'Create or return a `SYSTEM.md`. Read `guide.md`.',
    '请在 skill 目录创建/更新 `custom.json`。',
    '载入 `custom.json` 和 `config/other.json`。',
    'See [real link](custom.json) and [actual guide](index.html).'
  ].join('\n'));
  manager.scan();
  assert.deepEqual(ofKind(inspect(manager),'missing').map(i=>i.reference),[
    'references/guide.md','选择.json','templates/选择.json','files.json','references/input.md','references/source.md','guide.md',
    'config/other.json','custom.json','index.html'
  ]);
});

test('syntax, example commands and tool invocations do not silence real scripts and links',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'examples'),'examples',[
    'for item in node.xpath("./w:pPr/w:bottom"):',
    'The CSP allows `esm.sh` and `cdn.example.org`.',
    '- [<ticket>](link): <answer>',
    'Run `your_server.py` in this example.',
    'An `assets/starter/` template would be helpful to store in the skill.',
    '`node demo/cli.mjs --help` is a sample. This sample documents usage only; the driver scripts are not included.',
    'Use `widget.js` when available. Call `widget.js` to open a session.',
    'Run `node scripts/widget.js` and `python required.py`.',
    'See [real](link), [example](example.md), `scripts/your_server.py` and `esm.sh`.'
  ].join('\n'));
  manager.scan();
  assert.deepEqual(ofKind(inspect(manager),'missing').map(i=>i.reference),[
    'scripts/widget.js','required.py','link','example.md','scripts/your_server.py','esm.sh'
  ]);
});

test('workspace declarations and command placeholders leave bundled paths visible',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'workspace'),'workspace',[
    'Workspace paths (`./lessons/` and the rest) resolve from the directory the command ran in.',
    '- `MISSION.md`: tracks learning goals.',
    'Write individual pages to `./lessons/`.',
    'Use `MISSION.md` with [the format](./MISSION-FORMAT.md).',
    '```bash',
    'cli parse ./demo.pdf -o reports/report.json',
    'tool download "<url>" ./downloaded/',
    '```',
    'Check `reports/report.json` and `./input.pdf`.',
    'Run `python scripts/probe.py --input ./real.pdf -o reports/output.json`.',
    'For example, `python scripts/probe.py --file references/real.md`.',
    'Run `scripts/path.py` and `node helper.js`.',
    'Read `templates/required.md` for file name conventions.',
    'Do not create or edit `request.json` or any intermediary request file.'
  ].join('\n'));
  manager.scan();
  assert.deepEqual(ofKind(inspect(manager),'missing').map(i=>i.reference),[
    './MISSION-FORMAT.md','./input.pdf','scripts/probe.py','./real.pdf','scripts/probe.py',
    'references/real.md','scripts/path.py','helper.js','templates/required.md'
  ]);
});

test('repair candidates use only real files within one skill, retaining safe anchors and the checked source version',t=>{
  const {manager,repo,home}=setup(t);
  const dir=path.join(repo,'single');
  const snippet='[资料](old/file.md#intro)';
  const file=install(dir,'one',[snippet,'[编码](old/%66ile.md)','`old/file.md#x$`',
    'a'.repeat(400)+'[说明](old/note.md)','[动态](../file.md)'].join('\r\n'));
  for(const folder of ['docs','有用','bad folder','-o','shell$dir','archive','backups','scripts/node_modules/pkg','归档','_common/outputs']){
    fs.mkdirSync(path.join(dir,folder),{recursive:true});
    fs.writeFileSync(path.join(dir,folder,'file.md'),'body');
  }
  fs.writeFileSync(path.join(home,'note.md'),'outside');
  fs.symlinkSync(path.join(home,'note.md'),path.join(dir,'note.md'));
  fs.symlinkSync('docs',path.join(dir,'shortcut'));
  const other=path.join(repo,'other');
  install(other,'two');
  fs.writeFileSync(path.join(other,'note.md'),'other');
  manager.scan();
  const result=inspect(manager),item=result.items.find(i=>i.name==='one');
  assert.equal(item.readOnly,false);
  assert.equal(item.version,bodyVersion(fs.readFileSync(file)));
  const [match,encoded,unsafe,long]=ofKind(result,'missing');
  assert.equal(match.snippet,snippet);
  assert.deepEqual(match.candidates.sort(),['docs/file.md#intro','有用/file.md#intro'].sort());
  for(const issue of [encoded,unsafe,long])assert.deepEqual(issue.candidates,[]);
  assert.ok(long.snippet.length<=280&&long.snippet.includes('old/note.md'));
  assert.ok(ofKind(result,'uncertain').some(i=>i.snippet==='[动态](../file.md)'));
  fs.renameSync(path.join(dir,'docs','file.md'),path.join(dir,'docs','renamed.md'));
  const next=checkSkills(manager,{skillIds:[item.id]});
  assert.deepEqual(ofKind(next,'missing')[0].candidates,['有用/file.md#intro']);
});

test('a targeted recheck uses current files, updates affected comparisons and retains unrelated results until checked',t=>{
  const {manager,repo}=setup(t);
  const a=path.join(repo,'a'),b=path.join(repo,'b');
  for(const dir of [a,b])install(dir,'same','[asset](asset.txt)');
  manager.scan();
  const first=inspect(manager);
  const [one,two]=[a,b].map(p=>first.items.find(i=>i.path===p));
  assert.equal(ofKind(first,'duplicate').length,1);
  for(const dir of [a,b])fs.writeFileSync(path.join(dir,'asset.txt'),'fixed');
  const partial=checkSkills(manager,{skillIds:[one.id],compareWith:[two]});
  assert.deepEqual(partial.items.map(i=>i.id),[one.id]);
  const second=mergeChecks(first,partial);
  assert.deepEqual(ofKind(second,'missing').map(i=>i.ids),[[two.id]]);
  assert.equal(ofKind(second,'duplicate').length,0);
  assert.equal(ofKind(second,'name').length,1);
  const third=mergeChecks(second,checkSkills(manager,{skillIds:[two.id],compareWith:partial.items}));
  assert.equal(ofKind(third,'duplicate').length,1);
  assert.equal(ofKind(third,'missing').length,0);
});

test('scopes are explicit, multiple repositories can be checked together, stale ids never broaden a selection',t=>{
  const {manager,repo}=setup(t);
  const other=manager.createRepo('other');
  install(path.join(repo,'a'),'one');
  install(path.join(other.path,'b'),'one');
  manager.scan();
  manager.setUnifiedRepos(['default',other.id]);
  const both=checkSkills(manager,{repoId:null});
  assert.equal(ofKind(both,'duplicate').length,1);
  const single=inspect(manager);
  assert.equal(single.items.length,1);
  assert.equal(ofKind(single,'duplicate').length,0);
  assert.throws(()=>checkSkills(manager,{repoId:other.id,skillIds:[single.items[0].id]}));
  assert.throws(()=>checkSkills(manager,{skillIds:[]}));
  assert.throws(()=>checkSkills(manager,{skillIds:['missing']}));
  assert.equal(checkSkills(manager,{skillIds:both.items.map(i=>i.id)}).items.length,2);
});

test('local API checks run in isolation with no agent inventory, repair, model or job dispatch',async t=>{
  const {startServer}=await import('../src/server.mjs');
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-check-http-')));
  let inventory=0,models=0;
  const service=await startServer({home,root:path.join(home,'data'),watch:false,
    inventory:async()=>{inventory++;return {skills:[]}},
    runner:async()=>{models++;throw Error('unexpected call')}});
  t.after(async()=>{await service.close();fs.rmSync(home,{recursive:true,force:true})});
  const m=service.manager;
  m.updatePreferences({autoClassify:false,autoDiscover:false});
  install(path.join(m.repo('default').path,'test'),'test','[missing](todo.txt)');
  m.connectAgent('codex',{sourceDirs:[path.join(home,'source')]});
  const ref=m.state.refs[0];
  fs.unlinkSync(ref.path);
  const before=structuredClone(m.state);
  const r=await fetch(service.url+'/api/action',{method:'POST',
    headers:{'content-type':'application/json','x-skillmanager-token':service.token},
    body:JSON.stringify({method:'checkSkills',args:[{repoId:'default'}]})});
  const data=await r.json();
  assert.equal(r.status,200,data.error);
  assert.equal(ofKind(data.result,'entry')[0].path,ref.path);
  assert.equal(ofKind(data.result,'missing')[0].reference,'todo.txt');
  assert.equal(fs.existsSync(ref.path),false);
  assert.deepEqual(m.state,before);
  assert.equal(inventory,0);
  assert.equal(models,0);
});

test('one physical entry shared by two clients has one finding, with new filesystem changes compared on recheck',t=>{
  const {manager,home,repo}=setup(t);
  const dir=path.join(repo,'first'),source=path.join(home,'source');
  install(dir,'first','`v1.2.3` `foo/bar` `https://example.com/read.md` [anchor](#ok)\n'+
    '参考：scripts/tool.py。\n<img src="assets/missing.png">\n[remote](remote/lost.md)');
  manager.connectAgent('a',{sourceDirs:[source]});
  manager.connectAgent('b',{sourceDirs:[source]});
  const ref=manager.state.refs[0];
  fs.unlinkSync(ref.path);
  fs.symlinkSync('nonexistent',ref.path);
  fs.symlinkSync(path.join(home,'outside'),path.join(dir,'remote'));
  fs.symlinkSync('nowhere',path.join(dir,'broken'));
  const result=inspect(manager);
  assert.equal(result.items.length,1);
  assert.equal(ofKind(result,'entry').length,1);
  assert.match(ofKind(result,'entry')[0].reason,/a、b/);
  assert.equal(ofKind(result,'duplicate').length,0);
  assert.deepEqual(ofKind(result,'missing').map(i=>i.reference||i.path),['scripts/tool.py','assets/missing.png',path.join(dir,'broken')]);
  assert.ok(ofKind(result,'uncertain').some(i=>i.reference==='remote/lost.md'));
  assert.equal(fs.readlinkSync(ref.path),'nonexistent');
  fs.unlinkSync(ref.path);
  fs.symlinkSync(ref.target,ref.path);
  assert.equal(ofKind(inspect(manager),'entry').length,0);
});

test('an initially malformed directory gets its real identity after a rescan and can be rechecked on its own',t=>{
  const {manager,repo}=setup(t);
  const dir=path.join(repo,'bad');
  const file=install(dir,'bad');
  fs.writeFileSync(file,'unfinished');
  install(path.join(repo,'other'),'other','[missing](x.md)');
  manager.scan();
  const first=inspect(manager);
  const ids=ofKind(first,'format')[0].ids;
  assert.equal(first.items.find(i=>i.id===ids[0]).readOnly,true);
  install(dir,'fixed');
  manager.scan();
  const next=mergeChecks(first,checkSkills(manager,{skillIds:ids}));
  assert.equal(ofKind(next,'format').length,0);
  assert.deepEqual(ofKind(next,'missing'),ofKind(first,'missing'));
  assert.equal(next.items.find(i=>i.name==='fixed').id,manager.state.skills.find(s=>s.name==='fixed').id);
});

test('skill-root variables may declare the script folder, but unrelated directory variables cannot',t=>{
  const {manager,repo}=setup(t);
  const dir=path.join(repo,'script-names');
  install(dir,'script-names',[
    '`$SKILL_DIR/scripts/one.py` then `one.py`',
    '`${CLAUDE_SKILL_DIR}/helpers/two.py` then `two.py`',
    '`$PROJECT/tools/other.py` then `other.py`'
  ].join('\n'));
  for(const file of ['scripts/one.py','helpers/two.py','tools/other.py']){
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),'present');
  }
  manager.scan();
  assert.deepEqual(ofKind(inspect(manager),'missing').map(i=>i.reference),['other.py']);
});

test('app links, HTTP requests and route samples are not filesystem paths',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'web'),'web',[
    'Open [plugin](plugin://source@registry), [service](app://service-id), [guide](references/guide.md).',
    'get /tmp/raw-input.json',
    'GET /service/items/{id} or `POST /lookup/query`',
    'app.use("/api/", middleware); fetch("/api/items")',
    'Use --include-paths "/features,/docs" --exclude-paths "/private,/zh"',
    '接口：`/open/book-list`，请另读 `/tmp/local.md`。',
    'See [file](file:///tmp/item.md), [local](/api/data.json) or `/Users/owner/bin/run.py`.'
  ].join('\n'));
  manager.scan();
  const result=inspect(manager);
  assert.deepEqual(ofKind(result,'missing').map(i=>i.reference),['references/guide.md']);
  assert.deepEqual(ofKind(result,'uncertain').map(i=>i.reference),
    ['/tmp/raw-input.json','/tmp/local.md','file:///tmp/item.md','/api/data.json','/Users/owner/bin/run.py']);
});

test('output and placeholder paths are distinct from local inputs and host variables',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'outputs-demo'),'outputs-demo',[
    'tool --input /absolute/path/to/source.docx --output /tmp/result.docx',
    'tool --reference /abs/path/source.xlsx --input /tmp/source.docx',
    'output: `{project-name}_preview.html`',
    'Write to `reports/{date}.html` and read [example](reports/{date}.html).',
    'Read `scripts/${name}.py`, `$SKILL_DIR/scripts/run.py` and `../references/authoring.md`.',
    'Compare `/absolute/pathology/data.json` and `/tmp/result.docx`.'
  ].join('\n'));
  manager.scan();
  assert.deepEqual(ofKind(inspect(manager),'uncertain').map(i=>i.reference),[
    '/tmp/source.docx','reports/{date}.html','scripts/${name}.py','$SKILL_DIR/scripts/run.py',
    '../references/authoring.md','/absolute/pathology/data.json','/tmp/result.docx'
  ]);
});

test('non-path code fragments and recurring prices do not hide a filesystem path on the same line',t=>{
  const {manager,repo}=setup(t);
  install(path.join(repo,'code'),'code',[
    'const ext = name.match(/\\.[^.]+$/);',
    'const cleaned = text.replace(/\\s{2,}/g, " ")',
    'return <div value={{ a: data }} />',
    '/* comment */ read `./file.txt`',
    'The previous price was "$19/mo"; the current price is "$99/year".',
    'Pattern: `/tmp/*.json`. Read `$HOME/docs/monthly`.'
  ].join('\n'));
  manager.scan();
  assert.deepEqual(inspect(manager).issues.map(i=>i.reference),['./file.txt','/tmp/*.json','$HOME/docs/monthly']);
});
