import {fileURLToPath} from 'node:url';

const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";

export function localCommand(root,command){
  const cli=fileURLToPath(new URL('./cli.mjs',import.meta.url));
  if([root,cli,process.execPath].some(s=>/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s)))
    throw Error('本地应用路径包含换行或控制字符，无法生成安全的调用命令。');
  return 'SKILLMANAGER_ROOT='+quote(root)+' '+quote(process.execPath)+' '+quote(cli)+' '+command;
}
