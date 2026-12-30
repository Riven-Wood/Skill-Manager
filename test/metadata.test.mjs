import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';

function fixture(t,body){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-metadata-'))),source=path.join(base,'source'),dir=path.join(source,'sample');
  fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'SKILL.md'),body);fs.writeFileSync(path.join(dir,'resource.txt'),'preserved');
  let m=new Manager({root:path.join(base,'data'),home:base});
  t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
  return {get m(){return m},source,dir,base,restart(){m.close();m=new Manager({root:path.join(base,'data'),home:base})}};
}

test('unquoted description colon imports verbatim, survives rescans and can be classified',t=>{
  const description='Use when the user needs Chinese legal work in the AI 治理 domain: AI 应用登记、算法安全评估。';
  const body=`---\nname: sample\ndescription: ${description}\n---\n# Sample\n正文。\n`;
  const f=fixture(t,body);f.m.connectAgent('a',{sourceDirs:[f.source]});let s=f.m.snapshot().skills[0];
  assert.equal(s.description,description);assert.match(s.metadataNotice,/兼容/);assert.equal(f.m.readSkill(s.id),body);
  const backup=f.m.snapshot().refs[0].backup;assert.equal(fs.readFileSync(path.join(backup,'SKILL.md'),'utf8'),body);
  f.m.scan();f.restart();const b=f.m.claim('a','session');
  f.m.applyClassification({batchId:b.id,lease:b.lease,assignments:[{skillId:s.id,categoryPath:['法律','AI 治理']}]});
  assert.equal(fs.readFileSync(path.join(f.dir,'SKILL.md'),'utf8'),body);assert.equal(fs.readFileSync(path.join(f.dir,'resource.txt'),'utf8'),'preserved');
  f.m.editSkill(s.id,body.replace(`description: ${description}`,`description: ${JSON.stringify(description)}`));
  assert.equal(f.m.snapshot().skills[0].metadataNotice,null);
});

test('legacy Markdown derives display metadata without adding YAML to the file',t=>{
  const body='# 待办管家 Skill\n\n## 功能描述\n查询案件的待办事项和期限。\n\n## 使用场景\n每天查看。\n';
  const f=fixture(t,body);f.m.connectAgent('a',{sourceDirs:[f.source]});const s=f.m.snapshot().skills[0];
  assert.equal(s.name,'待办管家 Skill');assert.equal(s.description,'查询案件的待办事项和期限。');assert.match(s.metadataNotice,/Markdown/);
  f.m.scan();f.restart();assert.equal(f.m.readSkill(s.id),body);assert.equal(fs.readFileSync(path.join(f.dir,'SKILL.md'),'utf8'),body);
});

for(const [name,header] of [
  ['unclosed quote','name: sample\ndescription: "unclosed: string'],
  ['duplicate key','name: sample\nname: other\ndescription: text: detail'],
  ['nested object','name: sample\ndescription:\n  kind: value'],
  ['unclosed frontmatter','name: sample\ndescription: sample\n# Body']
])test(`unsupported malformed metadata is not silently accepted: ${name}`,t=>{
  const body=`---\n${header}${name==='unclosed frontmatter'?'':'\n---\n# Body'}`;const f=fixture(t,body);
  f.m.connectAgent('a',{sourceDirs:[f.source]});assert.equal(f.m.snapshot().importIssues.length,1);assert.ok(f.m.snapshot().importIssues[0].error.includes(path.join(f.dir,'SKILL.md')));
  assert.equal(f.m.snapshot().skills.length,0);assert.equal(fs.lstatSync(f.dir).isDirectory(),true);assert.equal(fs.readFileSync(path.join(f.dir,'SKILL.md'),'utf8'),body);
});

test('valid YAML block scalars retain standard YAML semantics',t=>{
  const f=fixture(t,'---\nname: sample\ndescription: |\n  第一行: 说明\n  第二行\n---\n# Body');f.m.connectAgent('a',{sourceDirs:[f.source]});const s=f.m.snapshot().skills[0];
  assert.equal(s.description,'第一行: 说明\n第二行\n');assert.equal(s.metadataNotice,null);
});

test('installed runtime interpreter links survive import and category moves without touching targets',async t=>{
  const f=fixture(t,'---\nname: sample\ndescription: Runtime skill\n---\n# Sample');
  const executable=path.join(f.base,'external-python');fs.writeFileSync(executable,'#!/bin/sh\nprintf "runtime-ok"\n',{mode:0o755});
  const bin=path.join(f.dir,'.venv/bin');fs.mkdirSync(bin,{recursive:true});fs.symlinkSync(executable,path.join(bin,'python3'));fs.symlinkSync('python3',path.join(bin,'python'));
  f.m.connectAgent('a',{sourceDirs:[f.source]});const s=f.m.snapshot().skills[0],c=f.m.createCategory({repoId:s.repoId,name:'Runtime'});f.m.moveSkill(s.id,c.id);f.m.scan();f.restart();
  assert.equal(fs.realpathSync(path.join(bin,'python')),executable);assert.equal(fs.readlinkSync(path.join(bin,'python3')),executable);
  const {execFileSync}=await import('node:child_process');assert.equal(execFileSync(path.join(bin,'python'),{encoding:'utf8'}),'runtime-ok');
  assert.equal(fs.readFileSync(executable,'utf8'),'#!/bin/sh\nprintf "runtime-ok"\n');
});

test('relative links escaping a skill remain rejected instead of changing target on migration',t=>{
  const f=fixture(t,'---\nname: sample\ndescription: Sample\n---\n# Sample');fs.writeFileSync(path.join(f.base,'outside.txt'),'outside');fs.symlinkSync('../../outside.txt',path.join(f.dir,'escape'));
  f.m.connectAgent('a',{sourceDirs:[f.source]});assert.match(f.m.snapshot().importIssues[0].error,/链接/);assert.equal(f.m.snapshot().skills.length,0);assert.equal(fs.readFileSync(path.join(f.base,'outside.txt'),'utf8'),'outside');assert.equal(fs.lstatSync(f.dir).isDirectory(),true);
});
