const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { test } = require("node:test");
const store = require("./store.cjs");
const agent = require("./agent.cjs");
const model = require("./model-config.cjs");
const { registerLibraryReads } = require("./ipc/library.cjs");
const { DatabaseSync } = require("node:sqlite");
const { spawnTerminalCommand } = require("./terminal-shell.cjs");
const { randomUUID } = require("node:crypto");
const { createWorkspaceIpc, isWorkspaceDataChannel } = require("./workspace-context.cjs");
const runRegistry = require("./runtime/active-runs.cjs");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-store-owner-")));
  const a = path.join(root, "a"), b = path.join(root, "b"), executionA = path.join(root, "executionA"); fs.mkdirSync(a); fs.mkdirSync(b); fs.mkdirSync(executionA);
  t.after(() => { store.closeAllWorkspaces(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, a, b, executionA };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

function reproductionHandlers(workspaceForEvent, operations) {
  const handlers = new Map();
  const ipcMain = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent });
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const from = main.indexOf("  const reproductionScope ="), to = main.indexOf('  ipcMain.handle("reproduction:plan",', from);
  new Function("scope", `with(scope) { ${main.slice(from, to)} }`)({
    ...runRegistry, ipcMain, store, stoppingResearch: false, presentReproduction: value => value,
    localIdentity: { localIdentity: () => ({ userId: "local-user" }) },
    resolveWorkspace: fs.realpathSync, windowWorkspaces: new Map(),
    workspaceForWindow: () => undefined, BrowserWindow: { fromWebContents: () => ({}) },
    reproductionEnv: { values: () => ({}) }, repoNameFromUrl: () => "research",
    getActiveModelConfig: () => ({ provider: "openrouter" }),
    modelConfig: { getActiveModelConfig: () => ({ provider: "openrouter" }) },
    REMOTE_STOP_UNCONFIRMED: "Stop requested. Check the SSH host to confirm the remote process has exited.",
    Notification: { isSupported: () => false },
    ...operations,
  });
  return handlers;
}

test("an in-flight window request retains its database through another selection and its window close", async t => {
  const f = fixture(t), handlers = new Map(), gate = deferred();
  const a = store.createWorkspaceStore(f.a), b = store.createWorkspaceStore(f.b);
  const ipc = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: event => event.dataRoot });
  ipc.handle("delayed-save", async () => { await gate.promise; return store.saveTask({ prompt: "Origin A", response: "Delayed A", status: "completed" }); });
  const pending = handlers.get("delayed-save")({ dataRoot: f.a });
  b.saveTask({ prompt: "Origin B", response: "B only", status: "completed" });
  a.close(); gate.resolve(); await pending;
  assert.deepEqual(store.createWorkspaceStore(f.a).getSnapshot().tasks.map(task => task.prompt), ["Origin A"]);
  assert.deepEqual(b.getSnapshot().tasks.map(task => task.prompt), ["Origin B"]);
});

test("library read handlers resolve identical paper and project IDs in the invoking window's database", t => {
  const roots = fixture(t);
  const initial = store.createWorkspaceStore(roots.a);
  const project = initial.createResearchProject({ name: "Shared project" });
  const library = initial.listLibraries(project.id)[0];
  const paper = initial.addPaper(library.id, { title: "Shared paper" });
  initial.close();
  fs.cpSync(path.join(roots.a, ".archimedes"), path.join(roots.b, ".archimedes"), { recursive: true });

  const handlers = new Map();
  const ipc = createWorkspaceIpc({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store,
    workspaceForEvent: event => event.dataRoot,
  });
  registerLibraryReads(ipc, store);
  for (const [root, key] of [[roots.b, "copy"], [roots.a, "original"]]) {
    const owner = store.createWorkspaceStore(root);
    owner.setPaperBibliography(paper.id, { citekey: key });
  }
  for (const [dataRoot, key] of [[roots.a, "original"], [roots.b, "copy"]]) {
    const event = { dataRoot, sender: {} };
    assert.ok(handlers.get("library:list-projects")(event).some(row => row.project_id === project.id));
    assert.ok(handlers.get("library:list")(event, { projectId: project.id }).some(row => row.id === library.id));
    assert.equal(handlers.get("library:list-papers")(event, { libraryId: library.id })[0].citekey, key);
    assert.equal(handlers.get("library:get-bibliography")(event, { paperId: paper.id }).citekey, key);
    assert.throws(() => handlers.get("library:list-papers")(event, {}), /library ID and a short search query/);
  }
});

