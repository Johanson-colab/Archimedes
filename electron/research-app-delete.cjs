const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readApp } = require('./research-app-runtime.cjs');

function location(workspace, id) {
  if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 80) throw new Error('Invalid Research App ID.');
  const root = fs.realpathSync(workspace);
  return { root, id, key: `${root}\0${id}`, directory: path.join(root, 'research-apps', id) };
}
function directory(parent, name, create = false) {
  const target = path.join(parent, name);
  let stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat && create) { fs.mkdirSync(target); stat = fs.lstatSync(target); }
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('Linked App or storage directories cannot be deleted.');
  return stat ? target : null;
}
function installation(root) {
  if (!directory(root, '.archimedes')) return { version: 1, apps: {} };
  const file = path.join(root, '.archimedes', 'research-apps.json'), stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { version: 1, apps: {} };
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128000) throw new Error('Invalid App installation record.');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (state.version !== 1 || !state.apps || typeof state.apps !== 'object' || Array.isArray(state.apps)) throw new Error('Invalid App installation record.');
  return state;
}
function saveInstallation(root, state) {
  const parent = directory(root, '.archimedes', true), temp = path.join(parent, `.delete-state-${randomUUID()}`);
  try {
    fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, path.join(parent, 'research-apps.json'));
  } finally { fs.rmSync(temp, { force: true }); }
}

function createAppDeletion({ runtime, approve, trash, changed = () => {} }) {
  const deleting = new Set(), active = new Map();
  // All desktop mutations share this gate, including approval waits and repairs.
  async function run(workspace, id, task) {
    const { key } = location(workspace, id);
    if (deleting.has(key)) throw new Error('This App is being deleted.');
    active.set(key, (active.get(key) || 0) + 1);
    try { return await task(); }
    finally { const remaining = active.get(key) - 1; if (remaining) active.set(key, remaining); else active.delete(key); }
  }
  async function deleteApp(workspace, id, { language = 'en' } = {}) {
    const app = location(workspace, id);
    if (deleting.has(app.key)) throw new Error('This App is being deleted.');
    if (active.has(app.key)) throw new Error('Finish the current App operation or cancel validation before deleting this App.');
    deleting.add(app.key);
    try {
      if (!directory(app.root, 'research-apps') || !directory(path.dirname(app.directory), id)) throw new Error('Research App directory was not found.');
      const original = fs.lstatSync(app.directory);
      let name = id;
      try { name = readApp(app.root, id).name; } catch { /* broken drafts can also be deleted */ }
      installation(app.root); // Do not overwrite malformed or linked installation state.
      if (!await approve({ ...app, name, language })) return { deleted: false };
      await runtime.stop(app.root, id);
      directory(app.root, 'research-apps'); directory(path.dirname(app.directory), id);
      const current = fs.lstatSync(app.directory);
      if (current.dev !== original.dev || current.ino !== original.ino) throw new Error('App directory changed during deletion approval. Try again.');
      const metadata = directory(app.root, '.archimedes', true);
      const deliveryRoot = directory(metadata, 'app-delivery');
      const delivery = deliveryRoot && directory(deliveryRoot, id);
      const staging = directory(metadata, 'app-deletions', true);
      const bundle = fs.mkdtempSync(path.join(staging, `${id}-`));
      const moved = [];
      const installed = installation(app.root).apps;
      const saved = Object.hasOwn(installed, id) ? installed[id] : undefined;
      let stateChanged = false;
      try {
        // One recyclable bundle preserves code, .data, environments and verified history.
        fs.writeFileSync(path.join(bundle, 'restore.json'), JSON.stringify({ schemaVersion: 1, workspace: app.root, id, installation: saved || null, instructions: 'Restore app/ to research-apps/' + id + ' and, if present, delivery/ to .archimedes/app-delivery/' + id + '. Refresh Created Research Apps and validate/install again.' }, null, 2), { flag: 'wx', mode: 0o600 });
        for (const [source, target] of [[app.directory, path.join(bundle, 'app')], ...(delivery ? [[delivery, path.join(bundle, 'delivery')]] : [])]) {
          fs.renameSync(source, target); moved.push({ source, target });
        }
        const state = installation(app.root); delete state.apps[id]; saveInstallation(app.root, state); stateChanged = true;
        await trash(bundle); // No permanent-delete fallback if the OS trash is unavailable.
      } catch (error) {
        let rollbackError;
        for (const { source, target } of moved.reverse()) {
          try { if (fs.existsSync(source)) throw new Error('Original path is occupied.'); fs.renameSync(target, source); }
          catch (reason) { rollbackError = reason; }
        }
        if (stateChanged) {
          try { const state = installation(app.root); if (saved) state.apps[id] = saved; saveInstallation(app.root, state); }
          catch (reason) { rollbackError = reason; }
        }
        if (rollbackError) throw new Error(`Deletion failed; recovery files are preserved at ${bundle}. ${error.message}`);
        fs.rmSync(path.join(bundle, 'restore.json'), { force: true }); fs.rmdirSync(bundle);
        throw new Error(`Could not move App to Trash. Its files and installation were restored. ${error.message}`);
      }
      try { changed(app.root); } catch { /* a closed renderer cannot undo a completed trash operation */ }
      return { deleted: true };
    } finally { deleting.delete(app.key); }
  }
  return { run, deleteApp };
}
module.exports = { createAppDeletion };
