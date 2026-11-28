const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, before, after } = require("node:test");
const { JSDOM } = require("jsdom");
let dom, React, createRoot, Picker, ModelPicker;
before(async () => {
  dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  Object.assign(global, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (fn) => { fn(); return 1; }, cancelAnimationFrame: () => {}, ResizeObserver: class { observe() {} disconnect() {} } });
  React = require("react"); ({ createRoot } = require("react-dom/client"));
  const { transformWithOxc } = await import("vite");
  const icons = require("lucide-react");
  const scope = { React, ...React, createPortal: require("react-dom").createPortal, Brain: icons.Brain, LoaderCircle: icons.LoaderCircle, Check: icons.Check, ChevronDown: icons.ChevronDown, ChevronRight: icons.ChevronRight, Settings: icons.Settings, useUISettings: () => ({ t: (key) => key }), ArchimedesMark: () => React.createElement("svg"), openaiLogo: "openai", claudeLogo: "claude", opencodeLogo: "opencode", antigravityLogo: "antigravity" };
  for (const [file, names] of [["Menu", ["MenuSurface", "MenuItem", "MenuDivider", "MenuLabel"]], ["HarnessPicker", ["HarnessPicker", "ComposerModelPicker"]]]) {
    const text = fs.readFileSync(path.join(__dirname, `../src/${file}.tsx`), "utf8").replace(/^import[\s\S]*?from\s+"[^"]+";\r?\n/gm, "").replace(/^import "[^"]+";\r?\n/gm, "").replace(/export default function/g, "function").replace(/export function/g, "function");
    const { code } = await transformWithOxc(text, `${file}.tsx`, { jsx: { runtime: "classic" } });
    Object.assign(scope, new Function(...Object.keys(scope), `${code.replace(/^export \{\};?$/gm, "")}\nreturn {${names}};`)(...Object.values(scope)));
  }
  Picker = scope.HarnessPicker;
  ModelPicker = scope.ComposerModelPicker;
});
after(() => { dom.window.close(); for (const key of ["window", "document", "HTMLElement", "Node", "IS_REACT_ACT_ENVIRONMENT", "requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"]) delete global[key]; });
async function mountComponent(Component, props) {
  const root = createRoot(document.getElementById("root"));
  await React.act(async () => root.render(React.createElement(Component, props)));
  return () => React.act(async () => root.unmount());
}
async function mount(props) {
  return mountComponent(Picker, props);
}
function harnessOptions() {
  return [...document.querySelectorAll(".harness-picker-menu > .menu-item")].filter((node) => node.textContent !== "Model settings");
}
test("harness picker exposes five entries, switches supported runtimes and opens Models", async () => {
  const changes = []; let settings = 0;
  const cleanup = await mount({ backend: "codex", busy: false, onChange: async (id) => changes.push(id), onSettings: () => { settings++; } });
  try {
    assert.deepEqual(changes, []);
    const open = () => React.act(async () => document.querySelector(".harness-picker-trigger").click());
    await open();
    const options = harnessOptions();
    assert.equal(options.length, 5);
    assert.ok(document.querySelector('[aria-label="Model settings"]'));
    assert.deepEqual(options.map((node) => node.querySelector(".menu-item-body").textContent), ["Codex", "Claude Code", "Antigravity", "OpenCode", "Archimedes"]);
    assert.equal(options[1].disabled, false); assert.equal(options[2].disabled, false);
    await React.act(async () => options[2].click());
    assert.deepEqual(changes, ["antigravity"]);
    await open();
    await React.act(async () => harnessOptions()[4].click());
    assert.deepEqual(changes, ["antigravity", "api"]);
    await open();
    await React.act(async () => {
      const menu = document.querySelector('[role="menu"]');
      menu.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    assert.equal(document.activeElement.getAttribute("aria-label"), "Model settings");
    await React.act(async () => document.querySelector('[aria-label="Model settings"]').click());
    assert.equal(settings, 1);
    assert.ok(!document.querySelector(".harness-picker-menu"));
  } finally { await cleanup(); }
});
test("model search keeps text keys in the input and lets Escape and Tab dismiss the menu", { timeout: 10_000 }, async () => {
  const catalog = Array.from({ length: 100 }, (_, index) => ({ id: `qwen/model-${index}` }));
  const props = { bridge: { listCodexModelCatalog: async () => ({ models: catalog }) }, native: { backend: "codex", binary: "/fixture/codex", model: "current" }, workspace: "/fixture", defaultModel: "", profiles: [], value: "", disabled: false, bound: false, onChange: () => {}, onSettings: () => {} };
  const cleanup = await mountComponent(ModelPicker, props);
  try {
    await React.act(async () => document.querySelector(".harness-picker-trigger").click());
    await React.act(async () => [...document.querySelectorAll(".menu-item")].find(node => node.textContent === "Load agent models").click());
    const input = document.querySelector(".composer-model-search");
    assert.ok(input, "a large catalog shows the model search");
    await React.act(async () => {
      input.focus();
      input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "q", bubbles: true }));
    });
    assert.equal(document.activeElement, input, "text keys must not move focus to a menu item");
    await React.act(async () => input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    assert.equal(document.activeElement, input, "arrow keys must stay in the search field");
    await React.act(async () => input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.ok(!document.querySelector('[role="menu"]'), "Escape closes the picker from the search field");
    await React.act(async () => document.querySelector(".harness-picker-trigger").click());
    await React.act(async () => document.querySelector(".composer-model-search").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    assert.ok(!document.querySelector('[role="menu"]'), "Tab closes the picker from the search field");
  } finally { await cleanup(); }
});

test("busy state disables switching and failed saves keep the current harness", async () => {
  let cleanup = await mount({ backend: "api", busy: true, onChange: async () => {}, onSettings: () => {} });
  assert.equal(document.querySelector(".harness-picker-trigger").disabled, true);
  await cleanup();
  cleanup = await mount({ backend: "api", busy: false, onChange: async () => { throw new Error("Save failed"); }, onSettings: () => {} });
  try {
    await React.act(async () => document.querySelector(".harness-picker-trigger").click());
    await React.act(async () => harnessOptions()[0].click());
    assert.match(document.querySelector('[role="alert"]').textContent, /Save failed/);
    assert.match(document.querySelector(".harness-picker-trigger").textContent, /Archimedes/);
  } finally { await cleanup(); }
});

test("an established chat explains that another harness starts a new chat", async () => {
  const changes = [];
  const cleanup = await mount({ backend: "codex", bound: true, busy: false, onChange: async (id) => changes.push(id), onSettings: () => {} });
  try {
    await React.act(async () => document.querySelector(".harness-picker-trigger").click());
    const options = harnessOptions();
    assert.equal(options[0].title, "");
    assert.match(document.querySelector(".harness-picker-notice").textContent, /Start a new chat to use this agent/);
    for (const option of options.slice(1)) assert.match(option.title, /Start a new chat to use this agent/);
    await React.act(async () => options[1].click());
    assert.deepEqual(changes, ["claude"]);
  } finally { await cleanup(); }
});