test("canonical aliases share one data store and same-ID runtime identities remain distinct across roots", t => {
  const f = fixture(t), alias = path.join(f.root, "alias"); fs.symlinkSync(f.a, alias, process.platform === "win32" ? "junction" : "dir");
  const a = store.createWorkspaceStore(f.a), otherName = store.createWorkspaceStore(alias), b = store.createWorkspaceStore(f.b);
  assert.equal(a, otherName); assert.equal(a.workspace, fs.realpathSync(f.a));
  assert.notEqual(a.runtimeThreadId("same-thread"), b.runtimeThreadId("same-thread"));
  assert.throws(() => a.openWorkspace(f.b), /different data workspace/);
});

test("reopening a restored directory uses its replacement database", t => {
  const { root, a, b } = fixture(t);
  const original = store.createWorkspaceStore(a);
  original.saveTask({ prompt: "Original A", response: "", status: "completed" });
  const replacement = store.createWorkspaceStore(b);
  replacement.saveTask({ prompt: "Restored A", response: "", status: "completed" });
  replacement.close();

  const originalDirectory = path.join(root, "original");
  fs.renameSync(a, originalDirectory);
  fs.renameSync(b, a);

  const restored = store.createWorkspaceStore(a);
  assert.notEqual(restored, original);
  assert.deepEqual(restored.getSnapshot().tasks.map(task => task.prompt), ["Restored A"]);
  restored.saveTask({ prompt: "Saved after restore", response: "", status: "completed" });
  restored.close();
  assert.deepEqual(store.createWorkspaceStore(a).getSnapshot().tasks.map(task => task.prompt).sort(), ["Restored A", "Saved after restore"]);
  assert.deepEqual(store.createWorkspaceStore(originalDirectory).getSnapshot().tasks.map(task => task.prompt), ["Original A"]);
});

test("a profile rename updates both stores on use without opening an unavailable directory", t => {
  const { root, a, b } = fixture(t);
  const ownerA = store.createWorkspaceStore(a), ownerB = store.createWorkspaceStore(b);
  const projectA = ownerA.listResearchProjects().at(0).id;
  const projectB = ownerB.listResearchProjects().at(0).id;
  const profile = { userId: "local-user", displayName: "Local user", deviceId: "local-device", deviceName: "This device" };
  const temporarilyUnavailable = path.join(root, "unavailable");
  fs.renameSync(b, temporarilyUnavailable);
  t.after(() => store.setLocalIdentity(profile));

  store.setLocalIdentity({ ...profile, displayName: "Renamed researcher" });
  assert.equal(ownerA.listProjectMembers(projectA).find(member => member.user_id === profile.userId).display_name, "Renamed researcher");

  fs.renameSync(temporarilyUnavailable, b);
  const reopened = store.createWorkspaceStore(b);
  assert.equal(reopened.listProjectMembers(projectB).find(member => member.user_id === profile.userId).display_name, "Renamed researcher");
});

test("a synchronously failing IPC invocation releases its store lease", t => {
  const f = fixture(t), handlers = new Map(), a = store.createWorkspaceStore(f.a);
  const ipc = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: () => f.a });
  ipc.handle("fail", () => { throw new Error("Expected failure"); });
  assert.throws(() => handlers.get("fail")({}), /Expected failure/);
  a.close();
  assert.throws(() => a.getSnapshot(), /Open a workspace/);
  assert.equal(store.createWorkspaceStore(f.a).workspace, f.a);
});

test("real terminal child persists in its data store after IPC returns and its execution folder has no database", async t => {
  const roots = fixture(t);
  const a = store.createWorkspaceStore(roots.a), b = store.createWorkspaceStore(roots.b);
  const handlers = new Map(), sessions = new Map(), events = [];
  let child;
  const ipc = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: () => roots.a });
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const start = main.indexOf('  ipcMain.handle("terminal:run",');
  const end = main.indexOf('  ipcMain.handle("terminal:stop",', start);
  assert.ok(start >= 0 && end > start);
  // Register the complete production handler, including stdout/close callbacks.
  new Function("ipcMain", "store", "resolveWorkspace", "workspaceFiles", "randomUUID", "spawnTerminalCommand", "app", "commandSessions", main.slice(start, end))(
    ipc, store, fs.realpathSync, require("./workspace-files.cjs"), randomUUID,
    (...args) => { child = spawnTerminalCommand(...args); return child; }, { getVersion: () => "test" }, sessions,
  );
  const result = handlers.get("terminal:run")({ sender: { id: 1, isDestroyed: () => false, send: (...args) => events.push(args) } }, { command: "echo terminal-owner-A", cwd: roots.executionA });
  const closed = new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); });
  store.openWorkspace(roots.b);
  a.close(); // The terminal's explicit lease, not the completed IPC, owns A now.
  await closed;
  const restored = store.createWorkspaceStore(roots.a);
  const command = restored.getSnapshot().commands.find(item => item.id === result.commandRunId);
  assert.equal(command.status, "completed");
  assert.match(command.output, /terminal-owner-A/);
  assert.equal(command.cwd, roots.executionA);
  assert.equal(b.getSnapshot().commands.length, 0);
  assert.equal(fs.existsSync(path.join(roots.executionA, ".archimedes")), false);
  assert.equal(sessions.size, 0);
  assert.ok(events.some(([, payload]) => payload.commandRunId === result.commandRunId));
});


