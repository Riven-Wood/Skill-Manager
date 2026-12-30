import fs from 'node:fs';
import path from 'node:path';
import {createHash, hash, randomUUID} from 'node:crypto';
import {readFlags} from './skill-files.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const textFormats = new Set(['md','txt','csv','json']);
const formats = new Set([...textFormats,'docx','pdf','xlsx']);
const taskLimit = 128 * 1024;
const textLimit = 512 * 1024;
const runs = manager => path.join(manager.root, 'workflow-runs');
const pad = number => String(number).padStart(2,'0');
const fingerprint = value => hash('sha256', JSON.stringify(value));
const stat = file => fs.lstatSync(file, {bigint:true, throwIfNoEntry:false});
const identity = s => s ? [s.dev,s.ino,s.birthtimeNs].join(':') : null;
const version = s => s?.isFile() && s.nlink===1n ? [identity(s),s.size,s.ctimeNs,s.mtimeNs].join(':') : null;
const changed = file => Error('核对时文件已变化，请重新检查 '+file);
const directoryError = dir => Error('目录缺失、被替换或指向链接，请核对 '+dir);

function directoryId(dir) {
  const s = stat(dir);
  if (!s?.isDirectory()) throw directoryError(dir);
  return identity(s);
}

// Every persisted path is reconstructed before use. A directory's contents
// may change freely, but moving a new tree into its place invalidates the run.
function checkDirs(manager, dir, ids) {
  const parts = path.relative(manager.root, dir).split(path.sep).filter(Boolean);
  if (parts.includes('..') || path.join(manager.root,...parts)!==dir ||
      ids.length!==parts.length+1 || fs.realpathSync(manager.root)!==manager.root)
    throw directoryError(dir);
  let current = manager.root;
  for (let i=0; i<ids.length; i++) {
    if (i) current = path.join(current,parts[i-1]);
    if (directoryId(current)!==ids[i]) throw directoryError(current);
  }
}

function checkSpace(manager, space, dir=space.path, ids=space.ids) {
  if (!uuid.test(space.id) || space.path!==path.join(runs(manager),space.id) ||
      space.taskPath!==path.join(space.path,'任务说明.md')) throw Error('执行目录或任务说明路径不符。');
  checkDirs(manager,dir,ids);
}

function locations(space, {index,number,format,token}) {
  if (!Number.isSafeInteger(index) || index<0 || index>=50 || !Number.isSafeInteger(number) ||
      number<1 || !formats.has(format) || !uuid.test(token)) throw Error('阶段序号、尝试编号或成果格式无效。');
  const dir = path.join(space.path,pad(index+1),pad(number)+'-'+token);
  return {path:dir, guidePath:path.join(dir,'阶段手册.md'), materialsDir:path.join(dir,'材料'),
    outputPath:path.join(dir,'成果.'+format)};
}

function checkAttempt(manager, space, files, materials=false) {
  const expected = locations(space,files);
  if (Object.keys(expected).some(key => files[key]!==expected[key]))
    throw Error('阶段文件路径与本次执行记录不符。');
  const ids = [...space.ids,space.stages[files.index],files.attemptId];
  if (materials) ids.push(files.materialsId);
  checkSpace(manager,space,materials?files.materialsDir:files.path,ids);
  return ids;
}

function checkText(text, label, limit) {
  if (typeof text!=='string' || !text.isWellFormed() || text.includes('\0') || !text.trim())
    throw Error(label+'须为非空的 UTF-8 文本。');
  if (Buffer.byteLength(text)>limit) throw Error(label+'不能超过 '+limit/1024+' KiB。');
}

