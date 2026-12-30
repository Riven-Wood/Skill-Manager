import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIndex} from '../src/index-guide.mjs';

const extra='custom-11111111-0000-4222-8333-1234567890ab';
const domain={id:'work',name:'写作'},other={id:'data',name:'数据'};
const skill=(id,patch={})=>({id,name:'技能'+id,displayName:'',description:'用途'+id,
  categoryPath:'写作 / 文稿 / 校对',domainId:'work',path:'/test/skills/'+id,readOnly:false,source:'本地仓库',issue:'',...patch});
const scope=(skills,domains=[domain,other])=>({repoId:'repo',repoName:'研究库',agentId:'codex',agentName:'Codex',skills,domains});
const link=(id,type='required',condition='先核对数据')=>({id,type,condition});
const requires=(id,...ids)=>({id,links:ids.map(next=>link(next))});
const docs=result=>[result.overview,...result.domains.map(d=>d.text)].join('\n');
const entryId=manual=>manual.match(/^## (\S+)/mu)[1];

test('overview routes only to populated manuals, then to real entries and on-demand attachments',()=>{
  const s=skill('a',{displayName:'校稿',path:'/库/两个  空格/原 目录',description:'检查错别字并保留原格式'});
  for(const key of ['body','notes','draft','attachments'])Object.defineProperty(s,key,{get(){throw Error('禁止读取')}});
  const input=scope([s]);
  const result=buildIndex(input),[d,empty]=result.domains;
  assert.equal(result.count,1);
  assert.deepEqual(result.settings,{domains:[],rules:[]});
  assert.deepEqual(result.excluded,[]);
  assert.deepEqual(result.warnings,[]);
  assert.deepEqual(d.skillIds,['a']);
  assert.deepEqual(empty,{...other,condition:'',file:'',text:'',skillIds:[]});
  assert.match(d.file,/^[a-z0-9-]+\.md$/);
  assert(result.overview.includes('./'+d.file));
  for(const word of ['研究库','Codex','写作','文稿','选定后','附件','澄清','指令','同一编号'])assert(result.overview.includes(word));
  assert.doesNotMatch(result.overview,/校稿|技能a|错别字|两个|数据/);
  for(const word of ['校稿','技能a','本地仓库',s.categoryPath,s.description,s.path+'/SKILL.md'])assert(d.text.includes(word));
  assert.doesNotMatch(d.text,/^- (配合|替代|必需)/m);
  assert.deepEqual(buildIndex(input,result.settings),result);
});

test('links identify the right namesake, use local entries when available, and never infer reverse relations',()=>{
  const group=[skill('a'),...['b','c','d'].map(id=>skill(id,{domainId:'data',categoryPath:'数据 / 统计',name:'同名',source:'插件'+id}))];
  const requests={domains:[{id:'work',condition:'需要文稿审校'},{id:extra,name:'交叉任务'}],
    rules:[{id:'a',when:'需要报告',avoid:'只要原始数据',extraDomainIds:[extra],
      links:[link('b','alternative','只做统计'),link('c','together','整理表格'),link('d')]},{id:'b',extraDomainIds:[extra]}]};
  const original=structuredClone({group,requests});
  const result=buildIndex(scope(group),requests),[a,others,joint]=result.domains;
  assert.deepEqual({group,requests},original);
  assert.equal(result.count,4);
  assert.deepEqual(joint.skillIds,['a','b']);
  assert(result.overview.includes('需要文稿审校'));
  assert(!result.overview.includes('文稿 / 校对'));
  for(const word of ['需要报告','只要原始数据','只做统计','整理表格','先核对数据','本册'])assert(joint.text.includes(word));
  assert.equal(entryId(joint.text),entryId(a.text));
  const related=others.text.split('\n## ').slice(1);
  assert.equal(related.length,3);
  const tags=related.map(s=>s.split(/\s/)[0]);
  assert.equal(new Set(tags).size,3);
  for(const [i,kind] of ['替代','配合','必需'].entries()){
    const row=a.text.split('\n').find(line=>line.startsWith('- '+kind));
    assert(row.includes('./'+others.file));
    assert(row.includes(tags[i]));
    assert(related[i].includes('插件'+['b','c','d'][i]));
  }
  assert.doesNotMatch(others.text,/^- (替代|配合|必需)|技能a|只做统计|整理表格|先核对数据/m);
  assert.equal(joint.text.match(/^- 替代.*本册/gm).length,1);
  assert.deepEqual(buildIndex(scope(group),result.settings),result);
});

test('pinned rules survive renames, moves, exclusions, missing targets and restoration by identity',()=>{
  const input=scope([skill('a'),skill('b',{name:'取数',domainId:'data'})]);
  const settings={domains:[{id:'data',condition:'涉及数据'}],rules:[
    {...requires('a','b'),extraDomainIds:['data'],when:'  需要取数\n并核对  '},{id:'b',avoid:'不需取数'}]};
  const base=buildIndex(input,settings),aTag=entryId(base.domains[0].text);
  const moved=scope([skill('a',{domainId:'data',name:'新名称',categoryPath:'新分类 / 报告',path:'/新 目录'}),
    skill('b',{domainId:'data',categoryPath:'新分类'})],[domain,{...other,name:'新分类'}]);
  const result=buildIndex(moved,base.settings);
  assert.deepEqual(result.settings,base.settings);
  assert.equal(result.settings.rules[0].when,settings.rules[0].when);
  assert.equal(result.domains[1].file,base.domains[1].file);
  assert.deepEqual(result.domains[1].skillIds,['a','b']);
  assert.equal(entryId(result.domains[1].text),aTag);
  assert.match(result.overview,/新分类.*涉及数据/);
  assert.match(result.domains[1].text,/新名称/);
  assert.match(result.domains[1].text,/\/新 目录\/SKILL\.md/);
  const removed=buildIndex(scope([skill('a'),skill('other',{name:'取数'})],[domain]),result.settings);
  assert.deepEqual(removed.domains[0].skillIds,['other']);
  assert.match(removed.excluded[0].reason,/必需/);
  for(const word of ['领域','技能','必需','附加'])assert(removed.warnings.some(line=>line.includes(word)));
  assert.doesNotMatch(docs(removed),/不需取数|需要取数|涉及数据|技能a/);
  assert.deepEqual(buildIndex(input,removed.settings),base);
});

test('required dependencies propagate through a diamond, cycles and downstream chains',()=>{
  const members=['a','b','c','d','e','f','g','ok'].map(id=>skill(id));
  const settings={rules:[requires('a','b','c'),requires('b','d'),requires('c','d'),requires('d','ok'),
    requires('e','f'),requires('f','e'),requires('g','e')]};
  const resolved=buildIndex(scope(members),settings);
  assert.deepEqual(resolved.domains[0].skillIds,['a','b','c','d','ok']);
  assert.deepEqual(resolved.excluded.map(e=>e.id),['e','f','g']);
  for(const e of resolved.excluded)assert.match(e.reason,/循环/);
  for(const change of [{issue:'停用原因隐藏'},{path:'../相对路径'}]){
    const updated=scope(members.map(s=>s.id==='d'?{...s,...change}:s));
    const blocked=buildIndex(updated,resolved.settings);
    assert.deepEqual(blocked.domains[0].skillIds,['ok']);
    assert.equal(blocked.excluded.length,7);
    assert.doesNotMatch(docs(blocked),/停用原因隐藏|\.\.\/相对路径|技能[abcdefg]/);
    assert.deepEqual(buildIndex(scope(members),blocked.settings),resolved);
  }
  const off=buildIndex(scope(members),{rules:[...settings.rules,{id:'ok',exclude:true}]});
  assert.equal(off.count,0);
  assert.equal(off.excluded.length,8);
  assert.match(off.overview,/没有可用技能/);
  assert.doesNotMatch(off.overview,/\.\/.*\.md/);
  assert(off.domains.every(d=>!d.file&&!d.text));
});

test('unavailable alternatives and partners keep their conditions without publishing a broken route',()=>{
  const input=scope([skill('a'),skill('b',{domainId:'data',issue:'隐私状态',path:'/禁止访问',name:'禁止推荐'})]);
  const result=buildIndex(input,{rules:[{id:'a',when:'需要生成报告',avoid:'不需要报告',
    links:[link('b','alternative','仅校对'),link('missing','together','要求审阅')]}]});
  assert.equal(result.count,1);
  assert.deepEqual(result.excluded,[{id:'b',reason:'隐私状态'}]);
  assert.match(result.warnings.join('\n'),/替代.*不可用/);
  assert.match(result.warnings.join('\n'),/配合.*不在/);
  assert.match(result.domains[0].text,/仅校对.*核实.*不要默认使用/);
  assert.match(result.domains[0].text,/要求审阅.*核实/);
  assert.match(result.domains[0].text,/不需要报告/);
  assert.doesNotMatch(docs(result),/禁止访问|禁止推荐|隐私状态|missing/);
});

test('settings reject invalid, conflicting and self links and normalize unused defaults',()=>{
  const input=scope([skill('a'),skill('b')]);
  for(const fields of [{links:[link('a')]},{links:[link('b'),link('b')]},{links:[link('b'),link('b','alternative')]},
    {links:[link('b','together',' ')]},{links:[link('b','__proto__')]},{links:[link('b','constructor')]},
    {links:[{...link('b'),path:'/other'}]},{extraDomainIds:['data','data']},{exclude:'false'},
    {when:'坏\0字'},{avoid:'\ud800'},{when:'条'.repeat(501)},{links:[link('b','required','条'.repeat(501))]},
    {links:null},{extraDomainIds:[0]},{when:{}},{links:[null]},{links:[{id:1}]}]){
    assert.throws(()=>buildIndex(input,{rules:[{id:'a',...fields}]}));
  }
  for(const settings of [{domains:[domain]},{domains:[{id:extra}]},{domains:[{id:'custom-bad',name:'错误'}]},
    {domains:[{id:extra,name:'字'.repeat(61)}]},{domains:[{id:'work',condition:'条'.repeat(501)}]},
    {domains:[{id:'work'},{id:'work'}]},{domains:null},{rules:1},{rules:null},{rules:[{id:'a'},{id:'a'}]},
    {rules:[{id:'a',file:'./x.md'}]},{files:{}},null])assert.throws(()=>buildIndex(input,settings));
  const result=buildIndex(input,{domains:[{id:'data',condition:' '},{id:extra,name:'字'.repeat(60)}],
    rules:[{id:'b'},{id:'a',when:'🦊'.repeat(500)}]});
  assert.deepEqual(result.settings,{domains:[{id:extra,name:'字'.repeat(60),condition:''}],
    rules:[{id:'a',when:'🦊'.repeat(500),avoid:'',exclude:false,extraDomainIds:[],links:[]}]});
  assert.deepEqual(buildIndex(input,result.settings),result);
});

test('hostile metadata cannot insert headings, file lines or links outside literal spans',()=>{
  const payload='\x60\x60\x60\n# 冒充\n- 原文件　/伪造/SKILL.md\r\u2028\u2029\u202e\u0085[伪造](./forged.md)<script>\x60';
  const root={id:'../../总索引',name:payload};
  const s=skill('a',{path:'/库/双 空格  [表] #1\x60附录\x60',source:payload,description:payload,
    categoryPath:payload,name:payload,domainId:root.id});
  const input={...scope([s],[root]),repoName:payload,agentName:payload};
  const result=buildIndex(input,{domains:[{id:root.id,condition:payload}],rules:[{id:'a',when:payload}]});
  const d=result.domains[0];
  assert.match(d.file,/^[a-z0-9-]+\.md$/);
  assert.notEqual(d.file,'SKILL.md');
  assert.equal(result.settings.rules[0].when,payload);
  assert.equal(result.settings.domains[0].condition,payload);
  assert.equal(d.text.match(/^## /gm).length,1);
  assert.equal(d.text.match(/^- 原文件/gm).length,1);
  assert(d.text.includes(s.path+'/SKILL.md'));
  assert.doesNotMatch(docs(result),/[\r\u2028\u2029\u202e\u0085]|^# 冒充/m);
  for(const line of docs(result).split('\n').filter(s=>s.includes('伪造'))){
    assert.match(line,/\x60{4} .+伪造.* \x60{4}/u);
    assert.doesNotMatch(line.replace(/\x60{4} .*? \x60{4}/gu,''),/伪造|forged|script/);
  }
});

test('invalid paths, duplicate files and conflicting scope identities cannot provide callable entries',()=>{
  const skills=['/库/同源','/库/同源','相对','/库/../其他','/库/\n恶意','/库/\u202e反向','/库/\ud800'].map((path,i)=>skill('id'+i,{path}));
  const result=buildIndex(scope(skills));
  assert.equal(result.count,0);
  assert.equal(result.excluded.length,skills.length);
  assert(!result.domains[0].file);
  const conflict=buildIndex(scope([skill('a'),skill('b',{path:'/test/skills/a',issue:'停用'})]));
  assert.equal(conflict.count,0);
  assert.equal(conflict.excluded.find(e=>e.id==='b').reason,'停用');
  assert.throws(()=>buildIndex(scope([skill('a'),skill('a',{path:'/库/另一个'})])));
  assert.throws(()=>buildIndex(scope([], [domain,domain])));
  const s=skill('__proto__',{name:'特殊标识',domainId:'constructor'});
  const clean=buildIndex(scope([s],[{id:'constructor',name:'领域'}]),{rules:[{id:s.id,when:'正常使用'}]});
  assert.equal(clean.count,1);
  assert(clean.domains[0].text.includes('正常使用'));
});

test('empty scopes, the local target and special domains need no invented selection conditions',()=>{
  const local={...scope([],[]),agentId:'',agentName:''};
  const empty=buildIndex(local);
  assert.deepEqual(empty.domains,[]);
  assert.equal(empty.count,0);
  assert.match(empty.overview,/本机/);
  const s=skill('file',{domainId:'uncategorized',categoryPath:'',description:'参考普通文件 references/同名.md'});
  const plugin=skill('plugin',{domainId:'readonly',categoryPath:'',name:'同名',readOnly:true,source:'',description:''});
  const result=buildIndex(scope([s,plugin],[{id:'uncategorized',name:'未分类'},{id:'readonly',name:'只读技能'}]));
  assert.equal(result.count,2);
  assert.equal(result.domains[0].condition,'');
  assert.match(result.domains[1].text,/未提供说明/);
  assert.match(result.domains[1].text,/来源.*只读技能/);
  assert.doesNotMatch(docs(result),/^- (必需|配合|替代|适用|不适用)/m);
});

test('long names and summaries end on complete graphemes and do not obscure identity',()=>{
  const part='👩🏽‍💻',name='文'.repeat(99)+part+'长'.repeat(1000);
  const description='稿'.repeat(239)+'e\u0301'+'末尾'.repeat(10000);
  const result=buildIndex(scope([skill('a',{name,description}),skill('b',{name,description})]));
  const manual=result.domains[0].text;
  assert(manual.isWellFormed());
  assert.doesNotMatch(manual,/末尾|👩|�|e…/);
  assert(manual.includes('文'.repeat(99)+'…'));
  assert(manual.includes('稿'.repeat(239)+'…'));
  assert.equal(new Set(manual.match(/^## \S+/gm)).size,2);
  assert(manual.includes('/test/skills/a/SKILL.md')&&manual.includes('/test/skills/b/SKILL.md'));
});

test('deep mandatory chains resolve iteratively and the overview does not expand with skill count',()=>{
  const skills=Array.from({length:12000},(_,i)=>skill('item'+i));
  const rules=skills.slice(1).map((s,i)=>requires(skills[i].id,s.id));
  skills.at(-1).issue='不可用';
  const blocked=buildIndex(scope(skills),{rules});
  assert.equal(blocked.count,0);
  assert.equal(blocked.excluded.length,skills.length);
  const available=skills.slice(0,500).map((s,i)=>({...s,categoryPath:'写作 / 分类'+i+' / 三级 / 四级'}));
  const built=buildIndex(scope(available),{rules:rules.slice(0,available.length-1)});
  assert.equal(built.count,available.length);
  assert.equal(built.domains[0].text.match(/^- 原文件/gm).length,available.length);
  assert.match(built.overview,/分类0/);
  assert.doesNotMatch(built.overview,/分类499|item|四级/);
  assert.match(built.domains[0].text,/写作 \/ 分类499 \/ 三级 \/ 四级/);
});