test("same imported thread id in two data stores has independent running/stop/approval identity", async t => {
  const roots = fixture(t);
  const a = store.createWorkspaceStore(roots.a), b = store.createWorkspaceStore(roots.b);
  const threadId = "shared-cloud-thread";
  for (const owner of [a, b]) {
    const project = owner.listResearchProjects()[0], workspace = owner.defaultProjectWorkspace(project.id);
    owner.applyCloudThread(project.id, { thread: { id: threadId, title: "Shared", status: "idle" }, turns: [] });
    // Copying/syncing a thread ID is independent of the execution-context binding feature.
    const db = new DatabaseSync(path.join(owner.workspace, ".archimedes/archimedes.db"));
    db.prepare("UPDATE research_threads SET workspace_id=?, workspace_path=? WHERE id=?").run(workspace.id, owner.workspace, threadId); db.close();
  }
  a.run(() => agent.setApprovalSurface(threadId, true));
  assert.equal(a.run(() => agent.hasApprovalSurface(threadId)), true);
  assert.equal(b.run(() => agent.hasApprovalSurface(threadId)), false);
  model.initializeModelConfig(path.join(roots.root, "settings"));
  model.saveModelConfig({ provider: "custom", baseUrl: "https://context.invalid/v1", model: "fake", apiKey: "fake-not-a-credential" });
  const arrived = deferred(), finishB = deferred();
  let calls = 0;
  const previous = global.fetch;
  global.fetch = async (_url, options) => {
    const current = ++calls;
    if (calls === 2) arrived.resolve();
    if (current === 1) await new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(new Error("aborted"));
      else options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    else await finishB.promise;
    return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "B completed independently" } }] }) };
  };
  t.after(() => { global.fetch = previous; a.run(() => agent.setApprovalSurface(threadId, false)); });
  const runningA = agent.runAgent({ dataStore: a, threadId, workspace: roots.a, prompt: "A" });
  const runningB = agent.runAgent({ dataStore: b, threadId, workspace: roots.b, prompt: "B" });
  await arrived.promise;
  fs.renameSync(roots.a, path.join(roots.root, "moved-while-waiting"));
  const handlers = new Map(), windowWorkspaces = new Map([[1, roots.a], [2, roots.b]]);
  const ipcMain = createWorkspaceIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, store,
    workspaceForEvent: (event, channel) => isWorkspaceDataChannel(channel) ? windowWorkspaces.get(event.sender.id) : null,
  });
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const start = main.indexOf('  ipcMain.handle("agent:interrupt",'), end = main.indexOf('  ipcMain.handle("terminal:run",', start);
  new Function("ipcMain", "agent", "windowWorkspaces", main.slice(start, end))(ipcMain, agent, windowWorkspaces);
  const stop = handlers.get("agent:interrupt");
  assert.deepEqual(stop({ sender: { id: 3 } }, threadId), { interrupted: false });
  assert.deepEqual(stop({ sender: { id: 1 } }, threadId), { interrupted: true });
  const resultA = await runningA;
  assert.equal(resultA.status, "interrupted");
  assert.equal(b.getResearchThread(threadId).status, "running");
  finishB.resolve();
  const resultB = await runningB;
  assert.equal(resultB.status, "completed");
  assert.equal(resultB.thread.workspace_path, roots.b);
  assert.equal(resultB.thread.turns[0].assistant_message, "B completed independently");
  assert.equal(a.getResearchThread(threadId).turns[0].status, "interrupted");
});

