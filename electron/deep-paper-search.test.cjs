const assert = require("node:assert/strict");
const test = require("node:test");
const { collapseWarnings, deepSearchPapers, deduplicatePapers, normalizeDeepSearchInput, requestModelJson, sanitizeSearchPlan } = require("./deep-paper-search.cjs");

test("normalizes deep-search input and bounds generated plans", () => {
  assert.deepEqual(normalizeDeepSearchInput({ prompt: "  Find nonlinear multi-agent control papers  ", topic: "Robotics/VLA", limit: 999 }), {
    prompt: "Find nonlinear multi-agent control papers",
    topic: "Robotics/VLA",
    limit: 24,
  });
  const plan = sanitizeSearchPlan({
    research_problem: "Formation control",
    domains: ["robotics", "robotics"],
    methods: ["distributed control"],
    year_range: { start: 2020, end: 2026 },
    queries: ["query one", "query two", "query three", "query four", "query five", "query six"],
  }, "Find formation-control papers", "Robotics/VLA");
  assert.deepEqual(plan.domains, ["robotics"]);
  assert.equal(plan.queries.length, 5);
  assert.deepEqual(plan.year_range, { start: 2020, end: 2026 });
});

test("deduplicates cross-provider papers and preserves richer metadata", () => {
  const papers = deduplicatePapers([
    { doi: "10.1/example", title: "Paper", abstract: "short", source: "semantic-scholar", citation_count: 2, pdf_url: "" },
    { doi: "10.1/EXAMPLE", title: "Paper", abstract: "a much longer abstract", source: "openalex", citation_count: 8, pdf_url: "https://example.test/paper.pdf" },
  ]);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].abstract, "a much longer abstract");
  assert.equal(papers[0].citation_count, 8);
  assert.equal(papers[0].pdf_url, "https://example.test/paper.pdf");
  assert.equal(papers[0].source, "semantic-scholar,openalex");
});

test("falls back transparently when no model is configured", async () => {
  const response = await deepSearchPapers({ prompt: "Find papers about nonlinear multi-agent formation control", topic: "robotics", limit: 5 }, {
    modelConfig: {},
    searchSources: async () => ({
      providers: ["Test index"], warnings: [], papers: [
        { s2_id: "one", title: "Nonlinear formation control for multi-agent systems", abstract: "Distributed control for robot teams.", authors: [], year: 2025, citation_count: 4, source: "test" },
        { s2_id: "two", title: "Unrelated vision paper", abstract: "Image classification.", authors: [], year: 2024, citation_count: 100, source: "test" },
      ],
    }),
  });
  assert.equal(response.results[0].paper.s2_id, "one");
  assert.match(response.warning, /Query expansion unavailable/);
  assert.match(response.warning, /Semantic reranking unavailable/);
  assert.deepEqual(response.providers, ["Test index"]);
});

test("collapses repeated provider warnings into one counted line", () => {
  assert.equal(collapseWarnings([]), "");
  assert.equal(
    collapseWarnings([
      "Semantic Scholar is rate-limiting anonymous requests; retry in a moment.",
      "Semantic Scholar is rate-limiting anonymous requests; retry in a moment.",
      "OpenAlex is rate-limiting anonymous requests; retry in a moment.",
    ]),
    "Semantic Scholar is rate-limiting anonymous requests; retry in a moment. (\u00d72) OpenAlex is rate-limiting anonymous requests; retry in a moment.",
  );
});

test("requestModelJson uses the Anthropic endpoint and auth scheme for an Anthropic provider", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({ content: [{ type: "text", text: '{"queries":["formation control"]}' }] }),
    };
  };
  const config = { provider: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6", apiKey: "anthropic-key" };
  const plan = await requestModelJson(config, [
    { role: "system", content: "Return JSON only." },
    { role: "user", content: "Find papers." },
  ], { fetchImpl });

  assert.deepEqual(plan, { queries: ["formation control"] });
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(calls[0].headers["x-api-key"], "anthropic-key");
  assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(calls[0].headers.Authorization, undefined);
  // Anthropic rejects a system role inside messages; it is a top-level field.
  assert.equal(calls[0].body.system, "Return JSON only.");
  assert.deepEqual(calls[0].body.messages, [{ role: "user", content: "Find papers." }]);
});

test("requestModelJson keeps the OpenAI-compatible path for other providers", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"queries":["x"]}' } }] }) };
  };
  const config = { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", apiKey: "openai-key" };
  await requestModelJson(config, [{ role: "system", content: "s" }, { role: "user", content: "u" }], { fetchImpl });

  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0].headers.Authorization, "Bearer openai-key");
  assert.equal(calls[0].headers["x-api-key"], undefined);
  assert.deepEqual(calls[0].body.messages, [{ role: "system", content: "s" }, { role: "user", content: "u" }]);
});
