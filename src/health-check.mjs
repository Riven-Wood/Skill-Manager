import {resolvedReference} from './health-resolutions.mjs';
import {verifiedLocation} from './sibling-links.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {bodyVersion} from './core.mjs';
import {parseSkillMetadata} from './metadata.mjs';
import {digest,identity,readBody,within} from './skill-files.mjs';
import {reserved,categoryNames} from './organization.mjs';
import {taskIssue} from './task-eligibility.mjs';

const pathStart=/^(?:\.{1,2}\/|scripts\/|assets\/|references\/|templates\/|\$[\w{}]+\/|~\/|\/)/;
const fileEnd=/\.(?:md|rst|txt|jsonl?|ya?ml|toml|csv|tsv|xml|html?|css|[cm]?[jt]sx?|py|rb|rs|sh|zsh|ps1|sql|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|svg|zip)(?:#.*)?$/i;

export function references(line,context) {
  const result=new Set();
  const rest=line.replace(/\]\(\s*(?:<([^>]+)>|((?:[^\s()]|\([^()]*\))+))(?:\s+["'][^"']*["'])?\s*\)|^\s*\[[^\]]+\]:\s*<?([^>\s]+)>?|\b(?:src|href)=["']([^"']+)["']/gi,
    (_,quoted,link,definition,html)=>{
      const target=quoted||link||definition||html;
      context?.links.add(target);
      result.add(target);
      return ' ';
    });
  for(const match of rest.matchAll(/`([^`]+)`|(?:^|[\s("'=：（])((?:\.{1,2}\/|scripts\/|assets\/|references\/|templates\/|\$[\w{}]+\/|~\/|\/)[^\s，。；、："')）\]]+)/g)){
    const value=match[1]?.trim()??match[2].replace(/[.,;:]+$/,'');
    if(!value)continue;
    const spacedPath=pathStart.test(value)&&fileEnd.test(value)&&!fileEnd.test(value.split(/\s+/,1)[0])&&!/\s[-<>|]/.test(value);
    if(!match[1]||!/\s/.test(value)||spacedPath){
      if(pathStart.test(value)||fileEnd.test(value))result.add(value);
      continue;
    }
    let output=false;
    for(const token of value.matchAll(/(?:(--?[\w-]+)=)?(?:"([^"]*)"|'([^']*)'|(\S+))/g)){
      const argument=token[2]??token[3]??token[4];
      if(output){output=false;continue}
      if(/^(?:--dest|--out|--output|-o|>>?)$/.test(token[1]??argument)){output=!token[1];continue}
      if(argument.startsWith('>'))continue;
      if(pathStart.test(argument)||fileEnd.test(argument)){
        if(token.index>0)context?.args.add(argument);
        result.add(argument);
      }
    }
  }
  return result;
}

const scriptEnd=/\.(?:[cm]?[jt]sx?|py|rb|sh|zsh|ps1)$/i;
const generatedPrefix=/(?:\boutputs? includes?|\bgenerated directory contains|\b(?:writ(?:es?|ing)|creat(?:es?|ing)|produc(?:es?|ing)|generat(?:es?|ing))(?: or updating| final)?|写出|生成文件|整理为)[:：]?$/i;
const projectFile=/^(?:(?:CONTRIBUTING|AGENTS|CLAUDE|SECURITY|CODING_STANDARDS|GLOSSARY(?:-MAP)?)\.md|(?:package|composer|app)\.json|pubspec\.yaml)$/i;

function generatedFiles(lines){
  const outputs=new Set();
  let list=false,outputSection=false,workspace=false;
  for(const line of lines){
    if(!line.trim())continue;
    if(/^#{1,6}\s/.test(line))outputSection=/^#{1,6}\s+(?:Output Modes|Output Files|输出文件|输出格式)\s*$/i.test(line);
    if(/workspace paths.*resolve from the directory/i.test(line))workspace=true;
    for(const [,file] of line.matchAll(/(?:^|\s)(?:--output|--out|--dest|-o)[= ]+["']?([\w./-]+\.\w+)(?=["'`\s]|$)/g))
      outputs.add(file);
    if(/(?:^\s*(?:输出|生成文件|outputs?)|对外交付|归档目录留存|\bwrites?\b.{0,60}\bfiles? into `--out`)[：:]\s*$/i.test(line)){
      list=true;
      continue;
    }
    if(list&&!/^\s*[-*]\s/.test(line))list=false;
    for(const [,file] of line.matchAll(/\$(?:RUN|OUTPUT|OUT)_DIR\/([\w./-]+)/g)){
      if(fileEnd.test(file))outputs.add(file);
    }
    let previous=0,produced=false;
    for(const match of line.matchAll(/`([^`]+)`/g)){
      const prefix=line.slice(previous,match.index).trim(),file=match[1];
      previous=match.index+match[0].length;
      const suffix=line.slice(previous);
      produced=list&&/^[-*]$/.test(prefix)||
        outputSection&&/^[-*]\s[^`]*[:：]/.test(prefix)&&!file.includes('/')||
        workspace&&(/^[-*]$/.test(prefix)&&/^[:：]/.test(suffix)||/^\.\/[\w-]+\/$/.test(file))||
        produced&&/^(?:[,、]|\band\b|, and|和|与)$/.test(prefix)||
        generatedPrefix.test(prefix)||
        /(?:全局任务文件[：:]|目录(?:已?追加|创建(?:\/更新)?)\s*\**|同时生成|输出 \w+ 与|维护一份.{0,8}的|归档为|补入)$/i.test(prefix)||
        /(?:\bappend to|\bcreate or return a|\bformat it as|\boutput only|\bsave .{1,120} (?:at|in)|\btask-local|\binto the task folder as|\binto an agent-ready|\brecord .{1,35} in a)$/i.test(prefix)||
        /(?:\bfiles? it created|\bzero-pads based on page count)/i.test(line)&&/\.(?:jpe?g|png|webp)$/i.test(file)||
        /\.json$/i.test(file)&&/\breflect the final state\b/i.test(line)&&!file.includes('/')||
        /^(?:[\w-]+\/<[\w-]+>\/|\$TMP_DIR\/)/.test(file)||
        /^\s*(?:生成后|must be generated|in the work dir\b)/i.test(suffix);
      if(produced)outputs.add(file);
    }
  }
  return outputs;
}

