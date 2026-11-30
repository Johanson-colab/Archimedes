const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execute } = require('./paper-slides-environment.cjs');
const name = 'archimedes_export_slides_preview';
const definition = { name, description: 'Convert a generated workspace PPTX to a PDF and slide PNGs using the verified Archimedes converter. Requires explicit host approval. Use this instead of running LibreOffice in the Codex sandbox.', inputSchema: { type: 'object', properties: { pptxPath: { type: 'string' }, outputDirectory: { type: 'string' } }, required: ['pptxPath', 'outputDirectory'], additionalProperties: false } };
function within(root, value) {
  if (typeof value !== 'string' || value.length > 4000) throw new Error('Provide a workspace path.');
  const resolved = path.resolve(root, value), relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('Preview paths must stay inside this workspace.');
  return resolved;
}
function ensureOutput(root, target) {
  let current = root;
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('Preview output must use real workspace directories.');
    if (!stat) fs.mkdirSync(current);
  }
}
function createPreviewTool({ workspace, runtime, approve, run = execute }) {
  const root = fs.realpathSync(workspace);
  async function invoke(args, signal) {
    if (!args || Object.keys(args).some(key => !['pptxPath', 'outputDirectory'].includes(key))) throw new Error('Unsupported preview arguments.');
    const source = within(root, fs.realpathSync(within(root, args.pptxPath))), output = within(root, args.outputDirectory);
    const stat = fs.statSync(source);
    if (!source.toLowerCase().endsWith('.pptx') || !stat.isFile() || stat.size > 200 * 1048576) throw new Error('Choose a PPTX smaller than 200 MB.');
    const env = runtime.launchEnvironment();
    if (!await approve({ command: `Export presentation preview\nPPTX: ${source}\nOutput directory: ${output}\nReplace matching PDF and slide PNG preview files only.`, cwd: root, reason: 'Use the verified Archimedes converter for this presentation only; no shell or broader sandbox permission is granted.', nativeMethod: name, signal })) throw new Error('Preview conversion was not approved.');
    signal?.throwIfAborted();
    const after = fs.statSync(source);
    if (after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('The PPTX changed during approval. Request its preview again.');
    ensureOutput(root, output);
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'archimedes-slide-preview-'));
    try {
      const snapshot = path.join(temporary, 'input.pptx'); fs.copyFileSync(source, snapshot);
      const result = JSON.parse(await run(env.ARCHIMEDES_SLIDES_PYTHON, [env.ARCHIMEDES_SLIDES_PREVIEW, snapshot, temporary, '--dpi', '120'], { env, signal, cwd: root, timeout: 240000 }));
      signal?.throwIfAborted();
      if (!Array.isArray(result.images) || !result.images.length || result.images.length > 120) throw new Error('Invalid preview output.');
      const expected = [path.join(temporary, 'input.pdf'), ...result.images.map((_, index) => path.join(temporary, `slide-${String(index + 1).padStart(3, '0')}.png`))];
      let total = 0;
      const destinations = expected.map((file, index) => {
        const current = fs.lstatSync(file); total += current.size;
        if (!current.isFile() || current.isSymbolicLink() || total > 200 * 1048576) throw new Error('Invalid or oversized slide preview.');
        const target = path.join(output, index ? path.basename(file) : path.basename(source, path.extname(source)) + '.pdf');
        const existing = fs.lstatSync(target, { throwIfNoEntry: false });
        if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Preview targets cannot be linked files.');
        return target;
      });
      ensureOutput(root, output);
      expected.forEach((file, index) => fs.copyFileSync(file, destinations[index]));
      return { pdf: destinations[0], images: destinations.slice(1) };
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  }
  return { definition, invoke };
}
module.exports = { createPreviewTool, name };
