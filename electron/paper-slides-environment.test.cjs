const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { createEnvironment, download, baseEnvironment } = require('./paper-slides-environment.cjs');

function fixture(t, hook) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-environment-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const assets = path.join(dir, 'assets'), tools = path.join(dir, 'bin'), modules = path.join(dir, 'modules');
  for (const folder of [assets, tools, path.join(modules, 'pptxgenjs')]) fs.mkdirSync(folder, { recursive: true });
  for (const file of ['python3', 'node', 'soffice']) fs.writeFileSync(path.join(tools, file), 'fixture');
  for (const file of ['probe.py', 'preview.py', 'requirements.txt', 'package-lock.json', 'NotoSansSC[wght].ttf']) fs.writeFileSync(path.join(assets, file), 'fixture');
  fs.writeFileSync(path.join(modules, 'pptxgenjs/package.json'), '{}');
  const calls = [], notifications = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    if (hook) { const value = await hook(command, args, options); if (value !== undefined) return value; }
    if (args[0]?.endsWith('probe.py')) { if (command !== path.join(tools, 'python3')) throw new Error('not a fixture interpreter'); return JSON.stringify({ version: [3, 12, 12], packages: { requests: true, dotenv: true, PIL: true, markitdown: true, pypdfium2: true } }); }
    if (args[0] === '-p') return '{"major":22}';
    if (args[0] === '--version') return 'LibreOffice 26.8';
    if (args[0] === '-e' && args[1].startsWith('for (const p') && !fs.existsSync(path.join(options.env.NODE_PATH, 'pptxgenjs/package.json'))) throw new Error('modules missing');
    if (args[0]?.endsWith('preview.py')) {
      for (const file of ['check.pdf', 'slide-001.png']) fs.writeFileSync(path.join(args[2], file), 'conversion fixture');
    }
    return '';
  };
  const manager = createEnvironment({ root: path.join(dir, 'runtime'), platform: 'linux', arch: 'x64', run, fetchImpl: () => assert.fail('compatible tools should be reused'), environment: { PATH: tools, NODE_PATH: modules, MINERU_API_TOKEN: 'must-not-reach-setup', WANDB_API_KEY: 'must-not-reach-setup' }, assetRoot: assets,
    runtimeManifest: { version: 'test', platforms: { 'linux-x64': {} }, fonts: [{ file: 'NotoSansSC[wght].ttf' }] }, changed: state => notifications.push(state),
  });
  return { manager, calls, notifications, dir, tools };
}

test('existing compatible tools require conversion verification before readiness, then reuse a valid certificate', async t => {
  const f = fixture(t);
  assert.equal((await f.manager.inspect()).status, 'needs-setup');
  assert.throws(() => f.manager.launchEnvironment(), /Prepare/);
  assert.equal((await f.manager.prepare()).status, 'ready');
  const count = f.calls.length;
  assert.equal((await f.manager.inspect()).status, 'ready'); assert.equal(f.calls.length, count + 2);
  const env = f.manager.launchEnvironment();
  assert.equal(env.ARCHIMEDES_SLIDES_PYTHON, path.join(f.tools, 'python3'));
  assert.equal(env.MINERU_API_TOKEN, undefined); assert.equal(env.WANDB_API_KEY, undefined);
  assert.ok(f.calls.some(call => call.args[0]?.endsWith('preview.py')));
  assert.ok(f.notifications.some(state => state.stage === 'Verifying PPTX → PDF → image'));
  fs.appendFileSync(path.join(f.tools, 'soffice'), 'changed');
  assert.throws(() => f.manager.launchEnvironment(), /Prepare/);
});

test('failed conversion never certifies a runtime', async t => {
  const f = fixture(t, (_command, args) => { if (args[0]?.endsWith('preview.py')) throw new Error('Converter failed'); });
  await assert.rejects(f.manager.prepare(), /Converter failed/);
  assert.equal(f.manager.status().status, 'failed'); assert.equal(fs.existsSync(f.manager.recordPath), false);
  assert.throws(() => f.manager.launchEnvironment(), /Prepare/);
});

test('removing a Python dependency invalidates readiness even when the executable is unchanged', async t => {
  let broken = false;
  const f = fixture(t, (_command, args) => { if (broken && args[0]?.endsWith('probe.py')) return JSON.stringify({ version: [3, 12, 12], packages: { pypdfium2: false } }); });
  await f.manager.prepare(); broken = true;
  assert.equal((await f.manager.inspect()).status, 'needs-setup');
  assert.equal(fs.existsSync(f.manager.recordPath), false);
});

test('setup can be cancelled and concurrent callers share a single preparation', async t => {
  let reached, enter = new Promise(resolve => { reached = resolve; });
  const f = fixture(t, (_command, args, options) => {
    if (args[0]?.endsWith('preview.py')) return new Promise((_, reject) => { reached(); options.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); });
  });
  const first = f.manager.prepare(), second = f.manager.prepare();
  const done = Promise.allSettled([first, second]); await enter;
  assert.equal((await f.manager.inspect()).status, 'preparing'); f.manager.cancel();
  const results = await done; assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(f.manager.status().status, 'needs-setup');
  assert.equal(f.calls.filter(call => call.args[0]?.endsWith('preview.py')).length, 1);
  assert.equal(fs.existsSync(f.manager.recordPath), false);
});

test('downloads verify SHA-256 and remove failed partial archives', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slides-download-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const value = Buffer.from('verified fixture'), destination = path.join(root, 'engine.zip');
  const asset = { url: 'https://example.invalid/engine.zip', sha256: createHash('sha256').update(value).digest('hex') };
  const options = { fetchImpl: async () => ({ ok: true, body: [value] }), progress: () => {} };
  await download(asset, destination, options); assert.deepEqual(fs.readFileSync(destination), value);
  fs.rmSync(destination);
  await assert.rejects(download({ ...asset, sha256: '0'.repeat(64) }, destination, options), /checksum/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('dependency installation excludes vault keys and Codex-private runtime paths', () => {
  const env = baseEnvironment({ PATH: ['/usr/bin', '/Users/test/.cache/codex-runtimes/private/bin', '/opt/homebrew/bin'].join(path.delimiter), MINERU_API_TOKEN: 'secret', OPENAI_API_KEY: 'secret', HOME: '/Users/test' });
  assert.doesNotMatch(env.PATH, /codex-runtimes/); assert.equal(env.OPENAI_API_KEY, undefined); assert.equal(env.MINERU_API_TOKEN, undefined);
});
