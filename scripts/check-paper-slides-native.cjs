// Opt-in, authenticated native-provider test. Synthetic input; no MinerU/PDF upload.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { app, net } = require('electron');
const backend = process.argv[2];
if (!['codex', 'claude'].includes(backend)) throw new Error('Run with Electron and choose codex or claude.');
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'archimedes-slides-native-')));
app.setPath('userData', path.join(temporary, 'profile'));
app.whenReady().then(async () => {
  const manager = require('../electron/paper-slides-environment.cjs').initialize({ root: path.join(os.homedir(), 'Library/Application Support/Archimedes/paper-slides-runtime'), fetchImpl: (...args) => net.fetch(...args) });
  if ((await manager.inspect()).status !== 'ready') await manager.prepare();
  const config = require('../electron/agent-backend-config.cjs');
  config.initialize(path.join(os.homedir(), 'Library/Application Support/Archimedes'));
  const workspace = path.join(temporary, 'work'); fs.mkdirSync(workspace);
  const theme = backend === 'codex' ? 'dark' : 'light';
  fs.writeFileSync(path.join(workspace, 'slide_spec.json'), JSON.stringify({ deck_title: 'Synthetic native test', slides: [
    { id: 's1', template_layout: 'cover', template_text: { title: 'Native template test', subtitle: 'Synthetic integration fixture' }, elements: [], speaker_notes: 'No research claim is made.' },
    { id: 's2', template_layout: 'closing', template_text: { title: 'Verified output', subtitle: 'Synthetic integration fixture' }, elements: [], speaker_notes: 'No paper was uploaded.' },
  ] }));
  const native = require('../electron/agent/external-backend.cjs');
  try {
    const response = await native.runNative({ config: { ...config.get().profiles[backend], backend, permissionMode: backend === 'codex' ? 'workspace-write' : 'ask' }, workspace,
      thread: { id: randomUUID(), mode: 'free-chat', turns: [], events: [] }, turn: { id: randomUUID(), user_message: 'This is a render-only integration test using synthetic data, not a paper conversion. Do not call MinerU, use the network, install anything, read other projects, or change slide_spec.json. The host already prepared the environment and selected the native template. Read the bundled skill instructions, run the supplied managed Python with -m scripts.render_pptx on the existing ' + JSON.stringify(path.join(workspace, 'slide_spec.json')) + ' and save ' + JSON.stringify(path.join(workspace, 'deck.pptx')) + '. Then run -m scripts.export_preview on that deck into ' + JSON.stringify(path.join(workspace, 'preview')) + '. Skip extraction, outline generation and paper audit because this fixed fixture intentionally has no PDF. Stop after reporting the two output paths.' },
      researchSkill: 'paper-to-slides', slidesTemplate: theme, ephemeral: backend === 'codex', disableSharedEnvironment: true,
      bindings: { get: () => null, save: () => {} }, approve: async () => true, timeoutMs: 180000,
    });
    if (!fs.existsSync(path.join(workspace, 'deck.pptx')) || !fs.existsSync(path.join(workspace, 'preview/deck.pdf')) || !fs.existsSync(path.join(workspace, 'preview/slide-002.png'))) throw new Error('The native provider did not produce all required fixture outputs. ' + String(response).slice(-3500));
    console.log(JSON.stringify({ backend, template: theme, pptx: true, pdf: true, images: 2, workspace }));
  } finally { native.closeAllNativeClients(); }
  app.quit();
}).catch(error => { console.error(error.message); app.exit(1); });
