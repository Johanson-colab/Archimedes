const assert = require("node:assert/strict");
const test = require("node:test");
const { verify } = require("../scripts/verify-package.cjs");

for (const [platform, separator] of [["POSIX", "/"], ["Windows", "\\"]]) {
  test(`verify packed production dependencies with ${platform} ASAR entries`, () => {
    const archive = "test-app.asar";
    const parents = ["node_modules", "jsdom"];
    const child = ["node_modules", "tough-cookie", "package.json"].join(separator);
    const parent = [...parents, "package.json"].join(separator);
    const manifest = new Map([
      ["package.json", { version: "0.1.0", dependencies: { jsdom: "^29.0.0" } }],
      [parent, { version: "29.1.1", dependencies: { "tough-cookie": "^6.0.0" } }],
      [child, { version: "6.0.0" }],
    ]);
    const reads = [];
    const asar = {
      listPackage(file) {
        assert.equal(file, archive);
        return [...manifest.keys()].map(name => separator + name);
      },
      extractFile(file, name) {
        assert.equal(file, archive);
        reads.push(name);
        assert.ok(manifest.has(name), `unexpected ${platform} ASAR read: ${name}`);
        return Buffer.from(JSON.stringify(manifest.get(name)));
      },
    };

    assert.equal(verify(archive, { asar, separator }).checked, 2);
    assert.deepEqual(reads.splice(0), ["package.json", parent, child]);
    manifest.delete(child);
    assert.throws(() => verify(archive, { asar, separator }), /tough-cookie \(required by jsdom@29\.1\.1\)/);
    assert.deepEqual(reads, ["package.json", parent]);
  });
}

test("allows the native onnxruntime backend to be omitted when the renderer uses browser WASM", () => {
  const archive = "browser-wasm.asar";
  const transformers = "node_modules/@huggingface/transformers/package.json";
  const native = "node_modules/onnxruntime-node/package.json";
  const manifest = new Map([
    ["package.json", { version: "0.1.0", dependencies: { "@huggingface/transformers": "4.3.2" } }],
    [transformers, { version: "4.3.2", dependencies: { "onnxruntime-node": "1.30.0" } }],
  ]);
  const asar = {
    listPackage: () => [...manifest.keys()].map(name => "/" + name),
    extractFile: (_file, name) => Buffer.from(JSON.stringify(manifest.get(name))),
  };

  const browserOnly = verify(archive, { asar, separator: "/" });
  assert.equal(browserOnly.checked, 1);
  assert.deepEqual(browserOnly.optionalMissing, [
    "onnxruntime-node (required by @huggingface/transformers@4.3.2) (browser WASM runtime is used instead)",
  ]);

  manifest.set(native, { version: "1.30.0" });
  const installed = verify(archive, { asar, separator: "/" });
  assert.equal(installed.checked, 2);
  assert.deepEqual(installed.optionalMissing, []);
});
