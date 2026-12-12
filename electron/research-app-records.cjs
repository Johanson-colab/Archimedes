const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { readApp } = require('./research-app-runtime.cjs');
const MAX_FILE = 2 * 1024 * 1024;
const MAX_RECORDS = 100;

function location(workspace, appId, scope, create = false) {
  const app = readApp(workspace, appId);
  if (!scope?.projectId || !scope?.userId) throw new Error('App content needs a project and user scope.');
  let directory = app.directory;
  for (const name of ['.data', 'archimedes-context']) {
    directory = path.join(directory, name);
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('App context storage must use real directories.');
    if (!stat) { if (!create) return null; fs.mkdirSync(directory); }
  }
  const key = createHash('sha256').update(JSON.stringify([scope.projectId, scope.userId])).digest('hex');
  return path.join(directory, key + '.json');
}
function list(workspace, appId, scope) {
  const file = location(workspace, appId, scope);
  if (!file) return [];
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE) throw new Error('Invalid App context storage.');
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(result) || result.length > MAX_RECORDS) throw new Error('Invalid App context records.');
  for (const record of result) check(record);
  return result;
}
function check(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['id', 'title', 'kind', 'text', 'updated_at'].includes(key))) throw new Error('Invalid App content.');
  if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(input.id)) throw new Error('Use a stable App content ID.');
  if (!['resource', 'conversation'].includes(input.kind) || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 || typeof input.text !== 'string' || input.text.length > 100000) throw new Error('App content needs a kind, title and text of at most 100,000 characters.');
}
function publish(workspace, appId, scope, input) {
  check(input);
  const record = { id: input.id, title: input.title, kind: input.kind, text: input.text, updated_at: new Date().toISOString() };
  const records = [record, ...list(workspace, appId, scope).filter(item => item.id !== record.id)].slice(0, MAX_RECORDS);
  let serialized = JSON.stringify(records);
  // Keep recent snapshots; one record is bounded well below the file budget.
  while (Buffer.byteLength(serialized) > MAX_FILE) { records.pop(); serialized = JSON.stringify(records); }
  const file = location(workspace, appId, scope, true);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('Linked App context storage is not supported.');
  const temporary = file + '.' + randomUUID();
  try { fs.writeFileSync(temporary, serialized, { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
  return { saved: true, id: record.id };
}
function recordConversation(workspace, appId, scope, { backend, prompt, response }) {
  const text = `Backend: ${backend}\nUser:\n${prompt}\n\nAssistant (reported response):\n${response}`;
  return publish(workspace, appId, scope, {
    id: `agent-${randomUUID()}`, kind: 'conversation', title: prompt.slice(0, 180),
    text: text.length > 100000 ? text.slice(0, 99950) + '\n[Conversation snapshot truncated.]' : text,
  });
}
module.exports = { list, publish, recordConversation, MAX_FILE, MAX_RECORDS };