function nonFileToken(ref,before,after){
  if(/^\$\d+(?:\.\d+)?\/(?:mo|month|yr|year|day|week)$/i.test(ref))return true;
  if(/(?:^|\s)(?:--output|--out|--dest|-o)(?:=|\s+)["']?$/i.test(before))return true;
  if(!ref.startsWith('/'))return false;
  if(/^\/(?:abs|absolute)\/path\//.test(ref))return true;
  if(ref==='/*'&&/\*\//.test(after)||ref==='/>'&&/<\w+/.test(before))return true;
  if(/\.(?:match|replace|test|split)\(\s*$/.test(before)&&/\\/.test(ref))return true;
  if(/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+$/.test(before))return true;
  if(/(?:\bfetch|\b(?:app|router)\.(?:use|get|post|put|patch|delete))\(\s*["'\x60]$/.test(before))return true;
  if(/--(?:include|exclude)-paths(?:=|\s+)["']?$/.test(before))return true;
  return /(?:接口|端点|请求地址|\bendpoint)\s*[:：]?\s*\x60?$/i.test(before)&&!fileEnd.test(ref);
}

function illustrativeReference(line,ref){
  const index=line.indexOf(ref);
  const before=line.slice(0,index),after=line.slice(index+ref.length);
  if(nonFileToken(ref,before,after))return true;
  if(/^`?\s+.{0,90}would be helpful to store in the skill\b/i.test(after))return true;
  if(/\b(?:e\.g\.|for example)[,:]?\s*`?$/i.test(before)&&!scriptEnd.test(ref))return true;
  if(/^ --help`/.test(after)&&/\bthis sample documents usage only\b/i.test(line))return true;
  if(/\{[^}]+\}/.test(ref)&&!scriptEnd.test(ref)&&!ref.startsWith('$')&&
    /(?:输出|文件名格式|\boutput|\bnaming convention)[:：]\s*\x60?$/i.test(before))return true;
  if(/^your[_-][\w-]+\.\w+$/i.test(ref)&&/\b(?:example|py_compile)\b/i.test(line))return true;
  if(/\.sh$/i.test(ref)&&/\b(?:CSP allows|allowed domains|allowed hosts)\b/i.test(before))return true;
  if(/^\.\/[\w./ -]+$/.test(ref)&&!scriptEnd.test(ref)){
    if(/\b(?:upload|download|install)\s+(?:["']?[^`]{0,100}<[^>]+>[^`]{0,100}\s)?$/i.test(before))return true;
    if(/\bparse\s+["']?$/i.test(before)&&/\s(?:-o|--output)\s/.test(after))return true;
  }
  if(/(?:do not create or edit|do not create)\s*`$/i.test(before))return true;
  if(/^(?:ppt\/slides\/)?slide(?:Layout)?(?:N|\d+)\.xml$/i.test(ref)&&/\b(?:unzip|slideLayoutN|created ppt\/)/i.test(line))return true;
  if(/^[\w-]+\.js$/.test(ref)&&/\b(?:use|call)\s*`$/i.test(before)&&/^` (?:when available|to open a session)/i.test(after))return true;
  return /(?:\bname the file by|\bfile naming examples|例如[：:]\s*`?$|文件已保存到[：:])/i.test(before)&&!scriptEnd.test(ref);
}

function* documentedReferences(visible){
  const lines=visible.split(/\r?\n/),outputs=generatedFiles(lines);
  let folder;
  for(const [i,line] of lines.entries()){
    if(/^#{1,6}\s/.test(line))folder=line.match(/^#{1,6}\s+`?([\w-]+\/)`?\s*$/)?.[1];
    const subfolder=line.match(/^-\s+\*\*([\w-]+\/)\*\*/);
    if(subfolder)folder=subfolder[1];
    const context={links:new Set(),args:new Set()};
    const prose=line.replace(/`(?:!?\[[^\]`]*\]\([^`]+\)|<\w+\b[^`]*>)`|\b(?:xpath|findall)\(["']\.\/[^"']+["']\)|\[<[^>]+>\]\(link\)/g,' ');
    for(const ref of references(prose,context)){
      const literal=context.links.has(ref);
      if(!literal){
        if(illustrativeReference(line,ref))continue;
        if(/^\/[\p{L}][\p{L}\d_-]*(?::[\w-]+)?$/u.test(ref)&&!context.args.has(ref)&&!/^\/(?:tmp|var|etc|usr|opt|Users|home|private|Applications)$/.test(ref))continue;
        if(/^\$(?:RUN|OUTPUT|OUT)_DIR\//.test(ref))continue;
        if(outputs.has(ref)&&!/^(\.\.\/|[/$~])/.test(ref)&&!scriptEnd.test(ref))continue;
        if(line.includes('`'+ref+'`')&&/^\s*[-*]?\s*\**(?:examples?|示例)\**[：:]/i.test(line))continue;
        if(scriptEnd.test(ref)&&/(?:\bthere is no|, no)\s*`$/i.test(line.slice(0,line.indexOf(ref))))continue;
      }
      yield {i,line,ref,literal,folder,argument:context.args.has(ref)};
    }
  }
}

function shorthand(declared,folder,ref,candidates){
  if(ref.includes('/')||ref.includes('#'))return false;
  const matches=candidates.filter(file=>{
    if(folder&&file===folder+ref||declared.has(file))return true;
    const prefix=file.slice(0,-ref.length);
    return scriptEnd.test(ref)&&declared.has(prefix);
  });
  return matches.length===1;
}

function contextualReference(file,line,raw,literal) {
  if(/(?:^|\/)(?:\.{3}|…|some-command)(?:\/|$)|\[[^\]]+\]|[_-]XX+(?=\.)|(?:^|=)\/absolute\/path\//.test(file))
    return '路径含示例占位符，请用任务中的实际名称核对，无需按示例补文件。';
  if(/^(?:\.baoyu-skills\/[^/]+\/)?EXTEND\.md$/i.test(file))
    return '这可能是用户或项目的偏好配置。请核对技能说明，允许使用默认设置时无需补文件。';
  if(!literal&&projectFile.test(file))
    return '这类说明通常在待处理的项目中。请先核对项目目录，确认是否需要随技能提供。';
  if(!literal&&/(?:将来扩展|工作区根目录|全局任务文件|\btemporary UTF-8\b|\brender\b.{0,90}\bto `|\breflect the final state\b)/i.test(line)&&!file.includes('/'))
    return '这可能是任务文件或尚未启用的配置。请核对生成步骤，无需预先创建空文件。';
  const prefix=line.slice(0,line.indexOf(raw)).slice(-55);
  if(/(?:\bbackup existing|备份已有的?)[*\s]*`?$/i.test(prefix))
    return '这一行可能只在文件已存在时才需要执行。请核对条件，不必为备份步骤创建空文件。';
  if(/^(?:outputs?|out)\//i.test(file)||
     /(?:保存|生成|写入|输出|导出)(?:到|至|为)?[ \t：:]*`?$|\b(?:output|save|write|generate|export|filename)(?:\s+(?:to|as|at))?[ \t:*]*`?$/i.test(prefix))
    return '这可能是任务的输出文件。若由运行步骤生成，执行前无需补齐。';
}

function matchesResourcePattern(root,raw){
  const pattern=/^(scripts|tools|prompts|references)\/\*(\.[a-z0-9]+)$/i.exec(raw);
  if(!pattern)return false;
  const folder=path.join(root,pattern[1]);
  try{
    return fs.lstatSync(folder).isDirectory()&&fs.readdirSync(folder,{withFileTypes:true})
      .some(entry=>entry.isFile()&&!entry.name.startsWith('.')&&entry.name.endsWith(pattern[2]));
  }catch{return false}
}

function checkReference(root,raw,line,literal) {
  if(!literal&&matchesResourcePattern(root,raw))return;
  if(!raw||/^(?:#|\/\/|https?:|(?:app|plugin):\/\/|mailto:|data:|ftp:|tel:)/i.test(raw))return;
  if(/^\.\w+$/.test(raw)&&fileEnd.test(raw))return;
  const uncertain=['uncertain','路径需在运行时解析，或超出技能目录，请手动核对。'];
  if(/^[a-z][\w+.-]*:/i.test(raw))return uncertain;
  let file;
  try {file=decodeURIComponent(raw.split('#')[0])}catch{return uncertain}
  if(!file||/[\x00$*?{}<>~|\\]/.test(file)||path.isAbsolute(file))return uncertain;
  const target=path.resolve(root,file);
  if(!within(root,target))return uncertain;
  try {
    let current=root;
    for(const part of path.relative(root,target).split(path.sep)){
      current=path.join(current,part);
      if(fs.lstatSync(current).isSymbolicLink()&&!within(root,path.resolve(path.dirname(current),fs.readlinkSync(current))))return uncertain;
    }
    const real=fs.realpathSync(target);
    if(!within(root,real))return uncertain;
    const st=fs.statSync(real);
    if(!st.isFile()&&!st.isDirectory())return uncertain;
  } catch(error) {
    if(!['ENOENT','ENOTDIR','ELOOP'].includes(error.code))return ['unreadable',error.message];
    const reason=contextualReference(file,line,raw,literal);
    if(reason)return ['uncertain',reason];
    return ['missing','引用的文件或目录不存在，或链接已断开。'];
  }
}

const simplePath=value=>value.split('/').every(part=>/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(part));
const unrelatedDir=/^(?:archive[s]?|backup[s]?|outputs?|out|tmp|temp|__pycache__|node_modules|venv|site-packages|归档|备份|历史版本|临时文件)$/i;

// Collect candidates during the existing digest walk, without following directory links.
function trackCandidate(missing,detail){
  detail.candidates=[];
  const [name,...anchor]=detail.reference.split('#');
  if(!simplePath(name.replace(/^\.\//,''))||anchor.length>1||anchor.length&&!/^[\p{L}\p{N}_.-]+$/u.test(anchor[0]))return;
  const base=path.basename(name);
  if(!missing.has(base))missing.set(base,[]);
  missing.get(base).push({name:path.normalize(name),suffix:detail.reference.slice(name.length),candidates:detail.candidates});
}

function snippet(line,reference){
  if(line.length<=280)return line;
  const start=Math.max(0,Math.min(line.indexOf(reference)-70,line.length-278));
  return (start?'…':'')+line.slice(start,start+278)+(start+278<line.length?'…':'');
}

function inspectSkill(manager,skill,item,add) {
  const file=path.join(item.path,'SKILL.md');
  try {
    if(skill.readOnly){
      if(fs.realpathSync(skill.path)!==skill.path)throw Error('目录位置已变化，请重新扫描。');
    }else manager.checkSkillDirectory(skill);
  } catch(error) {
    add('unreadable',item.path,error.message);
    return;
  }
  const missing=new Map(),findings=[],links=[],declared=new Set();
  let body,compatible;
  try {
    const bytes=readBody(item.path);
    item.version=bodyVersion(bytes);
    body=bytes.toString('utf8');
  }
  catch(error){add('unreadable',file,error.message)}
  if(body!==undefined){
    try {
      const meta=parseSkillMetadata(body,file);
      item.name=meta.name;
      item.parsed=true;
      if(meta.notice)compatible=meta;
    } catch(error){add('format',file,error.message)}
    const visible=body.replace(/`[^`\r\n]*`|<!--[\s\S]*?(?:-->|$)/g,
      text=>text.startsWith('<!--')?text.replace(/[^\r\n]/g,' '):text);
    for(const [,file] of visible.matchAll(/`([^`\r\n]+\/[^`\r\n]*)`/g))declared.add(file);
    for(const [,dir] of visible.matchAll(/(?:^|[\s`"'>}])(?:\$(?:\{(?:CLAUDE_)?SKILL_DIR\}|(?:CLAUDE_)?SKILL_DIR)\/)?((?:scripts|tools|helpers)\/)/g))declared.add(dir);
    const lines=body.split(/\r?\n/);
    for(const {i,line,ref,literal,argument,folder} of documentedReferences(visible)){
      if(verifiedLocation(manager,skill,ref))continue;
      let result=checkReference(item.path,ref,line,literal);
      if(!result)continue;
      if(result[0]==='missing'&&!literal&&argument&&!ref.includes('/')&&!scriptEnd.test(ref))
        result=['uncertain','命令参数可能来自当前任务，请核对实际输入或输出文件。'];
      if(result[0]!=='unreadable'&&resolvedReference(manager,skill,item.version,i+1,ref,result[0]))continue;
      const detail={line:i+1,reference:ref,snippet:snippet(lines[i],ref)};
      if(result[0]==='missing')trackCandidate(missing,detail);
      findings.push({result,detail,literal,folder});
    }
  }
  try {
    const mode=fs.lstatSync(item.path).mode&0o777;
    item.signature=mode+'-'+digest(item.path,(full,stat)=>{
      const matches=stat.isFile()&&missing.get(path.basename(full));
      if(matches){
        const relative=path.relative(item.path,full);
        if(relative!=='SKILL.md'&&simplePath(relative)&&!relative.split('/').slice(0,-1).some(part=>unrelatedDir.test(part))){
          for(const {name,suffix,candidates} of matches){
            if(relative!==name)candidates.push(relative+suffix);
          }
        }
      }
      if(stat.isSymbolicLink()){
        const local=path.resolve(path.dirname(full),fs.readlinkSync(full));
        if(!within(item.path,local)){
          if(!resolvedReference(manager,skill,item.version,undefined,path.relative(item.path,full),'uncertain'))
            links.push(['uncertain',full,'符号链接指向技能目录外，请手动核对。']);
        }
        else if(!fs.existsSync(full))links.push(['missing',full,'技能目录内的符号链接已断开。',{candidates:[]}]);
      }
    });
  }catch(error){add('unreadable',item.path,'未完成目录比对。'+error.message)}
  if(compatible){
    const confirmed=compatible.proposedHeader?.before&&skill.codexHeaderHash&&
      ['enabled','disabled'].includes(skill.codexStatus)&&item.signature?.endsWith('-'+skill.codexHeaderHash);
    if(!confirmed)add('legacy',file,compatible.notice,{proposedHeader:compatible.proposedHeader});
  }
  for(const {result,detail,literal,folder} of findings){
    if(!literal&&detail.candidates&&shorthand(declared,folder,detail.reference,detail.candidates))continue;
    add(result[0],file,result[1],detail);
  }
  for(const link of links)add(...link);
}

export function inspectEntry(manager,skill,ref,add) {
  const owner=manager.state.agents.find(a=>a.id===ref.agentId);
  const users=manager.state.agents.filter(agent=>agent.sourceDirs.some(dir=>within(dir,ref.path)));
  const expected='应指向 '+skill.path;
  if(!owner?.sourceDirs.some(dir=>within(dir,ref.path))||
    !manager.sharedRepoIds(owner.repoId).includes(skill.repoId)||ref.target!==skill.path){
    add('entry',ref.path,'共享入口的 Agent、来源仓库或登记目标与技能不符。'+expected);
    return;
  }
  try {
    manager.checkRef(ref);
  } catch(error){
    let current;
    try {
      const stat=fs.lstatSync(ref.path,{throwIfNoEntry:false});
      current=!stat?'入口缺失':stat.isSymbolicLink()?'当前指向 '+fs.readlinkSync(ref.path):'入口已被其他文件或目录占用';
    }catch{current='无法读取入口'}
    add('entry',ref.path,users.map(a=>a.name).join('、')+' · '+current+'，'+expected+'。'+error.message,{repair:true});
    return;
  }
  try{
    if(fs.realpathSync(ref.path)!==skill.path||identity(skill.path)!==skill.identity)
      throw Error('目标目录或身份已变化。');
  }catch(error){add('entry',ref.path,expected+'。'+error.message+' 请核对目录后重新扫描。')}
}

function comparisonGroups(items,catalog) {
  const issues=[];
  // Rechecks carry the short display name. Only the host catalog knows the plugin command.
  const plugins=new Map();
  for(const skill of catalog?.items??[]){
    if(skill.source!=='plugin')continue;
    const match=skill.name?.match(/^(.+):[^:]+$/);
    if(match)plugins.set(skill.id,{command:skill.name,namespace:match[1]});
  }
  const rules=[
    ['duplicate','signature','正文、附属文件、相对路径、链接及权限一致。'],
    ['name','name','正文中的技能名称相同，请核对用途。名称相同不代表内容一致。'],
    ['directory','slug','目录名相同，加载到同一位置时可能冲突。']
  ];
  for(const [kind,key,reason] of rules){
    const index=new Map();
    for(const item of items){
      if(!item[key]||key==='name'&&!item.parsed||item.exception)continue;
      const plugin=plugins.get(item.id);
      const name=key==='name'?(plugin?.command??item.name):(plugin?.namespace??'')+'\0'+item.slug;
      const value=key==='signature'?item.signature:name.normalize('NFC').toLowerCase();
      if(!index.has(value))index.set(value,[]);
      index.get(value).push(item);
    }
    for(const group of index.values()){
      if(group.length<2)continue;
      const different=kind==='name'&&new Set(group.map(i=>i.signature).filter(Boolean)).size>1;
      issues.push({kind,ids:group.map(i=>i.id),reason:different?'技能名称相同，但目录内容或权限存在差异，请分别核对。':reason,comparison:true});
    }
  }
  return issues;
}

const scanId=item=>'scan-'+createHash('sha256').update(JSON.stringify([item.repoId,item.path])).digest('hex');

function scanExceptions(manager,scope,managed) {
  const byPath=new Map(managed.map(s=>[s.path,s]));
  const issues=new Map();
  for(const issue of manager.state.importIssues||[]){
    if(!scope.has(issue.repoId)||byPath.has(issue.path))continue;
    const id=scanId(issue);
    issues.set(id,{...issue,id,readOnly:true,name:path.basename(issue.path)});
  }
  return [...issues.values()];
}

function inspectException(manager,skill,item,add) {
  const dir=skill.path,file=path.join(dir,'SKILL.md');
  const repo=manager.repo(skill.repoId);
  const roots=[repo.path,...manager.state.agents.filter(a=>a.repoId===skill.repoId).flatMap(a=>a.sourceDirs)];
  if(reserved(item.slug)){
    add('directory',dir,skill.error);
    return;
  }
  try{
    if(dir!==repo.path&&roots.some(r=>within(r,dir))&&fs.realpathSync(dir)===dir&&fs.lstatSync(file).isFile()){
      const bytes=readBody(dir);
      item.version=bodyVersion(bytes);
      const meta=parseSkillMetadata(bytes.toString('utf8'),file);
      item.name=meta.name;
      item.parsed=true;
      if(meta.notice)add('legacy',file,meta.notice);
      return;
    }
  }catch(error){
    if(!error.code){
      add('format',file,error.message);
      return;
    }
  }
  add('unreadable',dir,'上次扫描未完成，请检查后重新扫描。'+skill.error);
}

export function checkSkills(manager,{repoId,skillIds,compareWith=[]}={}) {
  const {state}=manager;
  if(skillIds!==undefined&&(!Array.isArray(skillIds)||!skillIds.length))throw Error('请选择需要检查的技能');
  if(!Array.isArray(compareWith))throw Error('复查范围无效');
  const ids=skillIds&&new Set(skillIds);
  const scope=new Set(repoId&&repoId!=='unified'?[manager.repo(repoId).id]:
    ids?state.repos.map(r=>r.id):state.unifiedRepoIds);
  if(!scope.size)throw Error('请选择要检查的仓库');
  const managed=[...state.skills,...(state.catalog?.items||[])].filter(s=>scope.has(s.repoId));
  const all=[...managed,...scanExceptions(manager,scope,managed)];
  const known=new Set(all.map(s=>s.id));
  const replacements=new Map();
  if(ids&&[...ids].some(id=>typeof id==='string'&&id.startsWith('scan-')&&!known.has(id))){
    for(const skill of managed){
      const old=scanId(skill);
      if(ids.delete(old)){ids.add(skill.id);replacements.set(skill.id,old)}
    }
  }
  if(ids&&[...ids].some(id=>!known.has(id)))throw Error('检查范围已变化，请重新选择仓库或技能。');
  const items=[],issues=[],paths=new Set();
  const entries=Map.groupBy(state.refs,ref=>ref.skillId);
  for(const skill of all){
    if(ids&&!ids.has(skill.id)||paths.has(skill.path))continue;
    paths.add(skill.path);
    const repo=manager.repo(skill.repoId);
    const item={id:skill.id,name:skill.name,slug:path.basename(skill.path),repoId:skill.repoId,repository:repo.name,
      category:skill.error?'扫描异常':skill.readOnly?skill.pluginName||'外部入口':categoryNames(manager,skill.categoryId,skill.repoId).join('/')||'未分类',
      path:skill.path,readOnly:!!skill.readOnly||!!skill.error,blocked:taskIssue(manager,skill),exception:!!skill.error};
    if(replacements.has(item.id))item.replaced=replacements.get(item.id);
    items.push(item);
    const add=(kind,file,reason,more)=>issues.push({kind,ids:[skill.id],path:file,reason,...more});
    if(item.exception)inspectException(manager,skill,item,add);
    else{
      inspectSkill(manager,skill,item,add);
      for(const ref of entries.get(skill.id)||[])inspectEntry(manager,skill,ref,add);
    }
  }
  const others=compareWith.filter(s=>typeof s?.id==='string'&&!ids?.has(s.id));
  if(others.some(s=>typeof s.name!=='string'||typeof s.slug!=='string'))throw Error('复查数据无效');
  issues.push(...comparisonGroups([...items,...others],state.catalog));
  return {items,issues,repoIds:ids?[...new Set(items.map(i=>i.repoId))]:[...scope],checkedAt:Date.now()};
}
