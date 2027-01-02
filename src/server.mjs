import {editorDocument,saveDraft,discardDraft,adoptDisk} from './drafts.mjs';
import {createWorkflowIntegration} from './workflow-integration.mjs';
import {workflowAction} from './workflows.mjs';
import {needsRunInventory} from './run-records.mjs';
import {checkSelection,resolveCopy} from './selection.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {version} from './version.mjs';
import {createBackground} from './background.mjs';
import {readCodexInventory} from './codex-inventory.mjs';
import {catalogWarning,scanSummary,syncCatalog} from './skill-catalog.mjs';
import {Manager, EditConflict} from './core.mjs';
import {identity,within} from './skill-files.mjs';
import {purgeSkills,reconcilePurge} from './trash.mjs';
import {registerSession} from './scan-worker.mjs';
import {createAssetHandler} from './web-assets.mjs';
import {indexTarget} from './skill-index.mjs';
const base=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const referenceLocation=({path,skillId})=>({path,skillId});
function libraryView({batches,sessions,lastTx,refs,jobs,events,...state}){
  return {...state,events:events.slice(0,30),
    refs:refs.map(referenceLocation),
    jobs:jobs.map(({skillId,repoId,status,error})=>({skillId,repoId,status,error}))};
}
function quickSkill({id,repoId,categoryId,name,slug,path,displayName,note,description,manual,favorite,lastUsedAt,useCount,
  source,readOnly,pluginName,version,searchAliases,codexStatus,scanError}){
  return {id,repoId,categoryId,name,slug,path,displayName,note,description,manual,favorite,lastUsedAt,useCount,
    source,readOnly,pluginName,version,searchAliases,codexStatus,scanError};
}
function quickView({repos,agents,unifiedRepoIds,preferences,categories,menuOrder,skills,catalog,trash,importIssues,referenceIssues,refs}){
  const changed=new Set(referenceIssues.map(issue=>issue.path));
  return {
    profiles:quickProfiles,unifiedRepoIds,preferences,menuOrder,
    repos:repos.map(({id,name,scanError})=>({id,name,scanError})),
    agents:agents.map(({id,name,repoId})=>({id,name,repoId})),
    categories:categories.map(({id,repoId,parentId,name,scanError})=>({id,repoId,parentId,name,scanError})),
    skills:skills.map(quickSkill),
    catalog:catalog&&{repoId:catalog.repoId,warning:catalog.warning,
      items:catalog.items.filter(item=>item.codexStatus==='enabled').map(quickSkill)},
    trash:trash.map(({id,repoId,categoryId})=>({id,repoId,categoryId})),
    importIssues:importIssues.map(({repoId,error})=>({repoId,error})),
    referenceIssues,refs:changed.size?refs.filter(ref=>changed.has(ref.path)).map(referenceLocation):[]
  };
}
export const defaultRoot=()=>process.env.SKILLMANAGER_ROOT||path.join(os.homedir(),'Library/Application Support/SkillManager');
const profileDefinitions=[
    ['codex','Codex',['.codex/skills','.agents/skills'],'com.openai.codex','hooks'],
    ['zcode','ZCode · GLM',['.zcode/skills'],'dev.zcode.app','hooks'],
    ['workbuddy','WorkBuddy',['.codebuddy/skills','.workbuddy/skills'],'com.tencent.workbuddy.mac','bridge'],
    ['deepseek','DeepSeek Harness',['.dsh/skills'],'com.deepseek.dsh','bridge'],
    ['qwen-code','Qwen Code',['.qwen/skills'],'','bridge'],
    ['qwen','千问',['.qwenwork/skills'],'com.alibaba.tongyi','custom']
];
const quickProfiles=profileDefinitions.map(([id,,,bundleId])=>({id,bundleId}));
export function profiles(home=os.homedir()){
  return profileDefinitions.map(([id,name,dirs,bundleId,adapter])=>({id,name,bundleId,adapter,sourceDirs:dirs.map(d=>path.join(home,d)).filter(d=>fs.existsSync(d))}));
}
function canRevealFolder(state,dir){
  if(typeof dir!=='string'||!path.isAbsolute(dir)||path.resolve(dir)!==dir)return false;
  const detached=state.enrollments?.find(e=>e.dir===dir&&state.detachedAgents?.includes(e.agentId));
  const listed=state.catalog?.items.some(s=>s.readOnly&&s.path===dir);
  const issue=state.importIssues.some(i=>i.path===dir&&state.agents.some(a=>
    a.id===i.agentId&&a.sourceDirs.some(root=>root!==dir&&within(root,dir))));
  if(!detached&&!listed&&!issue)return false;
  try{
    if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync.native(dir)!==dir)return false;
    return listed||issue||identity(dir)===detached.identity;
  }catch{return false}
}
function runScanWorker(root, home, scanTask) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./scan-worker.mjs', import.meta.url), {workerData:{root,home,scanTask}, execArgv:[]});
    let result, failure;
    worker.once('message', message => { result = message; });
    worker.once('error', error => { failure = error; });
    worker.once('exit', code => {
      if (failure) reject(failure);
      else if(result?.editConflict)reject(new EditConflict());
      else if (code === 0 && result) resolve(result);
      else reject(Error('后台扫描异常结束，请重试'));
    });
  });
}
export async function startServer({root=defaultRoot(),home=os.homedir(),port=0,watch=true,dispatch=true,runner,inventory=home===os.homedir()?readCodexInventory:null}={}){
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(root,{recursive:true,mode:0o700});const lock=path.join(root,'service.lock');
  try{fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e;const pid=Number(fs.readFileSync(lock,'utf8'));try{process.kill(pid,0);throw Error('Skill Manager 服务已在运行')}catch(err){if(err.code!=='ESRCH')throw err}fs.unlinkSync(lock);fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600})}
  let manager, descriptor, background, integrations;
  let scanError=null,url='',timer,scanTimer;
  const watchers = new Map();
  let lastScanAt = Date.now();
  let fileRevision = 0;
  const verifiedStates = new Map();
  const serveAsset = createAssetHandler();
  let watchError = null;
  let closing;
  let writeFailure = null;
  let writeTail = Promise.resolve();
  let activeScan = null;
  let scanSnapshot = null;
  const write = operation => {
    if (closing) return Promise.reject(Error('本地服务正在关闭'));
    const task = writeTail.then(() => {
      if (writeFailure) throw writeFailure;
      return operation();
    });
    // An individual operation may fail. Later writes still see its committed or rolled-back state.
    writeTail = task.catch(() => {});
    return task;
  };
  const actionLimits = {
    createRepo:1, renameRepo:2, createCategory:1, updateCategory:2, deleteCategory:1, moveSkill:2, unlock:1,
    connectAgent:2, setUnifiedRepos:1, bindAgent:2, claim:2, applyClassification:1, failBatch:3, retry:1,
    resolveCopy:1, workflow:1, workflowRun:1, integrateWorkflow:1, unlockSkills:1, saveDraft:1, discardDraft:2, editSkill:4, moveMenuNode:1, organize:1, undoOrganization:1, updatePersonal:2,
    recordUsage:1, updatePreferences:1, previewReferenceRepair:1, repairReferences:1, adoptDisk:3,
    trashSkills:1, restoreSkills:1, purgeSkills:1,
    scan:1, hook:2, register:2, review:1, previewDetach:1, detachAgent:1, skillHistory:1, checkSkills:1, healthRepair:1, revealFolder:1, skillIndex:1, domainEntry:1
  };
  const scanController=new AbortController();
  async function refreshCatalog(repoId) {
    try {
      const read=()=>inventory({home,signal:scanController.signal});
      const data=await read();
      if(closing)throw Error('本地服务正在关闭');
      const entries=()=>manager.state.refs.filter(r=>r.agentId==='codex').map(r=>r.path);
      const before=new Set(entries());
      const warning=syncCatalog(manager,repoId,data);
      if(!warning&&entries().some(p=>!before.has(p)))return syncCatalog(manager,repoId,await read());
      return warning;
    }catch(error){
      if(closing)throw error;
      const message='Codex 清单未更新，保留上次结果供参考，当前状态待确认。'+String(error.message).slice(0,240);
      catalogWarning(manager,repoId,message);
      return message;
    } finally {background?.reconcile()}
  }
  const repairs=new Set(['previewReferenceRepair','repairReferences']);
  const localActions=new Set([...repairs,'previewDetach','detachAgent','skillHistory','checkSkills','healthRepair','editSkill','reviewWrite','skillIndex','domainEntry','workflowRun']);
  let scanning=false;
  async function runDiscovery(task) {
    const local=localActions.has(task.method);
    const started = Date.now();
    const readOnly=['previewDetach','previewReferenceRepair','checkSkills'].includes(task.method)||
      task.method==='skillIndex'&&['get','preview'].includes(task.args[0].op)||
      task.method==='domainEntry'&&['list','preview','resolve'].includes(task.args[0].op)||
      task.method==='workflowRun'&&['list','read','review','guide','resolve'].includes(task.args[0].op)||
      task.method==='healthRepair'&&task.args[0].op==='preview'||
      task.method==='skillHistory'&&task.args[0].op!=='restore'||
      task.method==='reviewWrite'&&task.args[0].op==='references';
    if(!readOnly){
      scanning=!local;
      fileRevision++;
      scanSnapshot=manager.snapshot();
    }
    try {
      if(repairs.has(task.method))task.repairPreviews=manager.repairPreviews;
      const {lastTx,result,repairPreviews}=await runScanWorker(root,home,{...task,inventoryScan:!!inventory});
      if(repairPreviews)manager.repairPreviews=repairPreviews;
      if (lastTx !== manager.state.lastTx) manager.reloadCommittedState();
      const codex=manager.state.agents.find(a=>a.id==='codex');
      const groupChanged=task.method==='setUnifiedRepos'&&codex&&
        (scanSnapshot.unifiedRepoIds?.includes(codex.repoId)||result.repoIds.includes(codex.repoId));
      if(inventory&&codex&&(task.method==='scan'||task.method==='connectAgent'||task.method==='hook'||groupChanged)){
        const warning=await refreshCatalog(codex.repoId);
        if(warning&&task.method!=='hook')result.warning=warning;
      }
      if(task.method==='scan'){
        const repoId=codex?.repoId??manager.defaultRepoId;
        result.summaryByRepo=Object.fromEntries(manager.state.repos.map(r=>[r.id,scanSummary(scanSnapshot,manager.state,r.id)]));
        result.summary=result.summaryByRepo[repoId];
      }
      if(!local){scanError=null;lastScanAt=started}
      if(task.method==='hook'&&inventory)return manager.claim(task.agentId,task.sessionId);
      return result;
    } catch (error) {
      if (!local&&!['connectAgent','setUnifiedRepos'].includes(task.method) && !task.profile) {
        scanError = error.message;
        lastScanAt = started;
      }
      // The worker may have stopped on either side of the SQLite commit.
      try { manager.reloadCommittedState(); }
      catch (recovery) {
        writeFailure = Error('扫描恢复失败，请重启并检查：' + recovery.message);
        scanError = writeFailure.message;
        throw writeFailure;
      }
      throw error;
    } finally {
      scanSnapshot=null;
      scanning=false;
      if(!readOnly)fileRevision++;
    }
  }
  async function manageEntry(request){
    const task={method:'domainEntry',args:[request]};
    if(request.op==='resolve'&&!manager.state.domainEntries?.some(e=>e.id===request.id))
      throw Error('该入口已撤下或不存在，请重新核查。');
    if(inventory&&request.op!=='withdraw'&&!(request.op==='preview'&&request.id)){
      try{task.inventory=await inventory({home,signal:scanController.signal})}
      catch(error){
        if(request.op!=='list')throw Error('无法核对 Codex 清单。'+error.message);
      }
    }
    const result=await runDiscovery(task);
    if(!['install','withdraw'].includes(request.op))return result;
    const {repoId,agentId}=request;
    return manageEntry({op:'list',repoId,agentId});
  }
  function scan({automatic = false} = {}) {
    if (activeScan) {
      if (!automatic) activeScan.automatic = false;
      return activeScan.done;
    }
    const request = {automatic};
    request.done = write(() => {
      if (request.automatic && (closing || !manager.state.preferences.autoDiscover)) return;
      return runDiscovery({method:'scan'});
    }).finally(() => { activeScan = null; });
    activeScan = request;
    return request.done;
  }
  function autoScan() {
    if (closing || writeFailure) return;
    void scan({automatic:true}).then(result => { if(result)background.wake(); }, () => {});
  }
  function scheduleDiscovery() {
    clearTimeout(scanTimer);
    const pending = setTimeout(async () => {
      // A change may concern a directory the active scan already visited.
      if (activeScan) await activeScan.done.catch(() => {});
      if (scanTimer !== pending) return;
      scanTimer = null;
      if (manager.state.preferences.autoDiscover) autoScan();
    }, 1200);
    scanTimer = pending;
  }
  function unwatch(directory) {
    const entry = watchers.get(directory);
    watchers.delete(directory);
    entry?.watcher.close();
  }
  function stopWatching() {
    clearTimeout(scanTimer);
    scanTimer = null;
    for (const directory of watchers.keys()) unwatch(directory);
    watchError = null;
  }
  function refreshWatchers() {
    if (closing || !watch || !manager.state.preferences.autoDiscover) return stopWatching();
    const directories = new Set([...manager.state.agents.flatMap(a => a.sourceDirs), ...manager.state.repos.map(r => r.path)]);
    for (const directory of watchers.keys()) if (!directories.has(directory)) unwatch(directory);
    watchError = null;
    let registered = false;
    for (const directory of directories) {
      const failed = error => {
        unwatch(directory);
        watchError = '目录监听失败：' + error.message;
      };
      try {
        const stat = fs.lstatSync(directory, {bigint:true});
        if (!stat.isDirectory()) throw Error('目录位置已变化：' + directory);
        const identity = `${stat.dev}:${stat.ino}`;
        if (watchers.get(directory)?.identity === identity) continue;
        unwatch(directory);
        const watcher = fs.watch(directory, {recursive:true}, () => {
          if (watchers.get(directory)?.watcher !== watcher) return;
          fileRevision++;
          scheduleDiscovery();
        });
        watchers.set(directory, {watcher, identity});
        watcher.on('error', error => {
          if (watchers.get(directory)?.watcher === watcher) failed(error);
        });
        registered = true;
      } catch (error) { failed(error); }
    }
    // On macOS the native event stream can become ready after fs.watch returns.
    // Reconcile once after registration; normal events share the debounce timer.
    if (registered) fileRevision++;
    if (registered || !watchers.size) scheduleDiscovery();
  }
  function sendState(req, res, view) {
    const tasks=view==='quick'?undefined:background.state();
    const revision = JSON.stringify([manager.state.lastTx,manager.personal.revision,tasks,fileRevision,scanError,watchError,Boolean(scanSnapshot)]);
    const requested = req.headers['if-none-match'];
    const verifiedState = verifiedStates.get(view);
    const unchanged = () => { res.writeHead(304, {'ETag': requested, 'Cache-Control':'no-store'}); res.end(); };
    const canReuse = !!scanSnapshot || !manager.state.refs.length || (watchers.size > 0 && !watchError);
    if (canReuse && requested && verifiedState?.tag === requested && verifiedState.revision === revision && Date.now() < verifiedState.until) return unchanged();
    const state = scanSnapshot ?? manager.publicState();
    const payload = JSON.stringify(view==='quick'
      ? {...quickView(state),scanRunning:scanning,scanError:scanError||watchError}
      : {...(view==='library'?libraryView(state):state),background:tasks,scanRunning:scanning,
        profiles:profiles(home),scanError:scanError||watchError,runtime:{version,node:process.execPath,cli:path.join(base,'src/cli.mjs')}});
    const tag = '"' + crypto.createHash('sha256').update(payload).digest('hex') + '"';
    verifiedStates.set(view,{revision,tag,until:Date.now()+30000});
    if (requested === tag) return unchanged();
    res.writeHead(200, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff', 'ETag':tag});
    res.end(payload);
  }
  const server=http.createServer(async(req,res)=>{
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
    try{
      if(req.headers.host!==new URL(url).host)return send(403,{error:'非法 Host'});
      if(req.headers.origin&&req.headers.origin!==url)return send(403,{error:'拒绝跨源请求'});
      const u=new URL(req.url,url);
      if(u.pathname.startsWith('/api/')){
        if(req.headers['x-skillmanager-token']!==token)return send(403,{error:'缺少本机访问令牌'});
        if(req.method==='GET'&&u.pathname==='/api/health'){
          res.setHeader('X-SkillManager-Version',version);
          return send(200,{ready:true});
        }
        if(req.method==='GET'&&u.pathname==='/api/state'){
          const view=u.searchParams.get('view');
          return sendState(req,res,view==='quick'||view==='library'?view:'full');
        }
        if(req.method==='GET'&&u.pathname==='/api/editor')
          return send(200,await write(()=>editorDocument(manager,u.searchParams.get('id'),u.searchParams.get('draft'))));
        if(req.method==='GET'&&u.pathname==='/api/skill')return send(200,manager.readSkillDocument(u.searchParams.get('id')));
        if(req.method!=='POST'||u.pathname!=='/api/action')return send(404,{error:'接口不存在'});
        let bytes=0,chunks=[];for await(const c of req){bytes+=c.length;if(bytes>7*1024*1024)throw Error('请求过大');chunks.push(c)}const {method,args=[],expected}=JSON.parse(Buffer.concat(chunks).toString());if(!Array.isArray(args))throw Error('参数应为数组');
        if (typeof method !== 'string' || !Object.hasOwn(actionLimits,method)) throw Error('不允许的操作');
        if (args.length > actionLimits[method] || (['previewReferenceRepair','repairReferences'].includes(method) && args.length!==1)) throw Error('参数数量无效');
        if (method!=='saveDraft'&&method!=='editSkill'&&!(method==='review'&&args[0]?.op==='create')&&
            !(method==='workflowRun'&&args[0]?.op==='write')&&bytes>1024*1024)throw Error('请求过大');
        if(method==='skillIndex'){
          const request=args[0];
          if(!request||typeof request!=='object')throw Error('缺少索引范围');
          const task={method,args};
          const {codex}=indexTarget(manager,request);
          if(codex&&inventory){
            try{task.inventory=await inventory({home,signal:scanController.signal})}
            catch(error){throw Error('无法读取 Codex 技能清单，请稍后重新读取。'+error.message)}
            if(!Array.isArray(task.inventory?.skills))throw Error('无法确认 Codex 技能清单，请重新扫描');
          }
          return send(200,{result:await write(()=>runDiscovery(task))});
        }
        if(method==='integrateWorkflow'){
          const request=args[0];
          const cancel=()=>{if(!res.writableEnded)integrations.cancel(request?.requestId)};
          if(request?.op==='start')res.once('close',cancel);
          try{return send(200,{result:await integrations.handle(request)})}
          finally{res.off('close',cancel)}
        }
        if(method==='revealFolder'){
          if(!await write(()=>canRevealFolder(manager.state,args[0])))return send(403,{error:'无法定位该文件夹'});
          return send(200,{result:true});
        }
        if (method === 'scan') {
          const result = await scan();
          background.wake();
          return send(200,{result});
        }
        const result = await write(async () => {
          if(method==='saveDraft')return saveDraft(manager,args[0]);
          if(method==='discardDraft')return discardDraft(manager,...args);
          if(method==='adoptDisk')return adoptDisk(manager,...args);
          if(localActions.has(method)){
            if(method==='editSkill'&&typeof args[2]!=='string')throw Error('请提供打开时的正文版本');
            if(method!=='editSkill'&&(!args[0]||typeof args[0]!=='object'))throw Error('缺少操作参数');
            if(method==='domainEntry')return manageEntry(args[0]);
            const task={method,args};
            if(method==='workflowRun'&&inventory&&needsRunInventory(manager,args[0])){
              try{task.inventory=await inventory({home,signal:scanController.signal})}
              catch(error){task.inventory={issue:error.message}}
            }
            if(inventory&&['detachAgent','previewDetach'].includes(method)&&args[0].agentId==='codex'&&args[0].mode!=='unlink'){
              try{task.inventory=await inventory({home,signal:scanController.signal})}
              catch(error){task.inventory={skills:[],errors:[{message:error.message}]}}
              if(!Array.isArray(task.inventory?.skills))throw Error('无法确认 Codex 技能清单，请重新扫描');
            }
            const result=await runDiscovery(task);
            if(method==='detachAgent'){
              refreshWatchers();
              background.reconcile();
            }
            return result;
          }
          const codexRepo=inventory&&manager.state.agents.find(a=>a.id==='codex')?.repoId;
          if(method==='workflow'){
            const request=args[0];
            const packaged=request?.op==='copy'&&manager.state.workflows?.some(w=>w.id===request.id&&w.mode==='deep');
            if(packaged)return workflowAction(manager,request);
            if(codexRepo&&['save','copy'].includes(request?.op)&&manager.sharedRepoIds(codexRepo).includes(request.repoId))
              await refreshCatalog(codexRepo);
            return workflowAction(manager,request);
          }
          if(codexRepo){
            const copy=method==='resolveCopy'&&(!args[0]?.agentId||args[0].agentId==='codex'||args[0].items?.some(s=>s.repoId!==args[0].repoId))&&
              args[0]?.items?.some(s=>manager.sharedRepoIds(codexRepo).includes(s.repoId));
            const review=method==='review'&&['create','retry','start','apply','inspect','packet','blind','submit','grades','report'].includes(args[0]?.op);
            if(copy||review||['organize','updateCategory','moveSkill','moveMenuNode','undoOrganization','trashSkills','unlockSkills','unlock','claim','applyClassification','retry'].includes(method))
              await refreshCatalog(codexRepo);
          }
          if(expected)checkSelection(manager.state,expected,method==='organize'?args[0]:null);
          if(method==='resolveCopy')return resolveCopy(manager,args[0]);
          if (method === 'purgeSkills') return purgeSkills(manager,args[0]);
          if (method === 'review') {
            const result=['apply','restore','references'].includes(args[0]?.op)
              ?await runDiscovery({method:'reviewWrite',args,agents:dispatch?background.state().agents:null})
              :await background.review(args[0]);
            if(inventory&&result?.mode==='structure'&&['apply','restore'].includes(args[0].op)){
              const codex=manager.state.agents.find(a=>a.id==='codex');
              if(codex&&manager.sharedRepoIds(codex.repoId).includes(result.repoId))await refreshCatalog(codex.repoId);
            }
            return result;
          }
          let result;
          if (method === 'hook' || method === 'register') {
            const [agentId,sessionId] = args;
            if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 160) throw Error('会话 ID 无效');
            if (method === 'register') return registerSession(manager, agentId, sessionId);
            const profile = profiles(home).find(item => item.id === agentId);
            if (!profile) throw Error('不支持的 Hook Agent');
            const enrolled = manager.state.agents.some(agent => agent.id === agentId);
            if (!enrolled&&(dispatch||manager.state.detachedAgents?.includes(agentId)))return null;
            if (!enrolled && !profile.sourceDirs.length) throw Error('未找到用户技能目录，请在管理器接入');
            const needsScan = manager.state.preferences.autoDiscover && (!watch || watchError || scanError || scanTimer);
            if (enrolled && !needsScan) {
              if(dispatch)return null;
              if(codexRepo)await refreshCatalog(codexRepo);
              return registerSession(manager, agentId, sessionId, true);
            }
            if (enrolled) {
              clearTimeout(scanTimer);
              scanTimer = null;
            }
            if(dispatch) {
              await runDiscovery({method:'scan'});
              return null;
            }
            result = await runDiscovery({method, agentId, sessionId, profile:enrolled ? null : profile});
            if (!enrolled) refreshWatchers();
          }
          else if (method === 'connectAgent'||method === 'setUnifiedRepos') {
            result = await runDiscovery({method,args});
          } else {
            if(dispatch&&method==='claim'&&manager.state.agents.some(a=>a.id===args[0]&&a.id==='codex'))return null;
            result = manager[method](...args);
            if(inventory&&method==='restoreSkills'){
              const repoId=manager.state.agents.find(a=>a.id==='codex')?.repoId;
              if(repoId&&manager.sharedRepoIds(repoId).includes(manager.skill(args[0][0]).repoId))await refreshCatalog(repoId);
            }
            if(inventory&&method==='bindAgent'&&args[0]==='codex')await refreshCatalog(result.repoId);
          }
          if (['connectAgent','createRepo','bindAgent'].includes(method) || (method==='updatePreferences' && Object.hasOwn(args[0],'autoDiscover'))) refreshWatchers();
          return result;
        });
        if (method === 'repairReferences') {
          try { await scan(); result.scanError = null; }
          catch (error) { result.scanError = error.message; }
        }
        if(!['saveDraft','discardDraft','adoptDisk','updatePersonal','recordUsage','checkSkills','healthRepair','previewDetach','previewReferenceRepair'].includes(method)&&
            (method!=='skillHistory'||args[0].op==='restore')&&
            (method!=='review'||!['list','get','templates','saveTemplate','deleteTemplate','references'].includes(args[0]?.op)))background.wake();
        return send(200,{result});
      }
      if(req.method!=='GET')return send(405,{error:'方法不允许'});
      if(!await serveAsset(u.pathname,req,res))return send(404,{error:'不存在'});
    }catch(e){send(e instanceof EditConflict ? 409 : 400,{error:e.message})}
  });
  async function shutdown() {
    clearInterval(timer);
    stopWatching();
    scanController.abort();
    integrations?.stop();
    await background?.stop();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await writeTail;
    try {
      manager?.close();
      if (descriptor) fs.rmSync(descriptor, {force:true});
    } finally {
      fs.rmSync(lock, {force:true});
    }
  }
  const close = () => closing ??= shutdown();
  try {
    manager = new Manager({root,home});
    manager.inventoryScan=!!inventory;
    reconcilePurge(manager);
    background=createBackground({manager,write,dispatch,runner,refreshCatalog:inventory?refreshCatalog:null});
    integrations=createWorkflowIntegration({manager,write,background,runner,refreshCatalog:inventory?refreshCatalog:null});
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${server.address().port}`;
    const discovery = path.join(root,'service.json');
    const temporary = discovery + '.' + crypto.randomUUID();
    const fd = fs.openSync(temporary, 'wx', 0o600);
    descriptor = temporary;
    try { fs.writeFileSync(fd, JSON.stringify({url,token,pid:process.pid})); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, discovery);
    descriptor = discovery;
    background.start();
    if (watch) {
      refreshWatchers();
      timer = setInterval(() => {
        const now = Date.now();
        if (manager.state.batches.some(b => b.status === 'running' && b.expiresAt < now)) void write(() => manager.tx(() => manager.expire())).catch(error => { scanError = error.message; });
        if (manager.state.preferences.autoDiscover) refreshWatchers();
        const scanInterval = watchError ? 15000 : 300000;
        if (manager.state.preferences.autoDiscover && !activeScan && !scanSnapshot && now-lastScanAt>=scanInterval) {
          clearTimeout(scanTimer);
          scanTimer = null;
          autoScan();
        } else background.wake();
      }, 15000);
    }
    return {url,token,manager,close};
  } catch (error) {
    await close();
    throw error;
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const service=await startServer();console.log(service.url);for(const signal of ['SIGINT','SIGTERM'])process.on(signal,async()=>{await service.close();process.exit(0)});
}
