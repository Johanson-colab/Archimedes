#!/usr/bin/env node
/**
 * Agent-context guard.
 *
 * Converts the remaining root instructions and repository documentation into
 * checks:
 * - root instructions stay within a context budget and only name real scripts
 * - every local Markdown link resolves
 * - the generated inventory is current and retired notes are gone
 * - bundled Skill packages have valid frontmatter and live links
 * - source files keep the documented whitespace and test naming conventions
 *
 * `--write` refreshes docs/agent-context/inventory.json and INVENTORY.md.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file) => fs.existsSync(path.join(root, file));
const errors = [];
const fail = (message) => errors.push(message);

const ROOT_LIMIT = 1800;
const SKILL_LIMIT = 64 * 1024;
const INVENTORY_JSON = "docs/agent-context/inventory.json";
const INVENTORY_MD = "docs/agent-context/INVENTORY.md";

// Point-in-time delivery notes and superseded contracts. Their durable behavior
// is covered by tests and current reference docs; git keeps the history.
const RETIRED = [
  "docs/benchmark-radar-ui-polish.md",
  "docs/codex-compaction-fix.md",
  "docs/collaboration-foundation.md",
  "docs/collaboration-server.md",
  "docs/comments.md",
  "docs/create-delivery-validation.md",
  "docs/paper-writing-fonts.md",
  "docs/project-members.md",
  "docs/quiet-build-log.md",
  "docs/sidebar-footer.md",
  "docs/sidebar-order.md",
  "docs/sidebar-workbench-arrows.md",
  "docs/slash-command-cleanup.md",
  "docs/structured-checkout-files.md",
  "docs/thread-visibility.md",
  "docs/workbench-journey-beta.md",
];

const ROOT_CLAIMS = [
  {
    text: "Run npm run check before handoff.",
    class: "mechanically-enforceable",
    enforcement: "package.json check script; this guard; test:core",
  },
  {
    text: "Read the implementation and tests before changing behavior.",
    class: "irreducible-judgment",
    enforcement: "review only; docs cannot establish runtime truth",
  },
  {
    text: "Do not weaken or delete tests; report platform failures.",
    class: "irreducible-judgment",
    enforcement: "review only; a test cannot prove it was not weakened",
  },
  {
    text: "Preserve unrelated work; ask before deleting files or rewriting history.",
    class: "irreducible-judgment",
    enforcement: "review only",
  },
  {
    text: "Never commit secrets or generated output.",
    class: "mechanically-enforceable",
    enforcement: ".gitignore; this guard rejects developer paths and secret-shaped values in docs",
  },
  {
    text: "User-facing strings live in src/i18n/translations with English keys and Chinese values.",
    class: "mechanically-enforceable",
    enforcement: "electron/i18n-translations.test.cjs (coverage, sorting, merge)",
  },
  {
    text: "Reuse existing UI primitives and theme tokens; no hardcoded colors.",
    class: "mechanically-enforceable",
    enforcement: "scripts/check-theme-tokens.mjs; primitive choice remains review-only",
  },
  {
    text: "Behavior changes need tests; UI changes need matched before/after screenshots.",
    class: "irreducible-judgment",
    enforcement: "review only; the correct state and viewport are task-specific",
  },
  {
    text: "Obtain an issue and written core-team approval for high-blast-radius changes.",
    class: "irreducible-judgment",
    enforcement: "review only; process policy, not code",
  },
];

function walk(dir, predicate = () => true) {
  if (!exists(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (["node_modules", ".git", "release", "dist"].includes(entry.name)) continue;
    const child = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(child, predicate));
    else if (predicate(child)) out.push(child);
  }
  return out;
}

function docFiles() {
  return walk("docs", (file) => file.endsWith(".md") && !file.startsWith("docs/agent-context/") && !file.startsWith("docs/assets/"));
}

function skillFiles() {
  return walk("electron/assets", (file) => file.endsWith("/SKILL.md"));
}

function parseFrontmatter(text) {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const fields = {};
  let key = null;
  for (const line of match[1].split("\n")) {
    const start = line.match(/^([a-z][\w-]*):\s*(.*)$/i);
    if (start) {
      key = start[1];
      fields[key] = start[2].trim().replace(/^[>|]-?\s*$/, "");
    } else if (key && line.trim()) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    }
  }
  return fields;
}

function localLinks(text) {
  const links = [];
  for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    let target = match[1].trim();
    if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
    target = target.split(/\s+/)[0].split("#")[0].split("?")[0];
    if (!target || target === "url" || /^(https?:|mailto:|archimedes:|data:)/i.test(target)) continue;
    links.push(target);
  }
  return links;
}

function headingClaims(text) {
  return [...text.matchAll(/^(#{2,3})\s+(.+)$/gm)].map((match) => {
    const heading = match[2].trim();
    const lower = heading.toLowerCase();
    let claimClass = "irreducible-judgment";
    if (/(verification|validation|test|screenshot|evidence)/.test(lower)) claimClass = "restates-artifact";
    else if (/(route|endpoint|api|schema|data model|type|command|configuration|catalog)/.test(lower)) claimClass = "restates-code";
    return { text: heading, class: claimClass };
  });
}

function classifyDoc(file, text) {
  const title = (text.match(/^#\s+(.+)$/m) || [null, path.basename(file, ".md")])[1];
  const lower = file.toLowerCase();
  if (lower.includes("/adr-")) return { title, kind: "decision", status: "active" };
  if (lower.includes("/superpowers/plans/")) return { title, kind: "implementation-plan", status: "historical" };
  if (lower.includes("/superpowers/specs/")) return { title, kind: "design-spec", status: "historical" };
  if (lower.includes("docs/collaboration/")) return { title, kind: "collaboration-contract", status: "active" };
  if (/(tracks #|pr #|this change|base: |on this mac|before\/after)/i.test(text)) {
    return { title, kind: "delivery-evidence", status: "historical" };
  }
  return { title, kind: "reference", status: "active" };
}

function inventory() {
  const docs = docFiles().map((file) => {
    const text = read(file);
    const meta = classifyDoc(file, text);
    return {
      path: file,
      title: meta.title,
      bytes: Buffer.byteLength(text),
      lines: text.split("\n").length,
      kind: meta.kind,
      status: meta.status,
      claims: headingClaims(text).slice(0, 12),
    };
  });
  const skills = skillFiles().map((file) => {
    const text = read(file);
    const frontmatter = parseFrontmatter(text) || {};
    return { path: file, name: frontmatter.name || "", bytes: Buffer.byteLength(text) };
  });
  return {
    generatedBy: "scripts/check-agent-context.mjs",
    root: { path: "AGENTS.md", bytes: Buffer.byteLength(read("AGENTS.md")), limit: ROOT_LIMIT, claims: ROOT_CLAIMS },
    retired: RETIRED,
    totals: {
      docs: docs.length,
      docBytes: docs.reduce((total, doc) => total + doc.bytes, 0),
      skills: skills.length,
      skillBytes: skills.reduce((total, skill) => total + skill.bytes, 0),
    },
    docs,
    skills,
  };
}

function renderInventory(data) {
  const rows = data.docs
    .map((doc) => `| ${doc.path} | ${doc.bytes} | ${doc.kind} | ${doc.status} |`)
    .join("\n");
  return `# Agent context inventory\n\nGenerated by \`scripts/check-agent-context.mjs\`. Do not edit by hand.\n\n## Root instructions\n\n\`AGENTS.md\` is ${data.root.bytes} bytes (limit ${data.root.limit}). It is the only repository text every coding agent loads. Its claims are classified in \`inventory.json\`.\n\n## Documents\n\n| File | Bytes | Kind | Status |\n| --- | ---: | --- | --- |\n${rows}\n\n## Retired notes\n\n${data.retired.map((file) => `- \`${file}\``).join("\n")}\n\n## Bundled Skills\n\n${data.totals.skills} product Skill manifests, ${data.totals.skillBytes} bytes total. They are shipped content for the app, not repository-agent instructions; the guard validates their frontmatter and local links.\n\n## Totals\n\n- Documents: ${data.totals.docs} (${data.totals.docBytes} bytes)\n- Skills: ${data.totals.skills} (${data.totals.skillBytes} bytes)\n`;
}

function checkRootInstructions() {
  const text = read("AGENTS.md");
  if (Buffer.byteLength(text) > ROOT_LIMIT) {
    fail(`AGENTS.md is ${Buffer.byteLength(text)} bytes; budget is ${ROOT_LIMIT}. Move detail into executable checks.`);
  }
  if (!/^#\s+\S+/m.test(text)) fail("AGENTS.md needs one H1 title");
  if (!text.includes("npm run check")) fail("AGENTS.md must name the npm run check entry point");
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts || {});
  for (const match of text.matchAll(/`npm run ([\w:-]+)/g)) {
    if (!scripts.includes(match[1])) fail(`AGENTS.md references missing package script ${match[1]}`);
  }
  for (const forbidden of ["## Project Structure", "## Build, Test", "src/ contains", "electron/ contains"]) {
    if (text.includes(forbidden)) fail(`AGENTS.md still restates repository structure: ${forbidden}`);
  }
}

function checkLinks() {
  const files = ["AGENTS.md", "README.md", "README.zh-CN.md", ...docFiles()];
  for (const file of files) {
    for (const target of localLinks(read(file))) {
      const resolved = target.startsWith("/")
        ? path.posix.join("docs", target)
        : path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
      if (!exists(resolved)) fail(`${file}: broken local link -> ${target}`);
    }
  }
}

function checkRetiredDocs() {
  for (const file of RETIRED) {
    if (exists(file)) fail(`${file} is retired in the audit; remove it or restore it to the active set.`);
  }
}

function checkSkills() {
  const files = skillFiles();
  if (files.length < 40) fail(`expected the bundled Skill packages, found ${files.length}`);
  const names = new Map();
  for (const file of files) {
    const text = read(file);
    if (Buffer.byteLength(text) > SKILL_LIMIT) fail(`${file}: exceeds the ${SKILL_LIMIT}-byte Skill limit`);
    const frontmatter = parseFrontmatter(text);
    if (!frontmatter) {
      fail(`${file}: missing YAML frontmatter`);
      continue;
    }
    const name = (frontmatter.name || "").trim();
    const description = (frontmatter.description || "").trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) fail(`${file}: invalid Skill name "${name}"`);
    if (description.length < 20) fail(`${file}: description is too short to route on`);
    if (names.has(name) && !file.includes("/paper2slides/")) {
      fail(`${file}: duplicate Skill name ${name} (also ${names.get(name)})`);
    }
    names.set(name, file);
    if (/(?:\/Users\/[A-Za-z]|\/home\/[a-z]|[A-Z]:\\\\Users)/.test(text)) {
      fail(`${file}: contains a developer absolute path`);
    }
    for (const target of localLinks(text)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
      if (!exists(resolved)) fail(`${file}: broken local link -> ${target}`);
    }
  }
}

function checkSourceHygiene() {
  const code = [
    ...walk("src", (file) => /\.(ts|tsx|css)$/.test(file)),
    ...walk("electron", (file) => /\.(cjs|mjs|js)$/.test(file)),
    ...walk("server", (file) => /\.(cjs|mjs|js)$/.test(file)),
    ...walk("shared", (file) => /\.(cjs|mjs|js|ts)$/.test(file)),
  ];
  for (const file of code) {
    if (read(file).includes("\t")) fail(`${file}: contains a tab; use two-space indentation`);
  }
  for (const file of [...walk("electron", (entry) => /\.test\./.test(entry)), ...walk("server", (entry) => /\.test\./.test(entry))]) {
    if (!file.endsWith(".test.cjs")) fail(`${file}: Node tests must use *.test.cjs`);
  }
  for (const file of walk("src", (entry) => entry.endsWith(".tsx"))) {
    const base = path.posix.basename(file);
    if (!/^[A-Z][A-Za-z0-9]*\.tsx$/.test(base) && !/^[a-z0-9][a-z0-9.-]*\.tsx$/.test(base)) {
      fail(`${file}: component files must be PascalCase; supporting modules use lowercase-kebab`);
    }
  }
}

function checkSecrets() {
  const files = ["AGENTS.md", ...docFiles()];
  const secret = /(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S+|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
  for (const file of files) {
    if (secret.test(read(file))) fail(`${file}: looks like it contains a credential or private key`);
  }
}

function checkInventory(data) {
  if (!exists(INVENTORY_JSON)) {
    fail(`${INVENTORY_JSON} is missing; run node scripts/check-agent-context.mjs --write`);
    return;
  }
  if (read(INVENTORY_JSON) !== `${JSON.stringify(data, null, 2)}\n`) {
    fail(`${INVENTORY_JSON} is stale; run node scripts/check-agent-context.mjs --write`);
  }
  if (!exists(INVENTORY_MD)) fail(`${INVENTORY_MD} is missing; run node scripts/check-agent-context.mjs --write`);
}

function writeInventory(data) {
  fs.mkdirSync(path.join(root, "docs/agent-context"), { recursive: true });
  fs.writeFileSync(path.join(root, INVENTORY_JSON), `${JSON.stringify(data, null, 2)}\n`);
  fs.writeFileSync(path.join(root, INVENTORY_MD), renderInventory(data));
}

export function checkAgentContext() {
  errors.length = 0;
  checkRootInstructions();
  checkLinks();
  checkRetiredDocs();
  checkSkills();
  checkSourceHygiene();
  checkSecrets();
  const data = inventory();
  checkInventory(data);
  return { errors: [...errors], inventory: data };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes("--write");
  if (write) writeInventory(inventory());
  const result = checkAgentContext();
  if (result.errors.length) {
    console.error("Agent-context checks failed:\n");
    for (const error of result.errors) console.error(`  ✖ ${error}`);
    process.exitCode = 1;
  } else {
    console.log("Agent-context checks passed");
    console.log(`  ✓ root instructions ${result.inventory.root.bytes}/${result.inventory.root.limit} bytes`);
    console.log(`  ✓ ${result.inventory.totals.docs} documents, ${result.inventory.totals.docBytes} bytes`);
    console.log(`  ✓ ${result.inventory.totals.skills} Skill manifests, ${result.inventory.totals.skillBytes} bytes`);
    console.log("  ✓ local links resolve");
    console.log("  ✓ source and test naming conventions hold");
  }
}
