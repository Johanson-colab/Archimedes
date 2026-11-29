// Isolated native Trash smoke test plus matched React list/detail screenshots.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'docs/assets/research-app-delete');
if (process.versions.electron) {
  const { app, BrowserWindow, shell } = require('electron');
  const input = process.argv.find(arg => arg.startsWith('--input='))?.slice(8);
  app.setPath('userData', path.join(input, 'profile'));
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { sandbox: true } });
    for (const theme of ['paper', 'charcoal']) for (const surface of ['list', 'detail']) for (const version of ['before', 'after']) {
      await window.loadFile(path.join(input, `${theme}-${surface}-${version}.html`));
      fs.writeFileSync(path.join(output, `${theme}-${surface}-${version}.png`), (await window.webContents.capturePage()).toPNG());
    }
    const { createResearchAppRuntime } = require('../electron/research-app-runtime.cjs');
    const { createAppDeletion } = require('../electron/research-app-delete.cjs');
    const workspace = path.join(input, 'workspace'), directory = path.join(workspace, 'research-apps', 'trash-smoke');
    fs.mkdirSync(path.join(directory, 'public'), { recursive: true });
    fs.mkdirSync(path.join(directory, '.data'));
    fs.writeFileSync(path.join(directory, '.data/results.txt'), 'synthetic smoke-test data');
    fs.writeFileSync(path.join(directory, 'research-app.json'), JSON.stringify({ schemaVersion: 1, id: 'trash-smoke', name: 'Trash smoke fixture', category: 'analysis', runtime: { kind: 'static', entry: 'public/index.html' } }));
    fs.writeFileSync(path.join(directory, 'public/index.html'), '<h1>Synthetic Trash fixture</h1>');
    const runtime = createResearchAppRuntime({ approve: async () => true });
    try {
      const running = await runtime.start(workspace, 'trash-smoke'); assert.equal(running.status, 'running');
      let bundleName;
      const deletion = createAppDeletion({ runtime, approve: async () => true, trash: async bundle => { bundleName = path.basename(bundle); await shell.trashItem(bundle); } });
      assert.deepEqual(await deletion.deleteApp(workspace, 'trash-smoke'), { deleted: true });
      assert.equal(fs.existsSync(directory), false); assert.equal(runtime.list(workspace).length, 0);
      await assert.rejects(fetch(running.url));
      const result = { nativeTrash: true, runtimeStopped: true, listEntryRemoved: true, recoveryChecked: false };
      if (process.platform === 'darwin') {
        const trashed = path.join(os.homedir(), '.Trash', bundleName);
        assert.equal(fs.readFileSync(path.join(trashed, 'app/.data/results.txt'), 'utf8'), 'synthetic smoke-test data');
        assert.ok(fs.existsSync(path.join(trashed, 'restore.json')));
        // Remove only this newly created fixture from Trash and restore its source.
        const recovered = path.join(input, 'recovered-fixture'); fs.renameSync(trashed, recovered);
        fs.renameSync(path.join(recovered, 'app'), directory);
        assert.equal(runtime.list(workspace)[0].id, 'trash-smoke'); result.recoveryChecked = true;
      }
      fs.writeFileSync(path.join(output, 'native-result.json'), JSON.stringify(result, null, 2) + '\n');
      console.log(JSON.stringify(result));
    } finally { await runtime.shutdown(); }
    window.destroy(); app.quit();
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  (async () => {
    const React = require('react'), { renderToStaticMarkup } = require('react-dom/server'), { createPortal } = require('react-dom');
    const { transformWithOxc } = await import('vite');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'research-app-delete-audit-'));
    fs.mkdirSync(output, { recursive: true });
    try {
      for (const version of ['before', 'after']) {
        const read = file => version === 'before' ? execFileSync('git', ['show', `6fa4fcf:${file}`], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, file), 'utf8');
        const scope = { React, ...React, ...require('lucide-react'), createPortal, researchAppContext: () => ({}), useUISettings: () => ({ t: value => value, language: 'en' }), researchAppCategories: [{ id: 'analysis', label: 'Analysis & visualization' }] };
        for (const [name, exports] of [['Menu', 'MenuSurface, MenuItem'], ['StateView', 'StateView'], ['ResearchAppsView', 'ResearchAppsView']]) {
          const source = read(`src/${name}.tsx`).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/export default function/g, 'function').replace(/export function/g, 'function');
          const { code } = await transformWithOxc(source, `${name}.tsx`, { jsx: { runtime: 'classic' } });
          Object.assign(scope, new Function(...Object.keys(scope), `${code.replace(/^export \{\};?$/gm, '')}\nreturn {${exports}};`)(...Object.values(scope)));
        }
        const css = ['tokens.css', 'styles.css', 'research-app-runtime.css'].map(file => read(`src/${file}`)).join('\n');
        const apps = ['Dataset Discovery Desk', 'Molecule Workbench', 'scRNA-seq QC Studio'].map((name, index) => ({ id: `app-${index}`, name, description: ['Find public datasets and save a local shortlist.', 'Inspect molecular structures and descriptors.', 'Inspect cell quality and preview filtering thresholds.'][index], category: 'analysis', installed: true, pinned: false, status: 'stopped', delivery: { status: 'ready' } }));
        for (const surface of ['list', 'detail']) {
          const html = renderToStaticMarkup(React.createElement(scope.ResearchAppsView, { workspace: '/research', apps, appId: surface === 'detail' ? 'app-2' : undefined, bridge: {}, onRefresh() {}, onOpen() {}, onBack() {} }));
          for (const theme of ['paper', 'charcoal']) fs.writeFileSync(path.join(temporary, `${theme}-${surface}-${version}.html`), `<!doctype html><html data-theme="${theme}"><meta charset="utf-8"><style>${css}\nhtml,body{margin:0;height:100%;}main{height:100vh;background:var(--surface-ground)}</style><main>${html}</main>`);
        }
      }
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      execFileSync(require('electron'), [__filename, `--input=${temporary}`], { cwd: root, env, timeout: 45000, stdio: 'inherit' });
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
