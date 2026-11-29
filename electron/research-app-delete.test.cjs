const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createResearchAppRuntime, readApp } = require('./research-app-runtime.cjs');
const { createAppDeletion } = require('./research-app-delete.cjs');

function fixture(t, options = {}) {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'research-app-delete-')));
  const directory = path.join(workspace, 'research-apps', 'sample');
  const metadata = path.join(workspace, '.archimedes'), delivery = path.join(metadata, 'app-delivery', 'sample');
  for (const name of ['public', '.data', '.venv']) fs.mkdirSync(path.join(directory, name), { recursive: true });
  fs.mkdirSync(delivery, { recursive: true });
  fs.writeFileSync(path.join(directory, 'research-app.json'), JSON.stringify({ schemaVersion: 1, id: 'sample', name: 'Sample App', category: 'analysis', runtime: { kind: 'static', entry: 'public/index.html' } }));
  fs.writeFileSync(path.join(directory, 'public/index.html'), '<h1>Sample App</h1>');
  fs.writeFileSync(path.join(directory, '.data/results.csv'), 'important research data');
  fs.writeFileSync(path.join(directory, '.venv/environment.txt'), 'local environment');
  const records = require('./research-app-delivery-store.cjs'), app = readApp(workspace, 'sample');
  records.markVerified(app, { scope: 'host-http-and-browser', checks: [{ path: '/', passed: true }], browser: { passed: true } }, records.identity(app));
  const installation = { version: 1, apps: { sample: { fingerprint: 'old', pinned: true }, other: { fingerprint: 'keep', pinned: true } } };
  fs.writeFileSync(path.join(metadata, 'research-apps.json'), JSON.stringify(installation));
  fs.writeFileSync(path.join(workspace, 'external-data.csv'), 'outside App');
  const trash = path.join(workspace, 'mock-system-trash'); fs.mkdirSync(trash);
  const runtime = createResearchAppRuntime({ approve: async () => true });
  const notifications = [], deleted = [];
  const deletion = createAppDeletion({ runtime, approve: async () => true, changed: root => notifications.push(root), trash: async bundle => {
    const dest = path.join(trash, path.basename(bundle)); fs.renameSync(bundle, dest); deleted.push(dest);
  }, ...options });
  t.after(async () => { await runtime.shutdown(); fs.rmSync(workspace, { recursive: true, force: true }); });
  return { workspace, directory, metadata, delivery, runtime, deletion, deleted, notifications, installation };
}
const state = f => JSON.parse(fs.readFileSync(path.join(f.metadata, 'research-apps.json')));

test('deletion stops the real server, trashes code/data/history together and removes only this installation', async t => {
  const f = fixture(t);
  const run = await f.runtime.start(f.workspace, 'sample'); assert.equal(run.status, 'running');
  assert.equal((await fetch(run.url)).status, 200);
  assert.deepEqual(await f.deletion.deleteApp(f.workspace, 'sample'), { deleted: true });
  await assert.rejects(fetch(run.url));
  assert.equal(fs.existsSync(f.directory), false); assert.equal(fs.existsSync(f.delivery), false);
  assert.equal(f.runtime.list(f.workspace).length, 0);
  assert.deepEqual(state(f).apps, { other: f.installation.apps.other });
  assert.equal(fs.readFileSync(path.join(f.deleted[0], 'app/.data/results.csv'), 'utf8'), 'important research data');
  assert.ok(fs.existsSync(path.join(f.deleted[0], 'app/.venv/environment.txt')));
  assert.ok(fs.existsSync(path.join(f.deleted[0], 'delivery/verified.json')));
  assert.equal(fs.readFileSync(path.join(f.workspace, 'external-data.csv'), 'utf8'), 'outside App');
  const restore = JSON.parse(fs.readFileSync(path.join(f.deleted[0], 'restore.json')));
  assert.deepEqual(restore.installation, f.installation.apps.sample);
  assert.match(restore.instructions, /research-apps\/sample/);
  assert.deepEqual(f.notifications, [f.workspace]);
});

test('Cancel preserves the running App, source and installation without calling Trash', async t => {
  const f = fixture(t, { approve: async () => false });
  const run = await f.runtime.start(f.workspace, 'sample');
  assert.deepEqual(await f.deletion.deleteApp(f.workspace, 'sample'), { deleted: false });
  assert.equal((await fetch(run.url)).status, 200); assert.deepEqual(state(f), f.installation);
  assert.equal(f.deleted.length, 0); assert.equal(f.notifications.length, 0);
});

