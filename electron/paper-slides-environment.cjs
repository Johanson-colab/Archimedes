const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const manifest = require('../shared/paper-slides-runtime.json');
const assets = path.join(__dirname, 'assets/paper-slides-runtime');
const sha = value => createHash('sha256').update(value).digest('hex');
async function fileDigest(file) { const digest = createHash('sha256'); for await (const chunk of fs.createReadStream(file)) digest.update(chunk); return digest.digest('hex'); }
let manager;
function initialize(options) { manager = createEnvironment(options); return manager; }
function current() { return manager; }
function baseEnvironment(source = process.env) {
  const env = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'WINDIR', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy']) if (source[key]) env[key] = source[key];
  env.PATH = String(env.PATH || '').split(path.delimiter).filter(p => p && !p.includes('codex-runtimes')).join(path.delimiter);
  return env;
}
function execute(command, args, { env, cwd, signal, timeout = 180000 } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', ended = false;
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-64000); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-8000); });
    const kill = () => { try { if (process.platform === 'win32') { const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); killer.on('error', () => child.kill()); } else process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(kill, timeout);
    signal?.addEventListener('abort', kill, { once: true });
    const finish = (error, value) => { if (ended) return; ended = true; clearTimeout(timer); signal?.removeEventListener('abort', kill); error ? reject(error) : resolve(value); };
    child.on('error', error => finish(new Error(`Could not run ${path.basename(command)}: ${error.code || 'startup error'}.`)));
    child.on('close', code => finish(signal?.aborted ? new Error('Environment setup cancelled.') : code !== 0 ? new Error(`${path.basename(command)} failed (${code}). ${stderr.replace(/https?:\/\/[^\s]*@/g, '[redacted proxy] ').slice(-2000)}`) : null, stdout));
  });
}
function realDirectory(parent, name) {
  const target = path.join(parent, name), stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('Runtime storage must use real directories.');
  if (!stat) fs.mkdirSync(target);
  return target;
}
async function download(asset, destination, { fetchImpl, signal, progress }) {
  if (!/^https:\/\//.test(asset.url) || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Invalid runtime download manifest.');
  if (fs.existsSync(destination) && await fileDigest(destination) === asset.sha256) return destination;
  const response = await fetchImpl(asset.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)].filter(Boolean)) });
  if (!response.ok) throw new Error(`Runtime download failed (HTTP ${response.status}).`);
  const temporary = destination + '.' + randomUUID() + '.part', hash = createHash('sha256');
  const file = fs.openSync(temporary, 'wx', 0o600); let size = 0, last = 0;
  try {
    for await (const data of response.body) {
      signal?.throwIfAborted(); size += data.length;
      if (size > 1200 * 1024 * 1024) throw new Error('Runtime download exceeds its size limit.');
      fs.writeSync(file, Buffer.from(data)); hash.update(data);
      if (Date.now() - last > 500) { progress(size); last = Date.now(); }
    }
    if (hash.digest('hex') !== asset.sha256) throw new Error('Runtime download checksum verification failed.');
    fs.closeSync(file); fs.rmSync(destination, { force: true }); fs.renameSync(temporary, destination); return destination;
  } catch (error) { try { fs.closeSync(file); } catch {} throw error; }
  finally { fs.rmSync(temporary, { force: true }); }
}

