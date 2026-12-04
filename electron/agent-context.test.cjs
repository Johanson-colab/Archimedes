const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

test("agent-context guard passes", async () => {
  const { checkAgentContext } = await import("../scripts/check-agent-context.mjs");
  const result = checkAgentContext();
  assert.deepEqual(result.errors, []);
});

test("the root instruction budget stays below the documented limit", async () => {
  const { checkAgentContext } = await import("../scripts/check-agent-context.mjs");
  const { inventory } = checkAgentContext();
  assert.ok(inventory.root.bytes <= inventory.root.limit);
  assert.ok(inventory.root.bytes > 0);
  assert.ok(inventory.root.claims.some((claim) => claim.class === "irreducible-judgment"));
});

test("the inventory covers every active document and bundled skill", async () => {
  const { checkAgentContext } = await import("../scripts/check-agent-context.mjs");
  const { inventory } = checkAgentContext();
  const docs = fs.globSync("docs/**/*.md", { cwd: root })
    .filter((file) => !file.startsWith("docs/agent-context/") && !file.startsWith("docs/assets/"))
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
  assert.deepEqual(inventory.docs.map((doc) => doc.path).sort(), docs);
  assert.equal(inventory.skills.length, 60);
});
