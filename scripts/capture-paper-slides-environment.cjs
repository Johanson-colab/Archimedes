const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'docs/assets/slides-managed-runtime');
if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron');
  const input = process.argv.find(arg => arg.startsWith('--input='))?.slice(8);
  app.setPath('userData', path.join(input, 'profile'));
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ width: 1400, height: 1000, show: false, webPreferences: { sandbox: true } });
    for (const theme of ['paper', 'charcoal']) for (const version of ['before', 'after']) {
      await window.loadFile(path.join(input, `${theme}-${version}.html`));
      fs.writeFileSync(path.join(output, `${theme}-${version}.png`), (await window.webContents.capturePage()).toPNG());
    }
    window.destroy(); app.quit();
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  (async () => {
    const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
    const { transformWithOxc } = await import('vite');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'slides-ui-capture-'));
    fs.mkdirSync(output, { recursive: true });
    try {
      for (const version of ['before', 'after']) {
        const read = file => version === 'before' ? execFileSync('git', ['show', `1b9f8c7:${file}`], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, file), 'utf8');
        let first = true;
        const scope = { React, ...React, ...require('lucide-react'), useUISettings: () => ({ t: text => text }), useState: initial => {
          if (first) { first = false; return React.useState('/papers/example.pdf'); }
          return React.useState(initial === null ? { status: 'ready', stage: 'Environment ready', error: '', mineruConfigured: true, components: ['Python libraries', 'Node.js and slide renderer', 'LibreOffice converter'].map(name => ({ name, ready: true, source: 'managed' })) } : initial);
        } };
        const oldImages = { cover: 'slide-01.webp', motivation: 'slide-03.webp', architecture: 'slide-05.webp', collaboration: 'slide-09.webp', results: 'slide-14.webp', examples: 'slide-19.webp', training: 'slide-22.webp', evaluation: 'slide-24.webp' };
        const newImages = Object.fromEntries(Array.from({ length: 13 }, (_, i) => { const n = String(i + 1).padStart(2, '0'); return [`example${n}`, `coworkos-${n}.webp`]; }));
        const images = { ...(version === 'before' ? oldImages : newImages), lightTemplate: 'template-light.webp', darkTemplate: 'template-dark.webp' };
        for (const [name, file] of Object.entries(images)) {
          const asset = `src/assets/paper-to-slides/${file}`;
          const bytes = version === 'before' ? execFileSync('git', ['show', `1b9f8c7:${asset}`], { cwd: root }) : fs.readFileSync(path.join(root, asset));
          scope[name] = 'data:image/webp;base64,' + bytes.toString('base64');
        }
        for (const name of ['InlineNotice', 'PaperToSlidesView']) {
          const source = read(`src/${name}.tsx`).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/export default function/g, 'function').replace(/export function/g, 'function');
          const { code } = await transformWithOxc(source, `${name}.tsx`, { jsx: { runtime: 'classic' } });
          Object.assign(scope, new Function(...Object.keys(scope), `${code.replace(/^export \{\};?$/gm, '')}\nreturn {${name}};`)(...Object.values(scope)));
        }
        const markup = renderToStaticMarkup(React.createElement(scope.PaperToSlidesView, { workspace: '/research', bridge: {}, busy: false, onStart: async () => {} }));
        const css = ['tokens.css', 'styles.css', 'paper-to-slides.css'].map(file => read(`src/${file}`)).join('\n');
        for (const theme of ['paper', 'charcoal']) fs.writeFileSync(path.join(temporary, `${theme}-${version}.html`), `<!doctype html><html data-theme="${theme}"><meta charset="utf-8"><style>${css}\nhtml,body{margin:0;height:100%;background:var(--surface-ground)}</style>${markup}</html>`);
      }
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      execFileSync(require('electron'), [__filename, `--input=${temporary}`], { cwd: root, env, timeout: 30000, stdio: 'inherit' });
    } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
