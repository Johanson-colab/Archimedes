// Opt-in live Codex check using synthetic data and an ephemeral native session.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const store = require('../electron/store.cjs');
const agent = require('../electron/agent.cjs');
const access = require('../electron/agent/research-app-access.cjs');
const { runCodex } = require('../electron/agent/codex-backend.cjs');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'archimedes-app-read-live-')));
  const dataStore = store.createWorkspaceStore(root), operations = [];
  try {
    const project = dataStore.createResearchProject({ name: 'Synthetic App read check', workspacePath: root });
    const library = dataStore.createLibrary({ projectId: project.id, name: 'Synthetic reading' });
    const marker = `fixture-${randomUUID()}`;
    dataStore.addPaper(library.id, { title: 'Synthetic agent memory fixture', abstract: `Verification marker: ${marker}. Synthetic data only.`, authors: [], source: 'fixture' });
    const prompt = 'Use only the read-only Research App tools: list Apps, search Library for "Synthetic agent memory fixture", and read that exact saved resource. Return its verification marker. Do not use shell, web, files, or other tools. This is a synthetic integration test.';
    const thread = dataStore.createResearchThread({ projectId: project.id, mode: 'standard', prompt });
    const task = dataStore.startTask({ prompt }), turn = dataStore.startResearchTurn({ threadId: thread.id, taskId: task.id, prompt, mode: 'standard' });
    const response = await runCodex({
      config: { backend: 'codex', binary: 'codex', permissionMode: 'read-only', model: '', effort: '' },
      workspace: root, thread: dataStore.getResearchThread(thread.id), turn, ephemeral: true, disableSharedEnvironment: true, timeoutMs: 120000,
      bindings: { get: () => null, save: () => {} }, researchAppReadInstructions: access.instructions,
      researchAppDynamicTools: access.toolDefinitions.map(item => ({ type: 'function', name: item.function.name, description: item.function.description, inputSchema: item.function.parameters })),
      invokeAppReadTool: async (name, args, signal) => {
        operations.push(name);
        const result = await agent.executeTool({ root, dataStore, threadId: thread.id, taskId: task.id, turnId: turn.id, appReadsAllowed: true, signal,
          call: { id: randomUUID(), function: { name, arguments: JSON.stringify(args) } } });
        return JSON.parse(result.content);
      },
      approve: async () => false,
    });
    assert.ok(response.includes(marker));
    for (const name of access.TOOL_NAMES) assert.ok(operations.includes(name));
    process.stdout.write(JSON.stringify({ backend: 'codex', ephemeral: true, syntheticOnly: true, passed: true, operations }) + '\n');
  } finally { dataStore.close(); fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