test("a moved database cannot start a second turn while its original owner is running", async t => {
  const { root, a, executionA } = fixture(t);
  const owner = store.createWorkspaceStore(a);
  const project = owner.createResearchProject({ name: "Unchanged execution folder", workspacePath: executionA });
  const workspace = owner.defaultProjectWorkspace(project.id);
  const thread = owner.createResearchThread({ projectId: project.id, workspaceId: workspace.id, workspacePath: executionA, mode: "free-chat" });
  const moved = path.join(root, "moved-data");
  model.initializeModelConfig(path.join(root, "settings"));
  model.saveModelConfig({ provider: "custom", baseUrl: "https://context.invalid/v1", model: "fake", apiKey: "fake-not-a-credential" });
  const arrived = deferred(), finish = deferred(), previousFetch = global.fetch;
  let modelCalls = 0;
  global.fetch = async () => {
    if (++modelCalls === 1) {
      arrived.resolve();
      await finish.promise;
    }
    return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: "Result from the original execution folder" } }] }) };
  };
  t.after(() => { global.fetch = previousFetch; });
  const run = (dataStore, prompt) => agent.runAgent({ dataStore, threadId: thread.id, workspace: executionA, prompt });
  const pending = run(owner, "Original turn");
  await arrived.promise;
  fs.renameSync(a, moved);
  try {
    await assert.rejects(async () => run(store.createWorkspaceStore(moved), "Duplicate turn"), /data folder moved while work was still running/);
    assert.equal(modelCalls, 1);
    assert.equal(owner.getResearchThread(thread.id).status, "running");
  } finally {
    finish.resolve();
    await pending;
  }
  const reopened = store.createWorkspaceStore(moved);
  assert.equal(reopened.workspace, moved);
  const saved = reopened.getResearchThread(thread.id);
  assert.equal(saved.status, "idle");
  assert.equal(saved.workspace_path, executionA);
  assert.deepEqual(saved.turns.map(turn => turn.assistant_message), ["Result from the original execution folder"]);
  assert.equal((await run(reopened, "Continue after moving")).status, "completed");
});

test("distinct workspace folders cannot open two handles to one SQLite file", t => {
  const { a, b } = fixture(t);
  const owner = store.createWorkspaceStore(a);
  fs.mkdirSync(path.join(b, ".archimedes"));
  fs.linkSync(path.join(a, ".archimedes/archimedes.db"), path.join(b, ".archimedes/archimedes.db"));
  assert.throws(() => store.createWorkspaceStore(b), /research database is already open from another workspace folder/);
  assert.equal(store.createWorkspaceStore(a), owner);
  assert.equal(owner.workspace, a);
});

test("a detached experiment persists its outcome to the original database after a folder replacement", async t => {
  const { root, a, b } = fixture(t);
  const original = store.createWorkspaceStore(a);
  const record = original.createReproduction({ title: "Offline test", repoUrl: "https://example.com/research" });
  original.updateReproduction(record.id, { contract: { repo: { url: record.repo_url } } });
  store.createWorkspaceStore(b).close();
  const gate = deferred(), finished = deferred();
  const handlers = reproductionHandlers(() => a, {
    getRepositoryCheckout: async () => { await gate.promise; return true; },
    resolveAuditPath: async () => { throw new Error("Offline fixture finished provisioning"); },
  });
  const result = await handlers.get("reproduction:run")({ sender: {
    id: 1, isDestroyed: () => false, send: (_channel, event) => { if (event.type === "finished") finished.resolve(); },
  } }, { id: record.id, workspace: a });
  const old = path.join(root, "before-restore");
  fs.renameSync(a, old);
  fs.renameSync(b, a);
  assert.throws(() => store.createWorkspaceStore(a), /replaced while work was still running/);
  gate.resolve();
  await finished.promise;
  assert.equal(store.createWorkspaceStore(a).getReproduction(record.id), null);
  const saved = store.createWorkspaceStore(old).getReproductionRun(result.run.id);
  assert.equal(saved.status, "failed");
  assert.equal(saved.error, "Offline fixture finished provisioning");
});