function createEnvironment({ root, platform = process.platform, arch = process.arch, fetchImpl = fetch, run = execute, environment = process.env, forceManaged = false, changed = () => {}, runtimeManifest = manifest, assetRoot = assets } = {}) {
  const manifest = runtimeManifest, assets = assetRoot;
  fs.mkdirSync(root, { recursive: true }); root = fs.realpathSync(root);
  const home = realDirectory(root, manifest.version), bin = realDirectory(home, 'tools');
  const scripts = realDirectory(home, 'scripts'), cache = realDirectory(root, 'downloads');
  const target = manifest.platforms[`${platform}-${arch}`];
  const clean = baseEnvironment(environment), record = path.join(home, 'ready.json');
  let active, controller, state = { status: 'unchecked', stage: '', error: '', components: [] };
  const emit = update => { state = { ...state, ...update }; try { changed(state); } catch { /* a closed window must not corrupt setup */ } return state; };
  function signature(paths) {
    return JSON.stringify([sha(JSON.stringify(manifest)), ...['preview.py', 'probe.py', 'requirements.txt', 'package-lock.json'].map(file => sha(fs.readFileSync(path.join(assets, file)))), ...[paths.python, paths.node, paths.soffice, path.join(paths.modules, 'pptxgenjs/package.json'), path.join(home, 'fonts/NotoSansSC[wght].ttf')].map(file => { const s = fs.statSync(file); return [file, s.size, s.mtimeMs]; })]);
  }
  function readyRecord() {
    try { const saved = JSON.parse(fs.readFileSync(record)); return saved.platform === `${platform}-${arch}` && saved.identity === signature(saved.paths) ? saved : null; } catch { return null; }
  }
  function environmentFor(paths) {
    const env = { ...clean, NODE_PATH: paths.modules, ARCHIMEDES_SLIDES_PYTHON: paths.python, ARCHIMEDES_SLIDES_NODE: paths.node, ARCHIMEDES_SLIDES_SOFFICE: paths.soffice, ARCHIMEDES_SLIDES_PREVIEW: path.join(scripts, 'preview.py'), PYTHONNOUSERSITE: '1', PYTHONUTF8: '1' };
    env.PATH = [...new Set([path.dirname(paths.python), path.dirname(paths.node), path.dirname(paths.soffice), ...String(clean.PATH || '').split(path.delimiter)])].join(path.delimiter);
    if (platform !== 'win32') { env.FONTCONFIG_FILE = path.join(home, 'fonts/fonts.conf'); env.FONTCONFIG_PATH = path.join(home, 'fonts'); }
    return env;
  }
  async function probePython(file, signal) {
    try { const report = JSON.parse(await run(file, [path.join(scripts, 'probe.py')], { env: { ...clean, PYTHONNOUSERSITE: '1', PYTHONUTF8: '1' }, signal, timeout: 15000 })); return report.version[0] === 3 && report.version[1] >= 10 && ['requests', 'dotenv', 'PIL', 'markitdown', 'pypdfium2'].every(name => report.packages[name] === true); } catch { return false; }
  }
  function candidates(name, extras = []) {
    return [...new Set([...extras, ...String(clean.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, name + (platform === 'win32' ? '.exe' : '')))])].filter(file => !file.includes('codex-runtimes') && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  }
  function copyScripts() {
    for (const file of ['probe.py', 'preview.py', 'requirements.txt']) {
      const content = fs.readFileSync(path.join(assets, file)), destination = path.join(scripts, file);
      if (fs.existsSync(destination) && sha(fs.readFileSync(destination)) === sha(content)) continue;
      const temporary = destination + '.' + randomUUID(); fs.writeFileSync(temporary, content); fs.renameSync(temporary, destination);
    }
  }
  async function detect(signal) {
    copyScripts();
    let python, node, modules, soffice;
    const managedPython = path.join(home, 'python', platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    for (const file of candidates('python3', [managedPython, ...(forceManaged ? [] : [path.join(os.homedir(), 'miniconda3/envs/paper2anything/bin/python'), '/opt/anaconda3/envs/paper2anything/bin/python'])])) {
      if (forceManaged && file !== managedPython) continue;
      if (await probePython(file, signal)) { python = file; break; }
    }
    const managedNode = path.join(bin, `node-v22.21.1-${platform === 'win32' ? 'win' : platform}-${arch}`, platform === 'win32' ? 'node.exe' : 'bin/node');
    for (const file of candidates('node', [managedNode])) {
      if (forceManaged && file !== managedNode) continue;
      try {
        const ver = JSON.parse(await run(file, ['-p', 'JSON.stringify({major:Number(process.versions.node.split(".")[0])})'], { env: clean, signal, timeout: 10000 }));
        if (ver.major < 20) continue;
        const locations = [path.join(home, 'node-packages/node_modules'), ...String(environment.NODE_PATH || '').split(path.delimiter).filter(p => !p.includes('codex-runtimes'))];
        if (!forceManaged) locations.push(path.resolve(path.dirname(file), '../lib/node_modules'));
        for (const location of locations) {
          try { await run(file, ['-e', 'for (const p of ["pptxgenjs","react","react-dom/server","react-icons/fa","sharp"]) require(p);'], { env: { ...clean, NODE_PATH: location }, signal, timeout: 15000 }); node = file; modules = location; break; } catch {}
        }
        if (node) break;
      } catch {}
    }
    const managedSoffice = platform === 'darwin' ? path.join(bin, 'LibreOffice.app/Contents/MacOS/soffice') : path.join(bin, 'libreoffice/program/soffice.exe');
    const local = platform === 'darwin' ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice', path.join(os.homedir(), 'Applications/LibreOffice.app/Contents/MacOS/soffice')] : platform === 'win32' ? [path.join(environment.ProgramFiles || 'C:\\Program Files', 'LibreOffice/program/soffice.exe')] : ['/usr/bin/libreoffice'];
    for (const file of candidates('soffice', [managedSoffice, ...(forceManaged ? [] : local)])) {
      if (forceManaged && file !== managedSoffice) continue;
      try { if (/LibreOffice/.test(await run(file, ['--version'], { env: clean, signal, timeout: 15000 }))) { soffice = file; break; } } catch {}
    }
    return { python, node, modules, soffice };
  }
  function components(paths) { return [['Python libraries', paths.python], ['Node.js and slide renderer', paths.node], ['LibreOffice converter', paths.soffice]].map(([name, file]) => ({ name, ready: Boolean(file), source: file ? file.startsWith(home + path.sep) ? 'managed' : 'existing' : 'missing' })); }
  async function inspect() {
    if (active) return state;
    const saved = readyRecord();
    if (saved) {
      let imports = await probePython(saved.paths.python);
      if (imports) { try { await run(saved.paths.node, ['-e', 'for (const p of ["pptxgenjs","react","react-dom/server","react-icons/fa","sharp"]) require(p);'], { env: environmentFor(saved.paths), timeout: 15000 }); } catch { imports = false; } }
      if (active) return state;
      if (imports) return emit({ status: 'ready', stage: 'Environment ready', error: '', components: components(saved.paths), verifiedAt: saved.verifiedAt });
      fs.rmSync(record, { force: true });
    }
    const found = await detect();
    return emit({ status: 'needs-setup', stage: 'Prepare and verify the environment', error: '', components: components(found) });
  }
  async function acquire(asset, signal) {
    const file = path.join(cache, path.basename(new URL(asset.url).pathname));
    return download(asset, file, { fetchImpl, signal, progress: bytes => emit({ bytes }) });
  }
  async function unpack(archive, destination, signal) {
    if (archive.endsWith('.zip')) await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:ARCHIMEDES_RUNTIME_ARCHIVE -DestinationPath $env:ARCHIMEDES_RUNTIME_DESTINATION -Force'], { env: { ...clean, ARCHIMEDES_RUNTIME_ARCHIVE: archive, ARCHIMEDES_RUNTIME_DESTINATION: destination }, signal });
    else await run('/usr/bin/tar', ['-xzf', archive, '-C', destination], { env: clean, signal });
  }
  async function prepare() {
    if (active) return active;
    controller = new AbortController();
    const signal = controller.signal;
    active = (async () => {
      const lock = path.join(home, '.preparing'); let owned = false;
      try {
        if (!target) throw new Error(`Managed slide dependencies are not available for ${platform}-${arch}.`);
        try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); owned = true; }
        catch (error) { const pid = Number(fs.readFileSync(lock, 'utf8')); try { process.kill(pid, 0); } catch (reason) { if (reason.code === 'ESRCH') { fs.rmSync(lock); fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); owned = true; } } if (!owned) throw new Error('Another Archimedes process is preparing this environment.'); }
        fs.rmSync(record, { force: true });
        emit({ status: 'preparing', error: '', stage: 'Checking existing tools', bytes: 0 });
        const paths = await detect(signal);
        if (!paths.soffice && !target.libreoffice) throw new Error('Install LibreOffice for this platform, then check the environment again.');
        if (!paths.python) {
          emit({ stage: 'Preparing Python libraries', bytes: 0 });
          await unpack(await acquire(target.uv, signal), bin, signal);
          const uvName = path.basename(new URL(target.uv.url).pathname).replace(/\.tar\.gz$|\.zip$/g, '');
          const uv = platform === 'win32' ? path.join(bin, 'uv.exe') : path.join(bin, uvName, 'uv');
          const env = { ...clean, UV_CACHE_DIR: path.join(cache, 'uv'), UV_PYTHON_INSTALL_DIR: path.join(home, 'interpreters'), UV_PYTHON_DOWNLOADS: 'automatic', UV_NO_CONFIG: '1' };
          await run(uv, ['venv', '--python', manifest.python, '--managed-python', '--clear', path.join(home, 'python')], { env, signal, timeout: 600000 });
          paths.python = path.join(home, 'python', platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
          await run(uv, ['pip', 'install', '--python', paths.python, '--only-binary', ':all:', '--requirements', path.join(scripts, 'requirements.txt')], { env, signal, timeout: 600000 });
        }
        if (!paths.node) {
          emit({ stage: 'Preparing slide renderer', bytes: 0 });
          await unpack(await acquire(target.node, signal), bin, signal);
          const nodeRoot = path.join(bin, path.basename(new URL(target.node.url).pathname).replace(/\.tar\.gz$|\.zip$/g, ''));
          paths.node = path.join(nodeRoot, platform === 'win32' ? 'node.exe' : 'bin/node');
          const packages = realDirectory(home, 'node-packages');
          for (const file of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(packages, file), fs.readFileSync(path.join(assets, file)));
          const npm = path.join(nodeRoot, platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : 'lib/node_modules/npm/bin/npm-cli.js');
          const userConfig = path.join(packages, '.npm-user-empty'), globalConfig = path.join(packages, '.npm-global-empty');
          fs.writeFileSync(userConfig, ''); fs.writeFileSync(globalConfig, '');
          await run(paths.node, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', '--cache', path.join(cache, 'npm')], { cwd: packages, env: { ...clean, PATH: path.dirname(paths.node) + path.delimiter + clean.PATH, npm_config_userconfig: userConfig, npm_config_globalconfig: globalConfig }, signal, timeout: 600000 });
          paths.modules = path.join(packages, 'node_modules');
        }
        if (!paths.soffice) {
          emit({ stage: 'Preparing LibreOffice converter', bytes: 0 });
          if (!target.libreoffice) throw new Error('Install LibreOffice for this platform, then check the environment again.');
          const archive = await acquire(target.libreoffice, signal);
          if (platform === 'darwin') {
            const mount = fs.mkdtempSync(path.join(home, '.dmg-'));
            try {
              await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, archive], { env: clean, signal });
              await fs.promises.cp(path.join(mount, 'LibreOffice.app'), path.join(bin, 'LibreOffice.app'), { recursive: true, dereference: false });
            } finally { await run('/usr/bin/hdiutil', ['detach', mount], { env: clean }).catch(() => run('/usr/bin/hdiutil', ['detach', '-force', mount], { env: clean })); fs.rmdirSync(mount); }
            paths.soffice = path.join(bin, 'LibreOffice.app/Contents/MacOS/soffice');
          } else {
            const destination = realDirectory(bin, 'libreoffice');
            await run('msiexec.exe', ['/a', archive, '/qn', `TARGETDIR=${destination}`], { env: clean, signal, timeout: 600000 });
            paths.soffice = path.join(destination, 'program/soffice.exe');
          }
        }
        emit({ stage: 'Preparing fonts', bytes: 0 });
        const fonts = realDirectory(home, 'fonts');
        for (const font of manifest.fonts || []) {
          if (font.url) await download(font, path.join(fonts, font.file), { fetchImpl, signal, progress: bytes => emit({ bytes }) });
          else fs.writeFileSync(path.join(fonts, font.file), fs.readFileSync(path.join(assets, font.file)));
        }
        const escaped = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
        const dirs = [fonts, '/System/Library/Fonts', '/Library/Fonts', '/usr/share/fonts', path.join(os.homedir(), 'Library/Fonts')];
        fs.writeFileSync(path.join(fonts, 'fonts.conf'), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>${dirs.map(dir => `<dir>${escaped(dir)}</dir>`).join('')}<cachedir>${escaped(path.join(fonts, 'cache'))}</cachedir><alias><family>Segoe UI Variable Display</family><prefer><family>Noto Sans SC</family></prefer></alias><alias><family>Segoe UI Variable Text</family><prefer><family>Noto Sans SC</family></prefer></alias><alias><family>sans-serif</family><prefer><family>Noto Sans SC</family></prefer></alias></fontconfig>`);
        signal.throwIfAborted(); emit({ stage: 'Verifying PPTX → PDF → image', bytes: 0 });
        const env = environmentFor(paths), test = fs.mkdtempSync(path.join(home, '.smoke-'));
        try {
          const pptx = path.join(test, 'check.pptx');
          await run(paths.node, ['-e', 'const P=require("pptxgenjs");const p=new P();p.addSlide().addText("Archimedes 环境检查",{x:1,y:1,w:8,h:1,fontFace:"Noto Sans SC"});p.writeFile({fileName:process.argv[1]});', pptx], { env, signal });
          await run(paths.python, [path.join(scripts, 'preview.py'), pptx, test, '--dpi', '80'], { env, signal });
          if (!fs.statSync(path.join(test, 'check.pdf'))?.size || !fs.statSync(path.join(test, 'slide-001.png'))?.size) throw new Error('Slide conversion verification did not produce a preview.');
        } finally { fs.rmSync(test, { recursive: true, force: true }); }
        const saved = { paths, identity: signature(paths), platform: `${platform}-${arch}`, verifiedAt: new Date().toISOString() };
        fs.writeFileSync(record, JSON.stringify(saved, null, 2), { mode: 0o600 });
        return emit({ status: 'ready', stage: 'Environment ready', error: '', components: components(paths), verifiedAt: saved.verifiedAt });
      } catch (error) { emit({ status: signal.aborted ? 'needs-setup' : 'failed', error: signal.aborted ? 'Environment setup cancelled.' : error.message, stage: '', bytes: 0 }); throw error; }
      finally { if (owned) fs.rmSync(lock, { force: true }); }
    })();
    try { return await active; } finally { active = null; controller = null; }
  }
  function launchEnvironment() {
    const saved = readyRecord(); if (!saved) throw new Error('Prepare the Paper to Slides environment before generating a presentation.');
    return environmentFor(saved.paths);
  }
  return { inspect, prepare, launchEnvironment, cancel: () => { controller?.abort(); return { cancelled: Boolean(controller) }; }, status: () => state, recordPath: record };
}
module.exports = { initialize, current, createEnvironment, execute, baseEnvironment, download };