test('OS Trash failure restores all files, history and pinning without permanent deletion', async t => {
  const f = fixture(t, { trash: async () => { throw new Error('Trash unavailable'); } });
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'), /files and installation were restored/);
  assert.deepEqual(state(f), f.installation);
  assert.equal(fs.readFileSync(path.join(f.directory, '.data/results.csv'), 'utf8'), 'important research data');
  assert.ok(fs.existsSync(path.join(f.delivery, 'verified.json')));
  assert.deepEqual(fs.readdirSync(path.join(f.metadata, 'app-deletions')), []);
  assert.equal(f.notifications.length, 0);
});

test('broken and uninstalled drafts can be deleted without parsing their code or manifest', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.directory, 'research-app.json'), 'broken JSON');
  fs.writeFileSync(path.join(f.metadata, 'research-apps.json'), JSON.stringify({ version: 1, apps: {} }));
  await f.deletion.deleteApp(f.workspace, 'sample'); assert.equal(f.deleted.length, 1);
});

test('traversal IDs and linked App directories or metadata cannot redirect deletion', async t => {
  const f = fixture(t);
  for (const id of ['../sample', '/sample', '', 'a'.repeat(81)]) await assert.rejects(f.deletion.deleteApp(f.workspace, id), /Invalid Research App ID/);
  fs.symlinkSync(f.directory, path.join(f.workspace, 'research-apps/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'linked'), /Linked/);
  fs.renameSync(f.delivery, path.join(f.metadata, 'original-delivery'));
  fs.symlinkSync(path.join(f.metadata, 'original-delivery'), f.delivery, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'), /Linked/);
  assert.ok(fs.existsSync(f.directory)); assert.deepEqual(state(f), f.installation);
});

test('malformed installation records fail closed rather than overwriting other Apps', async t => {
  const f = fixture(t), file = path.join(f.metadata, 'research-apps.json'); fs.writeFileSync(file, '{bad');
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'));
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad'); assert.ok(fs.existsSync(f.directory));
});

test('pending mutations block deletion, and deletion approval blocks new mutations and duplicate deletes', async t => {
  let release, approve;
  const f = fixture(t, { approve: () => new Promise(resolve => { approve = resolve; }) });
  const operation = f.deletion.run(f.workspace, 'sample', () => new Promise(resolve => { release = resolve; }));
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'), /Finish the current App operation/);
  release(); await operation;
  const deleting = f.deletion.deleteApp(f.workspace, 'sample');
  await assert.rejects(f.deletion.run(f.workspace, 'sample', () => assert.fail('must not start')), /being deleted/);
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'), /being deleted/);
  approve(false); await deleting;
  assert.equal(await f.deletion.run(f.workspace, 'sample', () => 'unlocked'), 'unlocked');
});

test('a replaced App directory during confirmation is preserved and requires another decision', async t => {
  let approve;
  const f = fixture(t, { approve: () => new Promise(resolve => { approve = resolve; }) });
  const deleting = f.deletion.deleteApp(f.workspace, 'sample');
  fs.renameSync(f.directory, f.directory + '-original'); fs.mkdirSync(f.directory);
  approve(true); await assert.rejects(deleting, /directory changed/);
  assert.ok(fs.existsSync(f.directory)); assert.equal(f.deleted.length, 0);
});

test('rollback conflicts preserve the recovery bundle instead of discarding the original research data', async t => {
  let bundle;
  const f = fixture(t, { trash: async target => {
    bundle = target; fs.mkdirSync(f.directory); fs.writeFileSync(path.join(f.directory, 'replacement.txt'), 'new external file');
    throw new Error('Trash unavailable');
  } });
  await assert.rejects(f.deletion.deleteApp(f.workspace, 'sample'), /recovery files are preserved/);
  assert.equal(fs.readFileSync(path.join(bundle, 'app/.data/results.csv'), 'utf8'), 'important research data');
  assert.equal(fs.readFileSync(path.join(f.directory, 'replacement.txt'), 'utf8'), 'new external file');
  assert.deepEqual(state(f), f.installation);
});
