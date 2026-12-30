import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Manager} from '../src/core.mjs';

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-storage-')));
  const manager = new Manager({home, root: path.join(home, 'store')});
  const source = path.join(home, 'Shared');
  fs.mkdirSync(source);
  t.after(() => {
    manager.close();
    fs.rmSync(home, {recursive: true, force: true});
  });
  return {manager, home, source};
}

function writeSkill(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test\n---\nBody`);
  fs.writeFileSync(path.join(dir, 'guide.txt'), 'first');
  return dir;
}

test('switching agents releases only their own former classification lease', t => {
  const {manager, home, source} = fixture(t);
  writeSkill(source, 'example');
  manager.connectAgent('one', {sourceDirs: [source]});
  manager.connectAgent('two', {sourceDirs: [path.join(home, 'other')]});
  const next = manager.createRepo('Next');
  const batch = manager.claim('one', 'old');
  const skillId = batch.skills[0].id;
  manager.bindAgent('one', next.id);
  assert.throws(() => manager.applyClassification({
    batchId: batch.id, lease: batch.lease, assignments: [{skillId, categoryPath: ['Old']}]
  }), /失效/);
  assert.equal(manager.snapshot().categories.length, 0);
  const replacement = manager.claim('two', 'new');
  assert.equal(replacement.skills[0].id, skillId);
  manager.bindAgent('one', 'default');
  manager.bindAgent('one', next.id);
  assert.equal(manager.applyClassification({
    batchId: replacement.id, lease: replacement.lease, assignments: [{skillId, categoryPath: ['Kept']}]
  }).count, 1);
});

test('a replaced destination directory blocks switching and leaves links and lease intact', t => {
  const {manager, source} = fixture(t);
  const original = writeSkill(source, 'original');
  manager.connectAgent('one', {sourceDirs: [source]});
  const before = fs.realpathSync(original);
  const next = manager.createRepo('Next');
  const target = writeSkill(next.path, 'destination');
  manager.scan();
  const batch = manager.claim('one', 'old');
  fs.renameSync(target, target + '-moved');
  writeSkill(next.path, 'destination');
  assert.throws(() => manager.bindAgent('one', next.id), /身份|变化/);
  assert.equal(fs.realpathSync(original), before);
  assert.equal(fs.existsSync(path.join(source, 'destination')), false);
  assert.equal(manager.snapshot().agents[0].repoId, 'default');
  assert.equal(manager.applyClassification({
    batchId: batch.id, lease: batch.lease, assignments: [{skillId: batch.skills[0].id, categoryPath: ['StillValid']}]
  }).count, 1);
});

test('a case alias of the same loading directory cannot bind to a second repository', t => {
  const {manager, home, source} = fixture(t);
  const alias = path.join(home, 'shared');
  if (!fs.existsSync(alias)) return t.skip('case-sensitive volume');
  manager.connectAgent('one', {sourceDirs: [source]});
  const next = manager.createRepo('Next');
  assert.throws(() => manager.connectAgent('two', {sourceDirs: [alias], repoId: next.id}), /共享加载目录/);
  manager.connectAgent('two', {sourceDirs: [alias]});
  writeSkill(source, 'example');
  manager.scan();
  assert.equal(manager.snapshot().refs.length, 1);
  assert.throws(() => manager.bindAgent('two', next.id), /共享加载目录/);
});

test('the stored spelling of a legacy shared source remains valid across new connections', t => {
  const {manager, home, source} = fixture(t);
  const alias = path.join(home, 'shared');
  if (!fs.existsSync(alias)) return t.skip('case-sensitive volume');
  manager.connectAgent('one', {sourceDirs: [source]});
  manager.tx(() => { manager.state.agents[0].sourceDirs = [alias]; });
  writeSkill(source, 'example');
  manager.scan();
  const before = manager.snapshot().refs;
  const next = manager.createRepo('Next');
  assert.throws(() => manager.connectAgent('two', {sourceDirs: [source], repoId: next.id}), /共享加载目录/);
  manager.connectAgent('two', {sourceDirs: [source]});
  assert.deepEqual(manager.snapshot().refs, before);
  assert.throws(() => manager.bindAgent('two', next.id), /共享加载目录/);
});

test('reopening a legacy in-flight lease after a switch cannot edit the previous repository', t => {
  const {manager, home, source} = fixture(t);
  writeSkill(source, 'example');
  manager.connectAgent('one', {sourceDirs: [source]});
  manager.connectAgent('two', {sourceDirs: [path.join(home, 'other')]});
  const next = manager.createRepo('Next');
  const batch = manager.claim('one', 'old');
  const skillId = batch.skills[0].id;
  manager.bindAgent('one', next.id);
  manager.tx(() => {
    manager.state.batches[0].status = 'running';
    manager.state.jobs[0].status = 'running';
  });
  manager.close();
  const reopened = new Manager({home, root: path.join(home, 'store')});
  t.after(() => reopened.close());
  assert.throws(() => reopened.applyClassification({
    batchId: batch.id, lease: batch.lease, assignments: [{skillId, categoryPath: ['Old']}]
  }), /失效/);
  assert.throws(() => reopened.failBatch(batch.id, batch.lease, 'late'), /租约无效/);
  assert.equal(reopened.claim('two', 'new').skills[0].id, skillId);
  assert.equal(reopened.snapshot().categories.length, 0);
});

test('a shared source reports a broken entry once and shares newly found skills once', t => {
  const {manager, source} = fixture(t);
  for (const agentId of ['one', 'two']) manager.connectAgent(agentId, {sourceDirs: [source]});
  const invalid = writeSkill(source, 'invalid');
  fs.writeFileSync(path.join(invalid, 'SKILL.md'), 'invalid');
  writeSkill(manager.repo('default').path, 'example');
  assert.deepEqual(manager.scan().issues.map(issue => issue.path), [invalid]);
  const before = manager.snapshot();
  assert.equal(before.refs.length, 1);
  const shared = path.join(source, 'example');
  assert.equal(fs.realpathSync(shared), before.skills[0].path);
  fs.writeFileSync(path.join(shared, 'guide.txt'), 'other');
  manager.scan();
  const after = manager.snapshot();
  assert.notEqual(after.skills[0].hash, before.skills[0].hash);
  assert.equal(after.skills[0].revision, before.skills[0].revision + 1);
  assert.deepEqual(after.refs, before.refs);
  assert.deepEqual(after.jobs, before.jobs);
});
