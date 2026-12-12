const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const external = require('./agent/external-backend.cjs');
const originalNative = external.runNative;
let nativeHandler;
external.runNative = options => nativeHandler(options);
const agent = require('./agent.cjs');
const store = require('./store.cjs');
const config = require('./model-config.cjs');
const fixtureSafeStorage = require('./test-support/safe-storage.cjs');
const exec = promisify(execFile);
test.after(() => { external.runNative = originalNative; });
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-agent-read-')));
  const dataStore = store.createWorkspaceStore(root);
  const project = dataStore.createResearchProject({ name: 'App access', workspacePath: root });
  const library = dataStore.createLibrary({ projectId: project.id, name: 'Reading' });
  dataStore.addPaper(library.id, { title: 'Memory fixture paper', abstract: 'Fixture evidence.', authors: [], source: 'fixture' });
  t.after(() => { dataStore.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, dataStore, options: { dataStore, workspace: root, projectId: project.id, origin: 'research', mode: 'standard', autoBuildGraph: false, capabilities: { write: 'ask', command: 'ask' } } };
}

test('API Work turn discovers, searches and reads saved App evidence through audited read-only tools', async t => {
  const f = fixture(t), previousFetch = global.fetch;
  config.initializeModelConfig(f.root, fixtureSafeStorage);
  config.saveModelConfig({ provider: 'custom', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-model', apiKey: 'fixture-only' });
  let count = 0, resource;
  global.fetch = async (_url, options) => {
    const body = JSON.parse(options.body), names = body.tools.map(item => item.function.name);
    assert.ok(names.includes('search_research_app_content'));
    let name, args;
    if (count === 0) { name = 'list_research_apps'; args = {}; }
    if (count === 1) { name = 'search_research_app_content'; args = { app_id: 'library', query: 'Memory' }; }
    if (count === 2) {
      resource = JSON.parse(body.messages.at(-1).content).items[0].resource_id;
      name = 'read_research_app_content'; args = { app_id: 'library', resource_id: resource };
    }
    if (count === 3) assert.match(body.messages.at(-1).content, /Fixture evidence/);
    count++;
    return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ choices: [{ finish_reason: name ? 'tool_calls' : 'stop', message: name ? { role: 'assistant', content: '', tool_calls: [{ id: `call-${count}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: 'The saved Library record says: Fixture evidence.' } }] }) };
  };
  try {
    const result = await agent.runAgent({ ...f.options, prompt: 'Read the saved Memory paper in my Library.' });
    assert.equal(result.status, 'completed'); assert.equal(count, 4);
    const calls = f.dataStore.getResearchThread(result.threadId).events.filter(e => e.type === 'tool_result');
    assert.equal(calls.length, 3); assert.ok(calls.every(e => e.payload.status === 'completed'));
    await assert.rejects(agent.executeTool({ root: f.root, dataStore: f.dataStore, threadId: result.threadId, call: { id: 'denied', function: { name: 'list_research_apps', arguments: '{}' } } }), /unavailable on this surface/);
  } finally { global.fetch = previousFetch; }
});

test('Codex receives direct App read tools even in Standard/read-only mode, without experiment writes', async t => {
  const f = fixture(t);
  nativeHandler = async options => {
    assert.equal(options.experimentDynamicTools.length, 0);
    assert.equal(options.researchAppDynamicTools.length, 3);
    assert.match(options.researchAppReadInstructions, /read-only/);
    const result = await options.invokeAppReadTool('search_research_app_content', { app_id: 'library', query: 'Memory' });
    assert.equal(result.items[0].title, 'Memory fixture paper');
    await assert.rejects(options.invokeAppReadTool('write_artifact', { path: 'bad', content: 'bad' }), /unavailable/);
    return 'Saved Library inspected.';
  };
  const result = await agent.runAgent({ ...f.options, prompt: 'Read Library', externalBackend: { backend: 'codex', permissionMode: 'read-only' } });
  assert.equal(result.status, 'completed'); assert.match(result.response, /Library inspected/);
});

for (const backend of ['claude', 'opencode']) test(`${backend} reads saved App content through a scoped per-turn CLI, then its bridge expires`, async t => {
  const f = fixture(t); let connection;
  nativeHandler = async options => {
    const match = options.researchAppReadInstructions.match(/Command prefix: .*'([^']+connection\.json)'/);
    assert.ok(match); connection = match[1];
    const cli = path.join(__dirname, 'agent/experiment-bridge-cli.cjs');
    const result = await exec(process.execPath, [cli, connection, 'search_research_app_content', JSON.stringify({ app_id: 'library', query: 'Memory' })]);
    assert.equal(JSON.parse(result.stdout).items[0].title, 'Memory fixture paper');
    return 'Saved App record retrieved.';
  };
  const result = await agent.runAgent({ ...f.options, prompt: 'Read Library', externalBackend: { backend, permissionMode: 'ask' } });
  assert.equal(result.status, 'completed'); assert.equal(fs.existsSync(connection), false);
  assert.ok(f.dataStore.getResearchThread(result.threadId).events.some(e => e.type === 'tool_result' && e.payload.name === 'search_research_app_content'));
});