// Stream the entire file even when the caller only displays the beginning.
// A timestamp detects changes during the read, never substitutes for its digest.
function scan(file, {text=false, preview=false, limit, optional=false, copyTo}={}) {
  const name = path.basename(file);
  let fd;
  try {
    const s = stat(file);
    if (!s) {
      if (optional) return null;
      throw Error('缺少文件「'+name+'」，请补齐后再试。');
    }
    const before = version(s);
    if (!before) throw Error('「'+name+'」必须是普通文件，不能使用目录、链接或其他特殊文件。');
    if (!s.size) throw Error('文件「'+name+'」为空。');
    if (limit && s.size>limit) throw Error('文件「'+name+'」超过 '+limit/1024+' KiB。');
    fd = fs.openSync(file,readFlags);
    const current = () => version(fs.fstatSync(fd,{bigint:true}));
    if (current()!==before) throw changed(file);
    const digest = createHash('sha256');
    const bytes = Buffer.allocUnsafe(64*1024);
    const decoder = text && new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    let length = 0, visible = false, body = '';
    for (;;) {
      const count = fs.readSync(fd,bytes,0,bytes.length,null);
      if (!count) break;
      const chunk = bytes.subarray(0,count);
      length += count;
      if (length>s.size) throw changed(file);
      digest.update(chunk);
      if (copyTo!==undefined) fs.writeFileSync(copyTo,chunk);
      if (decoder) {
        const part = decoder.decode(chunk,{stream:true});
        if (part.includes('\0')) throw Error('「'+name+'」含空字符，请核对文本格式。');
        if (part.trim()) visible = true;
        if (preview && length<=textLimit) body += part;
      }
    }
    if (decoder) {
      decoder.decode();
      if (!visible) throw Error('文件「'+name+'」没有可读正文。');
    }
    if (BigInt(length)!==s.size || current()!==before || version(stat(file))!==before)
      throw changed(file);
    const content = digest.digest('hex');
    const value = {path:file,stamp:fingerprint([identity(s),content]),size:length,
      mtimeMs:Number(s.mtimeNs)/1e6};
    if (text && preview) Object.assign(value,{text:body,truncated:length>textLimit});
    return {value,content,version:before};
  } catch (error) {
    if (error.code==='ERR_ENCODING_INVALID_ENCODED_DATA') throw Error('「'+name+'」不是有效的 UTF-8 文本。');
    if (error.code) throw Error('无法读取或复制「'+name+'」，请检查文件和权限。'+error.message);
    throw error;
  } finally {
    if (fd!==undefined) fs.closeSync(fd);
  }
}

function newDirectory(manager, dir, parents) {
  const op = {type:'runFile',dir,parents};
  checkDirs(manager,path.dirname(dir),parents);
  if (stat(dir)) throw Error('目录位置已被占用，请核对 '+dir);
  manager.record(op);
  checkDirs(manager,path.dirname(dir),parents);
  fs.mkdirSync(dir,{mode:0o700});
  op.id = directoryId(dir);
  manager.flushJournal();
  checkDirs(manager,dir,[...parents,op.id]);
  return op.id;
}

const staged = (manager,token) => path.join(runs(manager),'.pending-'+token);

// A hard link publishes a complete file exclusively. Persist its identity
// before publication so a crash cannot leave a partial result at the final path.
function publish(manager, file, parents, write) {
  const dir = path.dirname(file);
  checkDirs(manager,dir,parents);
  if (stat(file)) throw Error('文件已存在，未覆盖 '+file);
  const op = {type:'runFile',file,parents,token:randomUUID()};
  const tmp = staged(manager,op.token);
  manager.record(op);
  checkDirs(manager,dir,parents);
  const fd = fs.openSync(tmp,'wx',0o600);
  try {
    op.id = identity(fs.fstatSync(fd,{bigint:true}));
    const content = write(fd);
    fs.fsyncSync(fd);
    op.stamp = fingerprint([op.id,content]);
  } finally {
    fs.closeSync(fd);
  }
  manager.flushJournal();
  checkDirs(manager,dir,parents);
  const s = stat(tmp);
  if (!version(s) || identity(s)!==op.id) throw changed(tmp);
  try { fs.linkSync(tmp,file); }
  catch (error) {
    if (error.code==='EEXIST') throw Error('文件已存在，未覆盖 '+file);
    throw error;
  }
  checkDirs(manager,dir,parents);
  if (identity(stat(tmp))!==op.id || identity(stat(file))!==op.id) throw changed(file);
  fs.unlinkSync(tmp);
  if (scan(file).value.stamp!==op.stamp) throw changed(file);
  checkDirs(manager,dir,parents);
  return op.stamp;
}

