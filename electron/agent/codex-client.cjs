const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { assertJsonSize, OUTBOUND_PROTOCOL_LIMIT } = require("./codex-limits.cjs");
const clients = new Set();
const INBOUND_PROTOCOL_LIMIT = 8_000_000;

function executableCandidates(binary = "codex") {
  if (binary !== "codex") {
    if (!path.isAbsolute(binary) || !fs.statSync(binary, { throwIfNoEntry: false })?.isFile()) throw new Error("Choose an existing absolute Codex executable path.");
    return [binary];
  }
  const names = process.platform === "win32" ? ["codex.exe"] : ["codex"];
  const dirs = [...String(process.env.PATH || "").split(path.delimiter), "/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".npm-global/bin")];
  return [...dirs.filter((dir) => path.isAbsolute(dir)).flatMap((dir) => names.map((name) => path.join(dir, name))), require('./managed-clis.cjs').binaryPath('codex'), ...(process.platform === 'win32' ? dirs.filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, 'codex.cmd')) : [])].filter(Boolean).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

class CodexClient extends EventEmitter {
  constructor({ binary = "codex", spawnImpl = spawn, requestTimeout = 20_000, env = {}, appServerArgs = [], platform = process.platform, treeKillImpl = spawn, terminationTimeout = 2_000, stdioDrainTimeout = 1_000 } = {}) {
    super();
    if (!Array.isArray(appServerArgs) || appServerArgs.some((arg) => typeof arg !== "string")) throw new Error("Invalid Codex app-server arguments.");
    if (!Number.isFinite(terminationTimeout) || terminationTimeout < 0) throw new Error("Invalid Codex termination timeout.");
    if (!Number.isFinite(stdioDrainTimeout) || stdioDrainTimeout < 0) throw new Error("Invalid Codex stdio drain timeout.");
    this.binary = binary;
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.requestTimeout = requestTimeout;
    this.appServerArgs = appServerArgs;
    this.platform = platform;
    this.treeKillImpl = treeKillImpl;
    this.terminationTimeout = terminationTimeout;
    this.stdioDrainTimeout = stdioDrainTimeout;
    this.exitTimer = null;
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;
    this.terminated = false;
    this.terminationTimer = null;
    this.buffer = "";
    this.bufferBytes = 0;
  }

  async start() {
    const binary = this.spawnImpl === spawn ? executableCandidates(this.binary)[0] : this.binary;
    if (!binary) throw new Error("Codex CLI was not found. Install Codex and run codex login, or set its absolute executable path.");
    // Never use a shell or expose an app-server network listener.
    if (this.platform === "win32" && binary.endsWith(".cmd")) throw new Error("Select the native codex.exe executable; Windows .cmd launchers are not supported yet.");
    const env = { ...process.env, ...this.env };
    delete env.CODEX_THREAD_ID;
    this.child = this.spawnImpl(binary, [...this.appServerArgs, "app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "pipe"], env, windowsHide: true, detached: this.platform !== "win32" });
    clients.add(this);
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.read(chunk));
    // Do not surface stderr: inherited configuration can contain secrets.
    this.child.stderr?.on("data", () => {});
    this.child.on("error", () => this.fail(new Error("Codex could not start. Check the executable and installation.")));
    // `close` follows stdio drain; `exit` can precede final protocol frames.
    this.child.on("exit", () => {
      if (this.closed) return;
      this.exitTimer = setTimeout(() => {
        this.exitTimer = null;
        this.fail(new Error("Codex app-server exited. The turn was not replayed; inspect any changes before retrying."));
      }, this.stdioDrainTimeout);
      this.exitTimer.unref();
    });
    this.child.on("close", () => {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
      this.fail(new Error("Codex app-server exited. The turn was not replayed; inspect any changes before retrying."));
    });
    this.child.stdin.on("error", () => this.fail(new Error("Codex input connection closed.")));
    try {
      await this.request("initialize", { clientInfo: { name: "archimedes", title: "Archimedes", version: "0.1.0" }, capabilities: { experimentalApi: true, optOutNotificationMethods: ["item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded"] } });
      this.send({ method: "initialized" });
      return this;
    } catch (error) {
      // Unsupported capabilities are an explicit connection failure. Do not
      // silently renegotiate or retry with a less capable protocol contract.
      this.close();
      throw error;
    }
  }

  read(chunk) {
    if (this.closed) return;
    let offset = 0;
    while (offset < chunk.length && !this.closed) {
      const index = chunk.indexOf("\n", offset);
      const part = chunk.slice(offset, index < 0 ? chunk.length : index);
      const bytes = this.bufferBytes + Buffer.byteLength(part, 'utf8');
      if (bytes > INBOUND_PROTOCOL_LIMIT) {
        const methods = [...new Set([...this.pending.values()].map(entry => entry.method))].join(', ');
        return this.fail(new Error(`Codex sent an oversized protocol message${methods ? ` while waiting for ${methods}` : ''}.`));
      }
      this.buffer += part;
      this.bufferBytes = bytes;
      if (index < 0) return;
      const line = this.buffer;
      this.buffer = "";
      this.bufferBytes = 0;
      offset = index + 1;
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { this.fail(new Error("Codex sent invalid JSON.")); return; }
      if (!message || typeof message !== "object" || Array.isArray(message)) { this.fail(new Error("Codex sent an invalid protocol object.")); return; }
      if (Object.hasOwn(message, "id") && !message.method) {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(`Codex rejected ${pending.method} (${message.error.code ?? "unknown"}). Check Codex configuration and account access.`));
        else pending.resolve(message.result);
      } else if (message.method) this.emit("message", message);
    }
  }

