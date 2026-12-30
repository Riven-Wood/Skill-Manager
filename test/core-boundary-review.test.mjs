import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skills-boundary-')));
  const source = path.join(home, 'agent');
  fs.mkdirSync(source);
  const manager = new Manager({home, root: path.join(home, 'manager')});
  t.after(() => {
    manager.close();
    fs.rmSync(home, {recursive: true, force: true});
  });
  return {home, source, manager};
}
function writeSkill(dir, name) {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '# ' + name + '\n\nTest skill.');
}
test('discovery imports explicit skill links and preserves external category trees', t => {
  const {home, source, manager} = fixture(t);
  const elsewhere = path.join(home, 'elsewhere');
  writeSkill(path.join(elsewhere, 'one'), 'one');
  writeSkill(path.join(elsewhere, 'two'), 'two');
  fs.symlinkSync(elsewhere, path.join(source, 'group'));
  fs.symlinkSync(path.join(elsewhere, 'one'), path.join(source, 'direct'));
  manager.connectAgent('example', {sourceDirs: [source]});
  assert.deepEqual(manager.state.skills.map(s => s.name), ['one']);
  assert.equal(fs.lstatSync(path.join(elsewhere, 'two')).isDirectory(), true);
  assert.equal(fs.lstatSync(path.join(elsewhere, 'one')).isDirectory(), true);
  assert.equal(manager.state.importIssues[0].path, path.join(source, 'group'));
});
test('metadata reads only bounded regular files inside the skill', t => {
  const {home, source, manager} = fixture(t);
  writeSkill(path.join(source, 'valid'), 'valid');
  writeSkill(path.join(home, 'outside'), 'private');
  for (const name of ['link', 'oversize']) fs.mkdirSync(path.join(source, name));
  fs.symlinkSync(path.join(home, 'outside', 'SKILL.md'), path.join(source, 'link', 'SKILL.md'));
  const large = path.join(source, 'oversize', 'SKILL.md');
  fs.writeFileSync(large, ''); fs.truncateSync(large, 50 * 1024 * 1024);
  manager.connectAgent('example', {sourceDirs: [source]});
  assert.deepEqual(manager.state.skills.map(s => s.name), ['valid']);
  assert.equal(manager.state.importIssues.length, 2);
  assert.ok(manager.state.importIssues.some(x => x.error.includes('500 KB')));
  assert.ok(manager.state.importIssues.some(x => x.error.includes('目录外')));
});
test('a relocated source parent cannot redirect scan or repair writes', t => {
  const {home, source, manager} = fixture(t);
  writeSkill(path.join(source, 'one'), 'one');
  manager.connectAgent('example', {sourceDirs: [source]});
  fs.renameSync(source, path.join(home, 'original'));
  const replacement = path.join(home, 'elsewhere');
  writeSkill(path.join(replacement, 'two'), 'two');
  fs.symlinkSync(replacement, source);
  assert.throws(() => manager.scan(), /位置已变化/);
  const preview = manager.previewReferenceRepair({repoId: 'default'});
  assert.equal(preview.items[0].repairable, false);
  assert.equal(fs.existsSync(path.join(replacement, 'one')), false);
  assert.equal(fs.lstatSync(path.join(replacement, 'two')).isDirectory(), true);
});
test('claim returns agent context once and persists only verification data across restart', t => {
  const {home, source, manager} = fixture(t);
  writeSkill(path.join(source, 'one'), 'one');
  manager.connectAgent('example', {sourceDirs: [source]});
  const category = manager.createCategory({repoId: 'default', name: 'Tests'});
  const batch = manager.claim('example', 'session');
  assert.equal(batch.categories[0].id, category.id);
  assert.match(batch.skills[0].excerpt, /Test skill/);
  manager.close();
  const reopened = new Manager({home, root: path.join(home, 'manager')});
  try {
    const stored = reopened.state.batches[0];
    assert.equal(stored.categories, undefined);
    assert.deepEqual(Object.keys(stored.skills[0]).sort(), ['hash', 'id', 'revision']);
    const result = reopened.applyClassification({batchId: batch.id, lease: batch.lease,
      assignments: [{skillId: batch.skills[0].id, categoryId: category.id}]});
    assert.equal(result.count, 1);
    assert.throws(() => reopened.failBatch(batch.id, batch.lease, 'late failure'), /租约无效/);
    assert.equal(reopened.state.batches[0].status, 'done');
  } finally { reopened.close(); }
});
