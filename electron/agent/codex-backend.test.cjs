const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CodexClient } = require("./codex-client.cjs");
const { runCodex, canResume, nativeContext } = require("./codex-backend.cjs");

function fixture(handler) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.kill = () => { child.exitCode = 0; child.emit("exit", 0); child.emit("close", 0); };
  child.stdin = new Writable({ write(chunk, _encoding, callback) {
    handler(JSON.parse(chunk.toString()), (value) => child.stdout.write(`${JSON.stringify(value)}\n`), child);
    callback();
  } });
  return child;
}

test("stdio protocol correlates replies and refuses unknown requests without shell", async () => {
  const calls = [];
  const client = new CodexClient({ spawnImpl: (_bin, args, options) => {
    assert.equal(options.shell, undefined);
    assert.deepEqual(args, ["app-server", "--listen", "stdio://"]);
    return fixture((message, send) => { calls.push(message); if (message.method === "initialize") send({ id: message.id, result: {} }); });
  } });
  await client.start();
  client.unsupported("server-1");
  assert.equal(calls.at(-1).error.code, -32601);
  client.close();
  assert.equal(client.pending.size, 0);
});

test("explicit app-server arguments are placed before the app-server subcommand", async () => {
  let argsSeen;
  const client = new CodexClient({ appServerArgs: ["-c", 'skills.config=[]'], spawnImpl: (_bin, args) => {
    argsSeen = args;
    return fixture((message, send) => { if (message.method === "initialize") send({ id: message.id, result: {} }); });
  } });
  await client.start();
  assert.deepEqual(argsSeen, ["-c", "skills.config=[]", "app-server", "--listen", "stdio://"]);
  client.close();
});

test("RPC timeouts do not replay and process exit rejects pending requests", async () => {
  const calls = [];
  let child;
  const client = new CodexClient({ requestTimeout: 20, spawnImpl: () => child = fixture((message, send) => {
    calls.push(message);
    if (message.method === "initialize") send({ id: message.id, result: {} });
  }) });
  await client.start();
  await assert.rejects(client.request("turn/start"), /timed out/);
  assert.equal(calls.filter((item) => item.method === "turn/start").length, 1);
  const pending = client.request("thread/resume");
  child.kill();
  await assert.rejects(pending, /not replayed/);
});

test("Codex terminates its POSIX process group even after the leader exits", async t => {
  const signals = [];
  t.mock.method(process, "kill", (pid, signal) => { signals.push([pid, signal]); return true; });
  const childKills = [];
  const client = new CodexClient({ platform: "linux", terminationTimeout: 5 });
  client.child = { pid: 43210, exitCode: 0, kill: signal => childKills.push(signal) };
  client.terminate();
  client.terminate();
  assert.deepEqual(signals, [[-43210, "SIGTERM"]]);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(signals, [[-43210, "SIGTERM"], [-43210, "SIGKILL"]]);
  assert.deepEqual(childKills, []);
});

test("Codex keeps the SIGKILL escalation alive until the transport closes", async t => {
  const signals = [];
  t.mock.method(process, "kill", (pid, signal) => { signals.push([pid, signal]); return true; });
  const child = new EventEmitter();
  child.pid = 43210; child.exitCode = 0; child.kill = () => {};
  const client = new CodexClient({ platform: "linux", terminationTimeout: 30 });
  client.child = child;
  client.terminate();
  assert.ok(client.terminationTimer);
  assert.equal(client.terminationTimer.hasRef(), true);
  child.emit("close");
  assert.equal(client.terminationTimer, null);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(signals, [[-43210, "SIGTERM"]]);
});

test("Codex falls back to the owned child when the POSIX group is unavailable", async t => {
  t.mock.method(process, "kill", () => { throw new Error("group unavailable"); });
  const childKills = [];
  const client = new CodexClient({ platform: "linux", terminationTimeout: 5 });
  client.child = { pid: 43210, exitCode: null, kill: signal => childKills.push(signal) };
  client.terminate();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(childKills, ["SIGTERM", "SIGKILL"]);
});

