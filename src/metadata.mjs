import {parseDocument} from 'yaml';

// Compatibility is confined to metadata extraction; callers keep the original bytes.
export function parseSkillMetadata(body,file){
  const fail=message=>{throw Error(`${message}\n文件：${file}`)};
  if(Buffer.byteLength(body)>512000)fail('SKILL.md 超过 500 KB');
  const text=body.replace(/^\uFEFF/,'');
  const match=text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if(!match){
    // Only recognize a Markdown document with an explicit title and descriptive paragraph.
    // Broken/unclosed YAML frontmatter is never treated as legacy Markdown.
    const title=text.match(/^# +([^\r\n]+)\r?\n/);
    if(!title)fail('缺少有效 YAML 头部或 Markdown 标题');
    const lines=text.slice(title[0].length).split(/\r?\n/);let paragraph=[];
    for(const line of lines){
      if(!line.trim()||/^\s*#/.test(line)){if(paragraph.length)break;continue}
      if(/^\s*(?:[-*+] |\d+\. |```|~~~|>)/.test(line))break;
      paragraph.push(line.trim());
    }
    if(!paragraph.length)fail('旧式 Markdown 技能缺少说明段落');
    const name=title[1].trim(),description=paragraph.join(' ');
    const proposedHeader={before:'',after:['---','name: '+JSON.stringify(name),'description: '+JSON.stringify(description),'---',''].join('\n')};
    return {name,description,body,proposedHeader,notice:'已兼容读取旧式 Markdown：名称和说明取自标题与首段，原文件未改写。'};
  }
  let doc=parseDocument(match[1],{uniqueKeys:true}),notice=null,proposedHeader;
  if(doc.errors.length&&doc.errors.every(e=>e.code==='BLOCK_AS_IMPLICIT_KEY')){
    const lines=match[1].split('\n'),changed=new Set();
    for(const error of doc.errors){
      const index=error.linePos?.[0]?.line-1;
      const field=lines[index]?.match(/^(name|description):[ \t]+([^\r]+)\r?$/);
      if(!field)continue;
      const value=field[2].trim();
      // Quote only a single-line plain string containing a colon-space. Quoted strings,
      // collections, tags, anchors, block scalars and comments still follow standard YAML.
      if(!/:\s/.test(value)||/^[\[\]{}'"|>!&*#?%,@`]/.test(value)||/\s#/.test(value))continue;
      lines[index]=`${field[1]}: ${JSON.stringify(value)}`;changed.add(index);
    }
    if(changed.size){
      const candidate=parseDocument(lines.join('\n'),{uniqueKeys:true});
      if(!candidate.errors.length){
        doc=candidate;notice='已兼容读取含未转义冒号的描述字段，原文件未改写。';
        proposedHeader={before:match[0],after:match[0].replace(match[1],()=>lines.join('\n'))};
      }
    }
  }
  if(doc.errors.length)fail(`YAML 无效：${doc.errors[0].message}`);
  let m;try{m=doc.toJS({maxAliasCount:50})}catch(e){fail(`YAML 无效：${e.message}`)}
  if(!m||typeof m.name!=='string'||typeof m.description!=='string')fail('技能的 name 和 description 必须是文本');
  return {name:m.name,description:m.description,body,notice,...(proposedHeader?{proposedHeader}:{})};
}