function publishText(manager, file, parents, text) {
  return publish(manager,file,parents,fd=>{
    fs.writeFileSync(fd,text);
    return hash('sha256',text);
  });
}

export function createRunSpace(manager, id, task) {
  if (typeof id!=='string' || !uuid.test(id)) throw Error('执行标识无效。');
  checkText(task,'任务说明',taskLimit);
  const parent = runs(manager), dir = path.join(parent,id);
  const rootId = directoryId(manager.root);
  checkDirs(manager,manager.root,[rootId]);
  const parentId = stat(parent) ? directoryId(parent) : newDirectory(manager,parent,[rootId]);
  const ids = [rootId,parentId,newDirectory(manager,dir,[rootId,parentId])];
  const taskPath = path.join(dir,'任务说明.md');
  publishText(manager,taskPath,ids,task);
  return {id,path:dir,taskPath,ids,stages:{}};
}

export function createAttempt(manager, space, {index,number,format='md'}, makeGuide) {
  checkSpace(manager,space);
  const token = randomUUID();
  const files = {index,number,format,token,...locations(space,{index,number,format,token})};
  const dir = path.dirname(files.path);
  const guide = makeGuide({...files});
  checkText(guide,'阶段手册',textLimit);
  checkSpace(manager,space);
  const stageId = space.stages[index] ?? (stat(dir) ? directoryId(dir) : newDirectory(manager,dir,space.ids));
  const ids = [...space.ids,stageId];
  files.attemptId = newDirectory(manager,files.path,ids);
  const attemptIds = [...ids,files.attemptId];
  files.materialsId = newDirectory(manager,files.materialsDir,attemptIds);
  files.guideStamp = publishText(manager,files.guidePath,attemptIds,guide);
  checkDirs(manager,files.materialsDir,[...attemptIds,files.materialsId]);
  space.stages[index] = stageId;
  return files;
}

export function readTask(manager, space) {
  checkSpace(manager,space);
  const {path,stamp,text,size} = scan(space.taskPath,{text:true,preview:true,limit:taskLimit}).value;
  checkSpace(manager,space);
  return {path,stamp,text,size};
}

export function readGuide(manager, space, files) {
  checkAttempt(manager,space,files);
  const guide = scan(files.guidePath,{text:true,preview:true,limit:textLimit}).value;
  checkAttempt(manager,space,files);
  if (guide.stamp!==files.guideStamp) throw Error('阶段手册已修改或替换，请恢复原件或重新执行本阶段。');
  return guide.text;
}

export function readOutput(manager, space, files, {preview=false}={}) {
  checkAttempt(manager,space,files);
  const output = scan(files.outputPath,{text:textFormats.has(files.format),preview,optional:true});
  checkAttempt(manager,space,files);
  return output?.value ?? null;
}

export function writeOutput(manager, space, files, text) {
  if (!textFormats.has(files.format)) throw Error('该格式的成果请通过访达放入指定位置。');
  checkText(text,'成果',textLimit);
  readGuide(manager,space,files);
  const ids = checkAttempt(manager,space,files,true);
  publishText(manager,files.outputPath,ids.slice(0,-1),text);
  readGuide(manager,space,files);
}

function validMaterial(name) {
  return typeof name==='string' && !!name.trim() && name.isWellFormed() && [...name].length<=100 &&
    !name.startsWith('.') && !/[/\\:\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name);
}

function inputStamp(paths, stamps) {
  return fingerprint(paths.map((file,i)=>[path.basename(file),stamps[i]]));
}

export function readInputs(manager, space, files, required) {
  if (!Array.isArray(required) || required.length>10 || !required.every(validMaterial) ||
      new Set(required.map(name=>name.normalize('NFC').toLowerCase())).size!==required.length)
    throw Error('必需材料的文件名无效或重复。');
  readGuide(manager,space,files);
  checkAttempt(manager,space,files,true);
  const paths = required.map(name=>path.join(files.materialsDir,name));
  const inputs = paths.map(file=>scan(file));
  checkAttempt(manager,space,files,true);
  readGuide(manager,space,files);
  paths.forEach((file,i)=>{
    if (version(stat(file))!==inputs[i].version) throw changed(file);
  });
  return {paths,stamp:inputStamp(paths,inputs.map(input=>input.value.stamp))};
}