test("Codex terminates the owned Windows process tree and contains taskkill failures", async () => {
  const helpers = [];
  const calls = [];
  const childKills = [];
  const client = new CodexClient({
    platform: "win32",
    terminationTimeout: 5,
    treeKillImpl: (...args) => {
      calls.push(args);
      const helper = new EventEmitter();
      helper.kill = () => {};
      helpers.push(helper);
      return helper;
    },
  });
  client.child = { pid: 3210, exitCode: 0, kill: signal => childKills.push(signal) };
  client.terminate();
  client.terminate();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), ["taskkill.exe", ["/PID", "3210", "/T", "/F"]]);
  assert.deepEqual(calls[0][2], { shell: false, windowsHide: true, stdio: "ignore" });
  helpers[0].emit("error", new Error("taskkill unavailable"));
  assert.deepEqual(childKills, ["SIGKILL"]);
});

test("Codex does not repeat Windows termination after taskkill succeeds", () => {
  const calls = [];
  const childKills = [];
  const client = new CodexClient({
    platform: "win32",
    treeKillImpl: (...args) => {
      calls.push(args);
      const helper = new EventEmitter();
      helper.kill = () => {};
      process.nextTick(() => helper.emit("close", 0));
      return helper;
    },
  });
  client.child = { pid: 3210, exitCode: null, kill: signal => childKills.push(signal) };
  client.terminate();
  client.close();
  assert.equal(calls.length, 1);
  assert.deepEqual(childKills, []);
});

test("Codex contains a hung Windows taskkill helper", async () => {
  const helperKills = [];
  const childKills = [];
  const client = new CodexClient({
    platform: "win32",
    terminationTimeout: 5,
    treeKillImpl: () => {
      const helper = new EventEmitter();
      helper.kill = signal => helperKills.push(signal);
      return helper;
    },
  });
  client.child = { pid: 3210, exitCode: null, kill: signal => childKills.push(signal) };
  client.terminate();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(helperKills, ["SIGKILL"]);
  assert.deepEqual(childKills, ["SIGKILL"]);
});

test("Codex drains final stdout frames delivered after exit but before close", async () => {
  let child;
  const client = new CodexClient({ spawnImpl: () => child = fixture((message, send) => {
    if (message.method === "initialize") send({ id: message.id, result: {} });
  }) });
  const messages = [];
  client.on("message", message => messages.push(message));
  await client.start();
  const pending = client.request("thread/resume");
  const requestId = client.nextId;
  child.exitCode = 0;
  child.emit("exit", 0);
  child.stdout.write(`${JSON.stringify({ id: requestId, result: { thread: { id: "drained-thread" } } })}\n`);
  child.stdout.write(`${JSON.stringify({ method: "turn/completed", params: { turn: { id: "drained-turn", status: "completed" } } })}\n`);
  assert.deepEqual(await pending, { thread: { id: "drained-thread" } });
  assert.equal(messages.at(-1).method, "turn/completed");
  assert.equal(client.closed, false, "exit alone does not close the transport before stdio drains");
  const closed = new Promise(resolve => client.once("closed", resolve));
  child.emit("close", 0);
  assert.match((await closed).message, /app-server exited/);
});

test("Codex bounds stdout draining when a descendant keeps the pipes open", async () => {
  let child;
  const client = new CodexClient({ requestTimeout: 50, stdioDrainTimeout: 5, spawnImpl: () => child = fixture((message, send) => {
    if (message.method === "initialize") send({ id: message.id, result: {} });
  }) });
  await client.start();
  const pending = client.request("thread/resume");
  child.exitCode = 0;
  child.emit("exit", 0);
  await assert.rejects(pending, /app-server exited/);
  assert.equal(client.closed, true);
  child.emit("close", 0);
});

test("invalid and oversized protocol input fails closed", async () => {
  const client = new CodexClient({ spawnImpl: () => fixture((message, send) => { if (message.method === "initialize") send({ id: message.id, result: {} }); }) });
  await client.start();
  client.read("not-json\n");
  assert.equal(client.closed, true);
  const other = new CodexClient();
  other.read("x".repeat(8_000_001));
  assert.equal(other.closed, true);
  assert.equal(other.buffer, "");
});

test("inbound limits apply to each UTF-8 frame, not a batch of valid messages", () => {
  const client = new CodexClient();
  let seen = 0;
  client.on('message', () => { seen++; });
  const line = JSON.stringify({ method: 'fixture', params: { text: 'x'.repeat(4_100_000) } }) + '\n';
  client.read(line + line);
  assert.equal(client.closed, false);
  assert.equal(seen, 2);
  assert.equal(client.bufferBytes, 0);
  client.read('{"method":"split",');
  client.read('"params":{}}\n');
  assert.equal(seen, 3);
  client.close();
  const unicode = new CodexClient();
  unicode.read('中'.repeat(2_700_000));
  assert.equal(unicode.closed, true);
  assert.equal(unicode.buffer, '');
  assert.equal(unicode.bufferBytes, 0);
});