test("a queued stop stays in the original workspace and prevents a prepared SSH run from executing", async t => {
  const { a, b } = fixture(t);
  const original = store.createWorkspaceStore(a);
  const record = original.createReproduction({ title: "Prepare fixture", repoUrl: "https://example.invalid/research" });
  original.updateReproduction(record.id, { contract: { repo: { url: record.repo_url } } });
  original.close();
  fs.cpSync(path.join(a, ".archimedes"), path.join(b, ".archimedes"), { recursive: true });
  const prepared = deferred(), continuePreparation = deferred(), finished = deferred();
  let actor = "local-user", disposals = 0, executions = 0;
  const handlers = reproductionHandlers(event => event.dataRoot, {
    localIdentity: { localIdentity: () => ({ userId: actor }) },
    sshServers: { listServers: () => [{ id: "fixture", host: "fixture.invalid" }] },
    getRepositoryCheckout: async () => null,
    createSshBackend: () => ({
      describe: () => "SSH fixture",
      probe: async () => ({}),
      prepare: async () => { prepared.resolve(); await continuePreparation.promise; },
      dispose: async () => { disposals++; },
    }),
    runPilot: async () => { executions++; return { status: "failed", summary: "Unexpected execution" }; },
  });
  const sender = { id: 1, isDestroyed: () => false, send: (_channel, event) => { if (event.type === "finished") finished.resolve(event); } };
  const result = await handlers.get("reproduction:run")({ dataRoot: a, sender }, { id: record.id, workspace: a, backend: "ssh", serverId: "fixture" });
  await prepared.promise;
  assert.equal(await handlers.get("reproduction:stop")({ dataRoot: b, sender: { id: 2 } }, { id: record.id }), false);
  actor = "viewer";
  assert.equal(await handlers.get("reproduction:stop")({ dataRoot: a, sender }, { id: record.id }), false);
  actor = "local-user";
  assert.equal(await handlers.get("reproduction:stop")({ dataRoot: a, sender }, { id: record.id }), true);
  continuePreparation.resolve();
  const event = await finished.promise;
  assert.equal(executions, 0);
  assert.equal(disposals, 1);
  assert.equal(event.status, "stopped");
  const saved = store.createWorkspaceStore(a).getReproductionRun(result.run.id);
  assert.equal(saved.status, "stopped");
  assert.match(saved.error, /confirm the remote process has exited/);
  assert.equal(store.createWorkspaceStore(b).getReproduction(record.id).status, record.status);
});
test("approval and rejection IPC can resolve only the live action in the accepted data folder", async t => {
  const { a, b } = fixture(t);
  let owner = store.createWorkspaceStore(a);
  const project = owner.listResearchProjects()[0];
  const thread = owner.createResearchThread({ projectId: project.id, prompt: "Review the proposal", mode: "free-chat" });
  const task = owner.startTask({ prompt: "Review the proposal" });
  owner.startResearchTurn({ threadId: thread.id, taskId: task.id, prompt: "Review the proposal", mode: "free-chat" });
  const action = owner.createAction({ taskId: task.id, kind: "command", payload: { command: "pwd", managedByAgent: true } });
  owner.addProjectMember({ projectId: project.id, userId: "viewer", role: "viewer" });
  owner.close();
  fs.cpSync(path.join(a, ".archimedes"), path.join(b, ".archimedes"), { recursive: true });
  owner = store.createWorkspaceStore(a);
  const copy = store.createWorkspaceStore(b);
  // Startup recovery may already have rejected the copied approval. Seed the
  // pending collision after opening both stores so this test exercises IPC.
  const copiedDatabase = new DatabaseSync(path.join(b, ".archimedes", "archimedes.db"));
  copiedDatabase.prepare("UPDATE agent_actions SET status = 'pending', resolved_at = NULL WHERE id = ?").run(action.id);
  copiedDatabase.close();
  const approvalManager = require("./agent/approval-manager.cjs");
  const scope = owner.run(() => agent.approvalScope());
  const waiting = approvalManager.waitForApproval(scope, action.id);
  t.after(() => approvalManager.resolveApproval(scope, action.id, false));
  const handlers = new Map();
  const ipcMain = createWorkspaceIpc({ ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, store, workspaceForEvent: event => event.dataRoot });
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  const from = main.indexOf("  const requireOwnedPendingApproval"), to = main.indexOf('  ipcMain.handle("agent:claim-approvals",', from);
  new Function("scope", `with(scope) { ${main.slice(from, to)} }`)({ ipcMain, store, agent });
  const approve = handlers.get("agent:approve-action"), reject = handlers.get("agent:reject-action");
  const sender = { id: 1 };
  assert.throws(() => approve({ dataRoot: b, sender }, action.id), /no longer pending in this data workspace/);
  assert.throws(() => reject({ dataRoot: b, sender }, action.id), /no longer pending in this data workspace/);
  const identity = { userId: "local-user", displayName: "Local user" };
  store.setLocalIdentity({ userId: "viewer", displayName: "Viewer" });
  try { assert.throws(() => approve({ dataRoot: a, sender }, action.id), /permission to resolve/); }
  finally { store.setLocalIdentity(identity); }
  assert.equal(owner.getAction(action.id).status, "pending");
  assert.equal(copy.getAction(action.id).status, "pending");
  assert.equal(approve({ dataRoot: a, sender }, action.id).status, "approved");
  assert.deepEqual(await waiting, { approved: true, reason: "approved" });
  assert.equal(copy.getAction(action.id).status, "pending");
});