export function copyMaterials(manager, space, fromFiles, toFiles, required) {
  if (fromFiles.index!==toFiles.index || fromFiles.number>=toFiles.number ||
      fromFiles.format!==toFiles.format) throw Error('只能在同一阶段另存修订稿时复制材料。');
  const source = readInputs(manager,space,fromFiles,required);
  readGuide(manager,space,toFiles);
  const ids = checkAttempt(manager,space,toFiles,true);
  const observed = [];
  const copies = source.paths.map(file=>{
    const target = path.join(toFiles.materialsDir,path.basename(file));
    return publish(manager,target,ids,fd=>{
      checkAttempt(manager,space,fromFiles,true);
      const input = scan(file,{copyTo:fd});
      observed.push(input.value.stamp);
      return input.content;
    });
  });
  const result = readInputs(manager,space,toFiles,required);
  if (inputStamp(source.paths,observed)!==source.stamp ||
      inputStamp(result.paths,copies)!==result.stamp ||
      readInputs(manager,space,fromFiles,required).stamp!==source.stamp)
    throw Error('复制期间必需材料已变化，请重新核对后另存。');
  return result;
}

function journalLocation(manager, op) {
  const full = op.dir ?? op.file;
  const parts = path.relative(runs(manager),full).split(path.sep).filter(Boolean);
  if (path.join(runs(manager),...parts)!==full) return false;
  const [id,stage,attempt,leaf,name] = parts;
  if (parts.length && !uuid.test(id)) return false;
  if (parts.length===2 && op.file) return stage==='任务说明.md';
  if (parts.length>=2 && !/^(?:0[1-9]|[1-4]\d|50)$/.test(stage)) return false;
  if (parts.length>=3 && (!/^\d{2,}-/.test(attempt) || !uuid.test(attempt.slice(attempt.indexOf('-')+1)))) return false;
  if (op.dir) return parts.length<=3 || (parts.length===4 && leaf==='材料');
  if (parts.length===4) return leaf==='阶段手册.md' || [...formats].some(format=>leaf==='成果.'+format);
  return parts.length===5 && leaf==='材料' && validMaterial(name);
}

// Only undo files still owned by this transaction. A moved or edited result
// stays where the user left it, even if that keeps the enclosing folder.
export function undoRunFile(manager, op) {
  const warning = '阶段文件恢复时无法核实原件，已保留现场。请核对 '+(op.dir ?? op.file);
  try {
    if (!journalLocation(manager,op)) return warning;
    if (op.dir) {
      checkDirs(manager,path.dirname(op.dir),op.parents);
      if (!stat(op.dir)) return;
      if (directoryId(op.dir)!==op.id) return warning;
      if (!fs.readdirSync(op.dir).length) fs.rmdirSync(op.dir);
      return;
    }
    if (!uuid.test(op.token)) return warning;
    const tmp = staged(manager,op.token);
    checkDirs(manager,path.dirname(op.file),op.parents);
    const s = stat(tmp), target = stat(op.file);
    if (s) {
      if (!s.isFile() || identity(s)!==op.id || !op.stamp) return warning+' 和 '+tmp;
      if (s.nlink===1n) {
        if (scan(tmp).value.stamp!==op.stamp) return warning+' 和 '+tmp;
      } else if (s.nlink!==2n || !target?.isFile() || identity(target)!==op.id) return warning+' 和 '+tmp;
      fs.unlinkSync(tmp);
    }
    if (!target) return;
    if (!target.isFile() || identity(target)!==op.id || !op.stamp) return warning;
    const current = scan(op.file);
    if (current.value.stamp!==op.stamp) return warning;
    checkDirs(manager,path.dirname(op.file),op.parents);
    if (version(stat(op.file))!==current.version) return warning;
    fs.unlinkSync(op.file);
  } catch (error) {
    return warning+'。'+error.message;
  }
}
