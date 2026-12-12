const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const news = require("./news.cjs");
const newsStore = require("./news-store.cjs");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-news-cluster-"));
}

function item(overrides = {}) {
  return {
    id: overrides.id,
    source: overrides.source || "hn",
    sourceLabel: overrides.sourceLabel || "Hacker News",
    title: overrides.title,
    url: overrides.url || `https://example.com/${overrides.id}`,
    author: "",
    publishedAt: overrides.publishedAt || new Date().toISOString(),
    score: overrides.score || 1,
    comments: 0,
    summary: "",
    tags: [],
    media: [],
    native: {},
  };
}

test("clustering groups the same story across sources and splits unrelated stories", () => {
  const dir = tempDir();
  news.initialize(dir);
  try {
    newsStore.upsertItems([
      item({ id: "hn:1", title: "Postman silently installs AI plugins" }),
      item({ id: "lb:1", source: "lobsters", sourceLabel: "Lobste.rs", title: "Postman silently installs AI plugins, researcher says" }),
      item({ id: "gh:1", source: "github", sourceLabel: "GitHub", title: "deepseek-ai/dsh-superagent-prototype" }),
    ]);
    news._computeClusters();
    const rows = newsStore.listItems({ sinceHours: 24 });
    const byId = new Map(rows.map((row) => [row.id, row]));
    assert.equal(byId.get("hn:1").clusterId, byId.get("lb:1").clusterId);
    assert.notEqual(byId.get("gh:1").clusterId, byId.get("hn:1").clusterId);
  } finally {
    newsStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings normalisation clamps values and drops invalid feeds", () => {
  const settings = news._normalizeSettings({
    view: "board",
    sources: { hn: false, unknown: true },
    rssFeeds: [{ url: "https://example.com/feed.xml", label: "Example" }, { url: "not-a-url" }, { url: "https://example.com/feed.xml" }],
    reddit: { subreddits: ["r/LocalLLaMA", "LocalLLaMA", "bad name!"] },
    watch: "agents, RAG, agents,  ",
    cadenceMinutes: 999,
    sinceHours: 999,
  });
  assert.equal(settings.view, "board");
  assert.equal(settings.sources.hn, false);
  assert.equal(settings.sources.github, true);
  assert.equal(settings.sources.unknown, undefined);
  assert.equal(settings.rssFeeds.length, 1);
  assert.deepEqual(settings.reddit.subreddits, ["LocalLLaMA"]);
  assert.deepEqual(settings.watch, ["agents", "RAG"]);
  assert.equal(settings.cadenceMinutes, 60);
  assert.equal(settings.sinceHours, 24);
});

test("public settings never return secrets and report configuration state", () => {
  const dir = tempDir();
  news.initialize(dir);
  try {
    news.setSettings({ reddit: { clientId: "client-id", clientSecret: "shh" }, x: { bearerToken: "token" }, github: { token: "ghp_secret" } });
    const settings = news.getSettings();
    assert.equal(settings.reddit.clientSecret, "");
    assert.equal(settings.reddit.configured, true);
    assert.equal(settings.x.bearerToken, "");
    assert.equal(settings.x.configured, true);
    assert.equal(settings.github.token, "");
    assert.equal(settings.github.configured, true);
  } finally {
    newsStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("turning clustering off stops the feed from reporting stored cluster ids", () => {
  const dir = tempDir();
  news.initialize(dir);
  try {
    newsStore.upsertItems([
      item({ id: "hn:1", title: "Postman silently installs AI plugins" }),
      item({ id: "lb:1", source: "lobsters", sourceLabel: "Lobste.rs", title: "Postman silently installs AI plugins, researcher says" }),
    ]);
    news._computeClusters();

    const grouped = news.list({ sinceHours: 24 });
    assert.equal(grouped.settings.clustering, true);
    assert.equal(grouped.items[0].clusterId, grouped.items[1].clusterId);
    assert.notEqual(grouped.items[0].clusterId, "");

    news.setSettings({ clustering: false });
    const ungrouped = news.list({ sinceHours: 24 });
    assert.equal(ungrouped.settings.clustering, false);
    assert.deepEqual(ungrouped.items.map((entry) => entry.clusterId), ["", ""]);

    // The stored assignment is kept, so turning the setting back on restores it.
    news.setSettings({ clustering: true });
    assert.equal(news.list({ sinceHours: 24 }).items[0].clusterId, grouped.items[0].clusterId);
  } finally {
    newsStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("clustering separates unrelated non-Latin stories that share a product name", () => {
  const unrelated = [
    ["Transformer 架构优化", "Transformer 视觉模型"],
    ["GPT-5 推理加速", "GPT-5 训练成本"],
    ["Rust 1.90 发布", "Rust 安全审计"],
    ["Linux 内核更新", "Linux 桌面环境"],
  ];
  for (const [left, right] of unrelated) {
    assert.ok(news._jaccard(news._titleTokens(left), news._titleTokens(right)) < 0.6, `${left} vs ${right}`);
  }

  // A reworded headline about the same story still clusters.
  const same = [
    ["大模型推理加速新方法", "大模型推理加速的新方法"],
    ["DeepSeek 发布新一代推理模型", "DeepSeek 正式发布新一代推理模型"],
  ];
  for (const [left, right] of same) {
    assert.ok(news._jaccard(news._titleTokens(left), news._titleTokens(right)) >= 0.6, `${left} vs ${right}`);
  }

  // Latin tokenisation is unchanged.
  assert.deepEqual([...news._titleTokens("Postman silently installs AI plugins")], ["postman", "silently", "installs", "plugins"]);
  assert.equal(news._jaccard(news._titleTokens("DeepSeek releases new reasoning model"), news._titleTokens("DeepSeek released a new reasoning model")), 0.6);
});

test("computeClusters does not merge two unrelated non-Latin stories", () => {
  const dir = tempDir();
  news.initialize(dir);
  try {
    newsStore.upsertItems([
      item({ id: "hn:1", title: "Transformer 架构优化" }),
      item({ id: "lb:1", source: "lobsters", sourceLabel: "Lobste.rs", title: "Transformer 视觉模型" }),
      item({ id: "hn:2", title: "大模型推理加速新方法" }),
      item({ id: "lb:2", source: "lobsters", sourceLabel: "Lobste.rs", title: "大模型推理加速的新方法" }),
    ]);
    news._computeClusters();
    const byId = new Map(newsStore.listItems({ sinceHours: 24 }).map((row) => [row.id, row]));
    assert.notEqual(byId.get("hn:1").clusterId, byId.get("lb:1").clusterId);
    assert.equal(byId.get("hn:2").clusterId, byId.get("lb:2").clusterId);
  } finally {
    newsStore.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
