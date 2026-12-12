const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");
const assert = require("node:assert/strict");

test("App IPC resolves only the sender window's active workspace", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-app-ipc-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = fs.realpathSync(directory), other = path.join(root, "other"); fs.mkdirSync(other);
  const source = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const start = source.indexOf("  const researchAppWorkspace =");
  const end = source.indexOf('  ipcMain.handle("plugins:set-enabled"', start);
  const handlers = new Map(), calls = [], dialogs = [];
  let deletionOptions, response = 1;
  const runtime = Object.fromEntries(["list", "status", "start", "stop", "install", "pin", "remove"].map((method) => [method, (...args) => { calls.push({ method, args }); return method === 'status' ? { status: 'running' } : method; }]));
  new Function("fs", "BrowserWindow", "workspaceForWindow", "ipcMain", "researchAppRuntime", "createResearchAppSetup", "createAppAgent", "agentBackendConfig", "nativeAgent", "researchAppRuntimeOptions", "researchAppDelivery", "require", "runWindowAgent", "dialog", "windowIconPath", "app", "store", source.slice(start, end))(
    fs, { fromWebContents: (sender) => sender, getAllWindows: () => [{ workspace: root }] }, (owner) => owner?.workspace,
    { handle: (name, handler) => handlers.set(name, handler) }, runtime, () => ({ setup: (...args) => { calls.push({ method: 'setup', args }); return 'setup'; } }),
    () => ({ run: (...args) => { calls.push({ method: 'agent', args }); return 'agent'; } }), {}, {}, {}, undefined,
    name => { if (name.includes('research-app-records')) return { recordConversation: (...args) => calls.push({ method: 'record-conversation', args }), publish: (...args) => { calls.push({ method: 'publish-context', args }); return 'publish-context'; } }; if (name.includes('research-app-delete')) return { createAppDeletion: options => { deletionOptions = options; return { run: (_root, _id, task) => task(), deleteApp: (...args) => { calls.push({ method: 'delete', args }); return 'delete'; } }; } }; if (name.includes('research-app-frontend')) return { createFrontend: () => ({ build: async () => ({ built: true }) }) }; if (name.includes('research-app-repair')) return { createAppRepair: () => async () => {} }; assert.match(name, /research-app-delivery/); return { createDelivery: () => ({ validate: (...args) => { calls.push({ method: 'validate', args }); return 'validate'; }, cancel: (...args) => { calls.push({ method: 'cancel-validation', args }); return 'cancel-validation'; }, restore: (...args) => { calls.push({ method: 'restore', args }); return 'restore'; } }) }; },
    ({ run }) => run({}), { showMessageBox: async (_owner, options) => { dialogs.push(options); return { response }; } }, () => '/brand/icon.png', { isPackaged: false }, { researchAppReadScope: projectId => { if (projectId !== 'current-project') throw new Error('Project scope is unavailable.'); return { projectId, userId: 'local-user' }; } },
  );
  assert.equal(handlers.size, 14);
  for (const [name, handler] of handlers) {
    await assert.rejects(async () => handler({ sender: { workspace: root } }, { workspace: other, id: "test" }), /active workspace/);
    await assert.rejects(async () => handler({ sender: {} }, { workspace: root, id: "test" }), /active workspace/);
    const result = await handler({ sender: { workspace: root } }, { workspace: root, id: 'test', pinned: true, projectId: 'current-project', prompt: 'Explain', backend: 'codex', record: { id: 'summary', title: 'Summary', kind: 'resource', text: 'Saved' } });
    if (name === 'research-apps:status') assert.deepEqual(result, { status: 'running' });
    else assert.equal(result, name.split(':')[1]);
  }
  assert.ok(calls.every((call) => call.args[0] === root));
  response = 0;
  assert.equal(await deletionOptions.approve({ root, directory: '/project/research-apps/sample', name: 'Sample', language: 'en' }), false);
  const confirmation = dialogs.at(-1);
  assert.deepEqual(confirmation.buttons, ['Cancel', 'Move to Trash']);
  assert.equal(confirmation.defaultId, 0); assert.equal(confirmation.cancelId, 0);
  assert.equal(confirmation.icon, '/brand/icon.png');
  response = 1;
  assert.equal(await deletionOptions.approve({ root, directory: '/project/research-apps/sample', name: 'Sample', language: 'zh' }), true);
  assert.deepEqual(dialogs.at(-1).buttons, ['取消', '移入废纸篓']);
});
