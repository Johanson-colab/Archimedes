const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const news = require("./news.cjs");
const store = require("./news-store.cjs");

function profile(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-news-mark-read-"));
  t.after(() => {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  news.initialize(directory);
  return directory;
}

test("cached stories from disabled sources remain visible and unread", (t) => {
  profile(t);
  const now = new Date().toISOString();
  store.upsertItems([
    { id: "hn:cached", source: "hn", title: "Cached HN story", url: "https://news.ycombinator.com/item?id=1", publishedAt: now },
  ]);
  news.setSettings({ sources: { hn: false, github: false, arxiv: false, lobsters: false, reddit: false, rss: false, x: false } });
  const listed = news.list();
  assert.deepEqual(listed.sources, []);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].read, false);
});

test("marking a source read clears only that source's unread stories", async (t) => {
  profile(t);
  const now = new Date().toISOString();
  store.upsertItems([
    { id: "x-tavily:1", source: "x-tavily", title: "First post", url: "https://x.com/Lab/status/1", publishedAt: now },
    { id: "x-tavily:2", source: "x-tavily", title: "Second post", url: "https://x.com/Lab/status/2", publishedAt: now },
    { id: "rss:1", source: "rss", title: "Feed story", url: "https://lab.example/story", publishedAt: now },
  ]);
  news.markAllRead("x-tavily");
  assert.equal(store.listItems({ source: "x-tavily" }).every((item) => item.read), true);
  assert.equal(store.listItems({ source: "rss" }).every((item) => !item.read), true);
  news.markAllRead("");
  assert.equal(store.listItems({}).every((item) => item.read), true);
});

test("mark all read only touches the stories the current filters show", (t) => {
  profile(t);
  const now = Date.now();
  const hoursAgo = (hours) => new Date(now - hours * 3600000).toISOString();
  store.upsertItems([
    { id: "hn:gpt-1", source: "hn", title: "GPT-5 reaches 90% on MMLU", url: "https://example.com/gpt-1", publishedAt: hoursAgo(1) },
    { id: "hn:gpt-2", source: "hn", title: "GPT-5 pricing announced", url: "https://example.com/gpt-2", publishedAt: hoursAgo(2) },
    { id: "hn:rust-1", source: "hn", title: "Rust 1.90 released", url: "https://example.com/rust-1", publishedAt: hoursAgo(3) },
    { id: "hn:old-1", source: "hn", title: "Old GPT story", url: "https://example.com/old-1", publishedAt: hoursAgo(24 * 6) },
  ]);
  store.setSaved("hn:gpt-2", true);
  const readIds = () => new Set(store.listItems({ sinceHours: 0, limit: 100 }).filter((item) => item.read).map((item) => item.id));

  // A search narrows the feed, so it must narrow "Mark all read" too.
  const search = { query: "GPT", sinceHours: 24 };
  assert.deepEqual(news.list(search).items.map((item) => item.id).sort(), ["hn:gpt-1", "hn:gpt-2"]);
  news.markAllRead(search);
  assert.deepEqual([...readIds()].sort(), ["hn:gpt-1", "hn:gpt-2"]);

  // The Saved filter scopes the same way.
  const saved = { savedOnly: true, sinceHours: 24 };
  assert.deepEqual(news.list(saved).items.map((item) => item.id), ["hn:gpt-2"]);
  news.markAllRead(saved);
  assert.deepEqual([...readIds()].sort(), ["hn:gpt-1", "hn:gpt-2"]);

  // The time range scopes the same way, so an out-of-range story stays unread.
  const week = { sinceHours: 168 };
  assert.equal(news.list(week).items.some((item) => item.id === "hn:old-1"), true);
  news.markAllRead(week);
  assert.deepEqual([...readIds()].sort(), ["hn:gpt-1", "hn:gpt-2", "hn:old-1", "hn:rust-1"]);

  // A story outside every filter the user looked at is still untouched.
  const narrow = { query: "Rust", sinceHours: 24 };
  assert.deepEqual(news.list(narrow).items.map((item) => item.id), ["hn:rust-1"]);
});

test("mark all read leaves stories the user never saw unread", (t) => {
  profile(t);
  const now = Date.now();
  store.upsertItems([
    { id: "hn:match", source: "hn", title: "GPT-5 reaches 90% on MMLU", url: "https://example.com/match", publishedAt: new Date(now - 3600000).toISOString() },
    { id: "hn:other", source: "hn", title: "Rust 1.90 released", url: "https://example.com/other", publishedAt: new Date(now - 7200000).toISOString() },
    { id: "hn:stale", source: "hn", title: "GPT-4 launch recap", url: "https://example.com/stale", publishedAt: new Date(now - 24 * 6 * 3600000).toISOString() },
  ]);
  const filters = { query: "GPT", sinceHours: 24 };
  // Everything the feed shows is unread, so the button is offered.
  assert.equal(news.list(filters).items.every((item) => !item.read), true);
  assert.equal(news.list(filters).items.length, 1);

  news.markAllRead(filters);

  const byId = new Map(store.listItems({ sinceHours: 0, limit: 100 }).map((item) => [item.id, item]));
  assert.equal(byId.get("hn:match").read, true);
  // Filtered out by the search, so the user never saw it.
  assert.equal(byId.get("hn:other").read, false);
  // Filtered out by the time range.
  assert.equal(byId.get("hn:stale").read, false);
  // Widening the view shows the stories that were kept unread.
  assert.equal(news.list({ sinceHours: 168 }).items.filter((item) => !item.read).length, 2);
});