test("only identical successful local history can resume; forks, undo and dirty delivery cannot", () => {
  const binding = { native_thread_id: "native", workspace: "/w", model: "", last_turn_id: "last" };
  const current = { workspace: "/w", model: "", previousTurnId: "last" };
  assert.equal(canResume(binding, current), true);
  assert.equal(canResume({ ...binding, backend: "claude" }, current), false);
  assert.equal(canResume({ ...binding, backend: "opencode" }, current), false);
  for (const candidate of [undefined, { ...binding, workspace: "/other" }, { ...binding, model: "other" }, { ...binding, last_turn_id: null }]) assert.equal(canResume(candidate, current), false);
  assert.equal(canResume(binding, { ...current, previousTurnId: "undone" }), false);
  assert.equal(canResume({ ...binding, last_turn_id: null }, { ...current, previousTurnId: null }), false);
  assert.throws(() => nativeContext([{ type: "skill" }]), /does not yet support/);
});

function fakeClient(scenario = "success", onClient = () => {}) {
  return class extends EventEmitter {
    constructor() { super(); this.requests = []; this.replies = []; onClient(this); }
    async start() { return this; }
    async request(method, params) {
      this.requests.push({ method, params });
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method.startsWith("thread/")) return { thread: { id: "native-thread" } };
      if (method === "turn/start") {
        setImmediate(() => {
          const send = (method, params = {}) => this.emit("message", { method, params: { threadId: "native-thread", turnId: "native-turn", ...params } });
          send("item/agentMessage/delta", { threadId: "other-thread", itemId: "foreign", delta: "secret" });
          if (scenario === "approval") {
            send("item/started", { item: { id: "cmd", type: "commandExecution", command: "echo approved" } });
            this.emit("message", { id: 91, method: "item/commandExecution/requestApproval", params: { threadId: "native-thread", turnId: "native-turn", itemId: "cmd" } });
          } else if (scenario === "exit") {
            send("item/agentMessage/delta", { itemId: "answer", delta: "partial" });
            this.emit("closed", new Error("process exited"));
          } else if (scenario === "unknown") {
            this.emit("message", { id: 92, method: "item/permissions/requestApproval", params: { threadId: "native-thread", turnId: "native-turn" } });
          } else {
            send("item/agentMessage/delta", { itemId: "answer", delta: "hello" });
            send("item/completed", { item: { id: "answer", type: "agentMessage", text: "hello" } });
            send("turn/completed", { turn: { id: "native-turn", status: scenario === "failed" ? "failed" : "completed" } });
          }
        });
        return { turn: { id: "native-turn" } };
      }
      return {};
    }
    respond(id, result) { this.replies.push({ id, result }); this.complete(); }
    unsupported(id) { this.replies.push({ id, denied: true }); this.complete(); }
    complete() {
      this.emit("message", { method: "item/agentMessage/delta", params: { threadId: "native-thread", turnId: "native-turn", itemId: "answer", delta: "hello" } });
      this.emit("message", { method: "turn/completed", params: { threadId: "native-thread", turn: { id: "native-turn", status: "completed" } } });
    }
    close() { this.closed = true; }
  };
}

function input(Client) {
  const events = [];
  const writes = [];
  return { config: { binary: "codex", model: "" }, workspace: os.tmpdir(), thread: { turns: [{ id: "local-turn" }] }, turn: { id: "local-turn" }, context: { messages: [{ role: "system", content: "Be precise" }, { role: "user", content: "hello" }] }, contextItems: [], signal: new AbortController().signal,
    emit: (event) => events.push(event), recordEvent: () => {}, approve: async () => false,
    bindings: { get: () => null, save: (value) => writes.push(value) }, Client, events, writes };
}

test("streaming uses restricted policy, rejects foreign events and persists only completed continuity", async () => {
  let client;
  const args = input(fakeClient("success", (value) => { client = value; }));
  assert.equal(await runCodex(args), "hello");
  assert.equal(args.writes[0].last_turn_id, null);
  assert.equal(args.writes.at(-1).last_turn_id, "local-turn");
  assert.equal(client.requests.find((item) => item.method === "thread/start").params.sandbox, "workspace-write");
  const turn = client.requests.find((item) => item.method === "turn/start").params;
  assert.equal(turn.approvalPolicy, "on-request");
  assert.equal(turn.approvalsReviewer, "user");
  assert.equal(client.closed, true);
  assert.equal(args.events.filter((event) => event.delta).map((event) => event.delta).join(""), "hello");
});

