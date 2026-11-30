const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createPreviewTool } = require('./paper-slides-preview-tool.cjs');
function fixture(t, approve = async () => true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-preview-tool-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'deck.pptx'); fs.writeFileSync(source, 'PK fixture'); let calls = 0;
  const tool = createPreviewTool({ workspace: root, approve, runtime: { launchEnvironment: () => ({ ARCHIMEDES_SLIDES_PYTHON: '/managed/python', ARCHIMEDES_SLIDES_PREVIEW: '/managed/preview.py' }) }, run: async (_command, args) => {
    calls++; const directory = args[2]; fs.writeFileSync(path.join(directory, 'input.pdf'), 'PDF fixture'); fs.writeFileSync(path.join(directory, 'slide-001.png'), 'PNG fixture');
    return JSON.stringify({ pdf: path.join(directory, 'input.pdf'), images: [path.join(directory, 'slide-001.png')] });
  } });
  return { root, source, tool, calls: () => calls };
}
test('preview is an explicitly approved bounded conversion rather than arbitrary shell execution', async t => {
  let request; const f = fixture(t, async value => { request = value; return true; });
  const result = await f.tool.invoke({ pptxPath: f.source, outputDirectory: 'preview' });
  assert.equal(result.pdf, path.join(f.root, 'preview/deck.pdf'));
  assert.equal(fs.readFileSync(result.images[0], 'utf8'), 'PNG fixture');
  assert.match(request.command, /deck.pptx/); assert.match(request.reason, /no shell/); assert.equal(f.calls(), 1);
});
test('denial does not run the converter or create output', async t => {
  const f = fixture(t, async () => false);
  await assert.rejects(f.tool.invoke({ pptxPath: f.source, outputDirectory: 'preview' }), /not approved/);
  assert.equal(f.calls(), 0); assert.equal(fs.existsSync(path.join(f.root, 'preview')), false);
});
test('outside paths, linked output directories and arbitrary arguments are rejected', async t => {
  const f = fixture(t), outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slides-preview-outside-')));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  await assert.rejects(f.tool.invoke({ pptxPath: f.source, outputDirectory: outside }), /inside this workspace/);
  await assert.rejects(f.tool.invoke({ pptxPath: f.source, outputDirectory: 'preview', command: 'arbitrary command' }), /Unsupported/);
  fs.symlinkSync(outside, path.join(f.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.tool.invoke({ pptxPath: f.source, outputDirectory: 'linked' }), /real workspace directories/);
  assert.equal(f.calls(), 0); assert.deepEqual(fs.readdirSync(outside), []);
});
test('a changed PPTX requires another approval', async t => {
  let f; f = fixture(t, async () => { fs.appendFileSync(f.source, 'changed'); return true; });
  await assert.rejects(f.tool.invoke({ pptxPath: f.source, outputDirectory: 'preview' }), /changed during approval/);
  assert.equal(f.calls(), 0);
});