  send(message) {
    if (this.closed || !this.child?.stdin.writable) throw new Error("Codex connection is closed.");
    assertJsonSize(message, OUTBOUND_PROTOCOL_LIMIT - 1);
    const serialized = JSON.stringify(message);
    if (Buffer.byteLength(serialized, "utf8") + 1 > OUTBOUND_PROTOCOL_LIMIT) throw new Error("Codex outbound protocol size limit exceeded. No request was sent or replayed.");
    this.child.stdin.write(`${serialized}\n`);
  }

  request(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("Codex connection is closed."));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out. No request was replayed.`));
      }, this.requestTimeout);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  respond(id, result) { this.send({ id, result }); }
  unsupported(id) { this.send({ id, error: { code: -32601, message: "This Archimedes client does not support this request; it was not approved." } }); }

  fail(error) {
    if (this.closed) return;
    clearTimeout(this.exitTimer);
    this.exitTimer = null;
    this.closed = true;
    clients.delete(this);
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.buffer = "";
    this.bufferBytes = 0;
    this.emit("closed", error);
    this.terminate();
  }

  terminate() {
    const child = this.child;
    if (!child || this.terminated) return;
    this.terminated = true;
    if (this.platform === "win32") return this.terminateWindowsTree(child);
    const kill = (signal) => {
      if (Number.isSafeInteger(child.pid) && child.pid > 0) {
        try { process.kill(-child.pid, signal); return; } catch { /* group already gone */ }
      }
      try { child.kill(signal); } catch { /* already exited */ }
    };
    kill("SIGTERM");
    const timer = setTimeout(() => {
      this.terminationTimer = null;
      kill("SIGKILL");
    }, this.terminationTimeout);
    this.terminationTimer = timer;
    if (typeof child.once === "function") child.once("close", () => this.clearTerminationTimer(timer));
  }

  clearTerminationTimer(timer) {
    if (this.terminationTimer !== timer) return;
    clearTimeout(timer);
    this.terminationTimer = null;
  }

  terminateWindowsTree(child) {
    let fallbackUsed = false;
    const fallback = () => {
      if (fallbackUsed) return;
      fallbackUsed = true;
      try { child.kill("SIGKILL"); } catch { /* already exited */ }
    };
    const pid = child.pid;
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) return fallback();
    let helper;
    try {
      helper = this.treeKillImpl("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
    } catch { return fallback(); }
    const timeout = Math.min(2_000, Math.max(1, this.terminationTimeout));
    const timer = setTimeout(() => {
      this.terminationTimer = null;
      try { helper.kill("SIGKILL"); } catch { /* helper already exited */ }
      fallback();
    }, timeout);
    this.terminationTimer = timer;
    helper.once("error", () => { this.clearTerminationTimer(timer); fallback(); });
    helper.once("close", code => { this.clearTerminationTimer(timer); if (code !== 0) fallback(); });
  }

  close() { this.fail(new Error("Codex connection closed.")); }
}

function closeAllCodexClients() { for (const client of [...clients]) client.close(); }
module.exports = { CodexClient, executableCandidates, closeAllCodexClients };
