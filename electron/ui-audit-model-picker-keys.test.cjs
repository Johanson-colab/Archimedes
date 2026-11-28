const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const menu = fs.readFileSync(path.join(__dirname, "../src/Menu.tsx"), "utf8");
const picker = fs.readFileSync(path.join(__dirname, "../src/HarnessPicker.tsx"), "utf8");

test("menu typeahead ignores text input events while Escape and Tab still dismiss", () => {
  assert.match(menu, /closest\("input, textarea, \[contenteditable='true'\]"\) && event\.key !== "Tab"/);
  const input = /<input className="composer-model-search"[\s\S]*?\/>/.exec(picker)?.[0];
  assert.ok(input, "the model search field should exist");
  assert.ok(!input.includes("onKeyDown"), "the search field must let key events reach the menu");
});