test("Codex Create receives the capability CLI in its actual native turn", async () => {
  let client;
  const args = input(fakeClient("success", (value) => { client = value; }));
  args.thread.mode = "create";
  args.turn.mode = "create";
  assert.equal(await runCodex(args), "hello");
  const turn = client.requests.find((item) => item.method === "turn/start").params;
  assert.match(turn.input[0].text, /creator-capabilities-cli.cjs/);
  assert.match(turn.input[0].text, /zero, one or multiple/);
  assert.doesNotMatch(turn.input[0].text, /# Paper Lookup/);
  assert.equal(client.closed, true);
});

test("native approval is returned once and denied unless explicitly approved", async () => {
  for (const approved of [false, true]) {
    let client;
    const args = input(fakeClient("approval", (value) => { client = value; }));
    let count = 0;
    args.approve = async (payload) => { count++; assert.equal(payload.command, "echo approved"); return approved; };
    assert.equal(await runCodex(args), "hello");
    assert.equal(count, 1);
    assert.deepEqual(client.replies, [{ id: 91, result: { decision: approved ? "accept" : "decline" } }]);
  }
});

test("unsupported server requests are denied; failed/uncertain turns preserve partial text without continuity", async () => {
  let client;
  await runCodex(input(fakeClient("unknown", (value) => { client = value; })));
  assert.deepEqual(client.replies, [{ id: 92, denied: true }]);
  for (const scenario of ["exit", "failed"]) {
    const args = input(fakeClient(scenario));
    await assert.rejects(runCodex(args), (error) => { assert.ok(error.partialResponse); return true; });
    assert.equal(args.writes.length, 1);
    assert.equal(args.writes[0].last_turn_id, null);
  }
});

test("abort stops the native turn and closes the child", async () => {
  let client;
  const args = input(fakeClient("approval", (value) => { client = value; }));
  const controller = new AbortController();
  args.signal = controller.signal;
  args.approve = async () => { controller.abort(); return false; };
  await assert.rejects(runCodex(args), /interrupted/);
  assert.equal(client.closed, true);
  assert.equal(client.requests.filter((item) => item.method === "turn/interrupt").length, 1);
});

test("configuration never stores arbitrary secrets and account checks always close", async () => {
  const config = require("../agent-backend-config.cjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-backend-"));
  try {
    config.initialize(directory);
    assert.equal(config.get().backend, "api");
    config.save({ backend: "codex", binary: "codex", model: "", apiKey: "not-to-store" });
    assert.equal(fs.readFileSync(path.join(directory, "agent-backend.json"), "utf8").includes("not-to-store"), false);
    assert.throws(() => config.save({ backend: "unknown" }), /Unknown/);
    assert.throws(() => config.save({ binary: "codex --unsafe" }), /absolute/);
    let client;
    const Client = fakeClient("success", (value) => { client = value; });
    assert.equal((await config.check(config.get(), Client)).ready, true);
    assert.equal(client.closed, true);
    fs.writeFileSync(path.join(directory, "agent-backend.json"), "not json");
    assert.throws(() => config.get(), /no backend was selected automatically/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("native client negotiates experimental questions while suppressing private reasoning deltas", async () => {
  let initialize;
  const client = new CodexClient({ spawnImpl: () => fixture((message, send) => {
    if (message.method === "initialize") { initialize = message.params; send({ id: message.id, result: {} }); }
  }) });
  try {
    await client.start();
    assert.equal(initialize.capabilities?.experimentalApi, true);
    assert.ok(initialize.capabilities.optOutNotificationMethods.includes("item/reasoning/textDelta"));
    assert.ok(initialize.capabilities.optOutNotificationMethods.includes("item/reasoning/summaryTextDelta"));
  } finally { client.close(); }
});

test("outbound native protocol rejects oversized UTF-8 and escaped payloads before serialization or writes", () => {
  const client = new CodexClient();
  let writes = 0;
  client.child = { stdin: { writable: true, write: () => { writes++; } }, exitCode: 0 };
  try {
    for (const text of ["x".repeat(8_388_608), "é".repeat(4_200_000), "\0".repeat(1_500_000)]) {
      let serialized = false;
      const originalStringify = JSON.stringify;
      JSON.stringify = (...args) => { serialized = true; return originalStringify(...args); };
      try {
        assert.throws(() => client.send({ method: "turn/start", params: { input: [{ type: "text", text }] } }), /outbound.*limit|outbound.*oversized/i);
      } finally { JSON.stringify = originalStringify; }
      assert.equal(serialized, false);
    }
    assert.equal(writes, 0);
    client.send({ method: "ping", params: { text: "small" } });
    assert.equal(writes, 1);
  } finally { client.close(); }
});

test("unsupported initialize capabilities fail explicitly without fallback and close the child", async () => {
  const calls = [];
  const client = new CodexClient({ spawnImpl: () => fixture((message, send) => {
    calls.push(message);
    if (message.method === "initialize") send({ id: message.id, error: { code: -32602, message: "Unknown capabilities" } });
  }) });
  await assert.rejects(client.start(), /initialize.*-32602/);
  assert.equal(calls.filter(call => call.method === "initialize").length, 1);
  assert.equal(client.closed, true);
});

test("outbound JSON preflight rejects serialization hooks without invoking them", () => {
  const client = new CodexClient();
  let writes = 0;
  client.child = { stdin: { writable: true, write: () => { writes++; } }, exitCode: 0 };
  try {
    for (const payload of [{}, []]) {
      let invoked = false;
      Object.defineProperty(payload, "toJSON", { get() { invoked = true; return () => "hidden payload"; } });
      assert.throws(() => client.send({ method: "test", params: payload }), /serialization hooks|plain JSON/i);
      assert.equal(invoked, false);
    }
    assert.equal(writes, 0);
  } finally { client.close(); }
});

test("outbound JSON byte counts match actual escaping, surrogate and nested representations", () => {
  const { assertJsonSize } = require("./codex-limits.cjs");
  for (const value of ["é\ud800\udc00\ud800\udc00\udfff", "\0\t\n\r\b\f\\\"", { absent: undefined, finite: 1.5, notFinite: NaN, nested: [false, null, undefined, "中"] }, Object.fromEntries([["__proto__", { answers: ["A"] }]])]) {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    assert.equal(assertJsonSize(value), bytes);
    assert.throws(() => assertJsonSize(value, bytes - 1), /size limit/);
  }
});

test("Codex exposes live experiment tools and dispatches requests during the turn", async () => {
  let client;
  class DynamicClient extends EventEmitter {
    constructor() { super(); this.requests = []; this.replies = []; this.closed = false; client = this; }
    async start() { return this; }
    async request(method, params) {
      this.requests.push({ method, params });
      if (method === "account/read") return { account: { type: "chatgpt" } };
      if (method === "thread/start") return { thread: { id: "native-thread" } };
      if (method === "turn/start") {
        setImmediate(() => this.emit("message", { id: 81, method: "item/tool/call", params: { threadId: "native-thread", turnId: "native-turn", callId: "call-1", namespace: null, tool: "create_experiment", arguments: { idea: "Idea", title: "Experiment" } } }));
        return { turn: { id: "native-turn" } };
      }
      return {};
    }
    respond(id, result) {
      this.replies.push({ id, result });
      this.emit("message", { method: "item/agentMessage/delta", params: { threadId: "native-thread", turnId: "native-turn", itemId: "answer", delta: "done" } });
      this.emit("message", { method: "turn/completed", params: { threadId: "native-thread", turn: { id: "native-turn", status: "completed" } } });
    }
    unsupported(id) { this.replies.push({ id, denied: true }); }
    close() { this.closed = true; }
  }
  const args = input(DynamicClient);
  args.turn.mode = "research";
  args.experimentBridgeInstructions = "Use live experiment tools.";
  args.experimentDynamicTools = [{ type: "function", name: "create_experiment", description: "Create experiment", inputSchema: { type: "object" } }];
  args.invokeExperimentTool = async (name, payload) => { assert.equal(name, "create_experiment"); assert.equal(payload.idea, "Idea"); return { experiment_id: "e1" }; };
  assert.equal(await runCodex(args), "done");
  assert.equal(client.requests.find((entry) => entry.method === "thread/start").params.dynamicTools[0].name, "create_experiment");
  assert.deepEqual(client.replies[0].result, { success: true, contentItems: [{ type: "inputText", text: '{"experiment_id":"e1"}' }] });
  assert.match(client.requests.find((entry) => entry.method === "turn/start").params.input[0].text, /Use live experiment tools/);
});
