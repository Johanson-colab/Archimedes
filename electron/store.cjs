const { createHash, randomUUID } = require("node:crypto");
const { findRepositoryUrl } = require("./paper-repository.cjs");
const { detectGitState, gitBranch, gitOutput, runGit } = require("./git-state.cjs");
const { inspectCodeState } = require("./research-graph/code-snapshot.cjs");
const { normalizeWorkspaceName, suggestWorkspaceName, suggestRandomWorkspaceName, workspaceNameAvailable } = require("./workspace-names.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { AsyncLocalStorage } = require("node:async_hooks");
const bibliographyRecords = require("./bibliography-records.cjs");
const librarySeeds = require("../shared/library-seeds.json");
const { presentStoredAssistantMessage } = require("./agent/model-response.cjs");
const { hasRole, isProjectRole, normalizeRole } = require("./collaboration/roles.cjs");
const { applyApprovedWrite } = require("./agent/workspace-tools.cjs");
const researchGraphConstants = require("./research-graph/constants.cjs");

const OUTPUT_LIMIT = 200_000;
const GIT_STATES = new Set(["none", "empty", "ready", "nested", "suspicious"]);
const WORKSPACE_KINDS = new Set(["shared", "worktree", "sandbox"]);
/** Sandboxes are an isolated copy; never copy caches, VCS data, or the app DB. */
const SANDBOX_SKIP = new Set([".git", ".archimedes", "node_modules", "dist", "build", ".next"]);
const recoveredDatabases = new Set();
const RECOVERED_TURN_NOTICE = "The app closed while this turn was running. You can continue in this chat. Check any partial changes before continuing.";
// SQL functions stay shared; each bound facade selects its own state. A run
// captures the facade/lease, so opening another window cannot redirect it.
const workspaceContext = new AsyncLocalStorage();
const workspaceStates = new Map();
let defaultState = { workspace: null, database: null, leases: 0, managed: false, closing: false };

function currentState() { return workspaceContext.getStore() || defaultState; }
function activeWorkspace() { return currentState().workspace; }

function closeState(state) {
  state.closing = true;
  if (state.leases) return;
  state.database?.close();
  state.database = null;
  if (workspaceStates.get(state.workspace) === state) workspaceStates.delete(state.workspace);
}

function currentStore() {
  const state = currentState();
  if (state.facade) return state.facade;
  const facade = {};
  for (const [name, method] of Object.entries(module.exports)) {
    if (typeof method === "function") facade[name] = (...args) => workspaceContext.run(state, () => method(...args));
  }
  facade.run = (callback) => workspaceContext.run(state, callback);
  facade.close = () => closeState(state);
  Object.defineProperty(facade, "workspace", { get: () => state.workspace });
  state.facade = facade;
  return facade;
}

function captureStore() {
  const state = currentState();
  const store = currentStore();
  state.leases += 1;
  let released = false;
  return { store, release() {
    if (released) return;
    released = true;
    state.leases -= 1;
    if (state.closing) closeState(state);
  } };
}

function sameDatabaseFile(file, other) {
  return file?.dev === other.dev && file.ino === other.ino;
}

function createWorkspaceStore(workspace, { allowReplacement = true } = {}) {
  const root = normalizeWorkspacePath(workspace);
  if (!root) throw new Error("A data workspace is required.");
  let state = workspaceStates.get(root);
  if (state?.database) {
    const file = fs.statSync(state.databaseFile.path, { bigint: true, throwIfNoEntry: false });
    if (!sameDatabaseFile(file, state.databaseFile)) {
      if (!allowReplacement) throw new Error("The workspace database was replaced. Reopen the folder to load the new data.");
      if (state.leases) throw new Error("The workspace database was replaced while work was still running. Reopen the folder after that work finishes.");
      closeState(state);
      state = null;
    }
  }
  if (!state) state = { workspace: root, database: null, leases: 0, managed: true, closing: false };
  state.managed = true;
  return workspaceContext.run(state, () => {
    if (!state.database) openWorkspace(root);
    state.closing = false;
    return currentStore();
  });
}

function closeAllWorkspaces() {
  for (const state of workspaceStates.values()) closeState(state);
}

function runtimeThreadId(threadId, workspace = activeWorkspace()) {
  return JSON.stringify([workspace || "", threadId]);
}
let localIdentity = {
  userId: "local-user",
  displayName: "Local user",
  deviceId: "local-device",
  deviceName: "This device",
};

function timestamp() {
  return new Date().toISOString();
}

function recordAuditEvent(db, { projectId = null, action, targetType, targetId, metadata = {}, actorType = "user" }) {
  try {
    db.prepare(`
      INSERT INTO audit_events (id, project_id, actor_id, actor_type, action, target_type, target_id, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), projectId, localIdentity.userId, actorType, action, targetType, targetId, JSON.stringify(metadata), timestamp());
  } catch {
    // Audit should not block the user's action if a legacy database is read-only.
  }
}

function assertCommentResource(projectId, resourceType, resourceId) {
  const db = requireDatabase();
  if (!projectId || !canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  if (!["thread", "paper", "review", "artifact"].includes(resourceType)) throw new Error("Unknown comment resource.");
  if (resourceType === "thread") {
    const thread = db.prepare("SELECT id, project_id, owner_id, visibility FROM research_threads WHERE id = ?").get(resourceId);
    if (!thread) throw new Error("Research thread not found.");
    if (thread.project_id !== projectId) throw new Error("This thread belongs to a different project.");
    if (thread.visibility === "private" && thread.owner_id !== localIdentity.userId) throw new Error("This research thread is a private draft.");
  }
  if (resourceType === "paper" && !db.prepare("SELECT 1 FROM papers WHERE id = ?").get(resourceId)) throw new Error("Paper not found.");
}

function listComments({ projectId, resourceType, resourceId, includeResolved = true } = {}) {
  const db = requireDatabase();
  assertCommentResource(projectId, resourceType, resourceId);
  return db.prepare(`
    SELECT comments.*, COALESCE(users.display_name, comments.author_id) AS author_name
    FROM comments
    LEFT JOIN users ON users.id = comments.author_id
    WHERE comments.project_id = ? AND comments.resource_type = ? AND comments.resource_id = ?
      AND (? = 1 OR comments.resolved_at IS NULL)
    ORDER BY comments.created_at ASC
  `).all(projectId, resourceType, resourceId, includeResolved ? 1 : 0).map((comment) => ({ ...comment, anchor: JSON.parse(comment.anchor_json || "{}") }));
}

function createComment({ projectId, resourceType, resourceId, body, parentId = null, anchor = {} } = {}) {
  const db = requireDatabase();
  assertCommentResource(projectId, resourceType, resourceId);
  if (!canAccessProject(projectId, "commenter")) throw new Error("You do not have permission to comment in this project.");
  const text = String(body || "").trim();
  if (!text || text.length > 10_000) throw new Error("Comments must be between 1 and 10000 characters.");
  if (parentId) {
    const parent = db.prepare("SELECT id FROM comments WHERE id = ? AND project_id = ? AND resource_type = ? AND resource_id = ?").get(parentId, projectId, resourceType, resourceId);
    if (!parent) throw new Error("The parent comment was not found.");
  }
  const now = timestamp();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO comments (id, project_id, resource_type, resource_id, parent_id, anchor_json, body, author_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, projectId, resourceType, resourceId, parentId, JSON.stringify(anchor && typeof anchor === "object" ? anchor : {}), text, localIdentity.userId, now, now);
  recordAuditEvent(db, { projectId, action: "comment.created", targetType: resourceType, targetId: resourceId, metadata: { commentId: id, parentId } });
  return listComments({ projectId, resourceType, resourceId }).find((comment) => comment.id === id) || null;
}

function setCommentResolved(id, resolved = true) {
  const db = requireDatabase();
  const comment = db.prepare("SELECT * FROM comments WHERE id = ?").get(id);
  if (!comment) throw new Error("Comment not found.");
  if (!canAccessProject(comment.project_id, "commenter")) throw new Error("You do not have access to this comment.");
  if (comment.author_id !== localIdentity.userId && !canAccessProject(comment.project_id, "editor")) throw new Error("Only the author or an editor can resolve this comment.");
  const now = timestamp();
  db.prepare("UPDATE comments SET resolved_at = ?, updated_at = ? WHERE id = ?").run(resolved ? now : null, now, id);
  recordAuditEvent(db, { projectId: comment.project_id, action: resolved ? "comment.resolved" : "comment.reopened", targetType: comment.resource_type, targetId: comment.resource_id, metadata: { commentId: id } });
  return listComments({ projectId: comment.project_id, resourceType: comment.resource_type, resourceId: comment.resource_id }).find((item) => item.id === id) || null;
}

function deleteComment(id) {
  const db = requireDatabase();
  const comment = db.prepare("SELECT * FROM comments WHERE id = ?").get(id);
  if (!comment) return { deleted: false };
  if (comment.author_id !== localIdentity.userId && !canAccessProject(comment.project_id, "admin")) throw new Error("Only the author or an admin can delete this comment.");
  const result = db.prepare("DELETE FROM comments WHERE id = ?").run(id);
  recordAuditEvent(db, { projectId: comment.project_id, action: "comment.deleted", targetType: comment.resource_type, targetId: comment.resource_id, metadata: { commentId: id } });
  return { deleted: result.changes > 0 };
}

function listAuditEvents({ projectId = null, limit = 100 } = {}) {
  const db = requireDatabase();
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
  return db.prepare(`
    SELECT * FROM audit_events
    WHERE (? IS NULL OR project_id = ?)
    ORDER BY created_at DESC LIMIT ?
  `).all(projectId, projectId, safeLimit).map((event) => ({ ...event, metadata: JSON.parse(event.metadata_json || "{}") }));
}

function schema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS workspace_meta (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS task_runs (
      id TEXT PRIMARY KEY NOT NULL,
      prompt TEXT NOT NULL,
      response TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY NOT NULL,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      avatar_color TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_projects (
      id TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      workspace_path TEXT,
      environment_id TEXT,
      git_state TEXT NOT NULL DEFAULT 'none',
      git_branch TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS project_environments (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'local',
      provider TEXT NOT NULL DEFAULT 'local',
      binding_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS project_workspaces (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'shared',
      name TEXT NOT NULL DEFAULT '',
      root TEXT NOT NULL,
      base_ref TEXT,
      last_session_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS project_members (
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      invited_by TEXT,
      PRIMARY KEY (project_id, user_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_threads (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT REFERENCES research_projects(id) ON DELETE SET NULL,
      owner_id TEXT,
      visibility TEXT NOT NULL DEFAULT 'project',
      title TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      context_summary TEXT NOT NULL DEFAULT '',
      workspace_path TEXT,
      workspace_id TEXT,
      parent_id TEXT,
      fork_id TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TEXT,
      unread_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      parent_id TEXT,
      anchor_json TEXT NOT NULL DEFAULT '{}',
      body TEXT NOT NULL,
      author_id TEXT NOT NULL,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      actor_id TEXT NOT NULL,
      actor_type TEXT NOT NULL DEFAULT 'user',
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS thread_snapshots (
      id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      sequence INTEGER NOT NULL DEFAULT 0,
      manifest_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_turns (
      id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      task_id TEXT UNIQUE REFERENCES task_runs(id) ON DELETE SET NULL,
      mode TEXT NOT NULL,
      user_message TEXT NOT NULL,
      assistant_message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_turn_attachments (
      turn_id TEXT NOT NULL REFERENCES research_turns(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      metadata_json TEXT NOT NULL,
      image_data TEXT,
      PRIMARY KEY (turn_id, position)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_events (
      id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      turn_id TEXT NOT NULL REFERENCES research_turns(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(turn_id, sequence)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS command_runs (
      id TEXT PRIMARY KEY NOT NULL,
      command TEXT NOT NULL,
      cwd TEXT NOT NULL,
      status TEXT NOT NULL,
      output TEXT NOT NULL DEFAULT '',
      exit_code INTEGER,
      created_at TEXT NOT NULL,
      completed_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS agent_actions (
      id TEXT PRIMARY KEY NOT NULL,
      task_id TEXT NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS libraries (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#3973c8',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS papers (
      id TEXT PRIMARY KEY NOT NULL,
      canonical_key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      authors_json TEXT NOT NULL DEFAULT '[]',
      year INTEGER,
      venue TEXT NOT NULL DEFAULT '',
      abstract TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      pdf_url TEXT NOT NULL DEFAULT '',
      doi TEXT NOT NULL DEFAULT '',
      arxiv_id TEXT NOT NULL DEFAULT '',
      s2_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      citation_count INTEGER NOT NULL DEFAULT 0,
      github_url TEXT NOT NULL DEFAULT '',
      github_stars INTEGER NOT NULL DEFAULT 0,
      reading_status TEXT NOT NULL DEFAULT 'unread',
      starred INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS library_papers (
      library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      added_at TEXT NOT NULL,
      PRIMARY KEY (library_id, paper_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_bibliography (
      paper_id TEXT PRIMARY KEY NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      citekey TEXT NOT NULL DEFAULT '',
      entry_type TEXT NOT NULL DEFAULT 'article',
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_reader_assets (
      paper_id TEXT PRIMARY KEY NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      source_url TEXT NOT NULL DEFAULT '',
      relative_path TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ready',
      error TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0,
      truncated INTEGER NOT NULL DEFAULT 0,
      warning TEXT NOT NULL DEFAULT '',
      indexed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_reader_pages (
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL,
      text TEXT NOT NULL,
      PRIMARY KEY (paper_id, page_number)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_highlights (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      author_id TEXT,
      visibility TEXT NOT NULL DEFAULT 'project',
      page_number INTEGER NOT NULL,
      quote TEXT NOT NULL,
      start_offset INTEGER,
      end_offset INTEGER,
      note TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'green',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_chat_threads (
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, paper_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_reviews (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'private',
      review_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, paper_id, owner_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_presentations (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'private',
      presentation_json TEXT NOT NULL,
      source_review_updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, paper_id, owner_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS paper_user_state (
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      reading_status TEXT NOT NULL DEFAULT 'unread',
      starred INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (paper_id, user_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS reproductions (
      id TEXT PRIMARY KEY NOT NULL,
      paper_id TEXT REFERENCES papers(id) ON DELETE SET NULL,
      repo_url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      source_json TEXT NOT NULL,
      contract_json TEXT,
      budget_json TEXT NOT NULL,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS reproduction_runs (
      id TEXT PRIMARY KEY NOT NULL,
      reproduction_id TEXT NOT NULL REFERENCES reproductions(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      backend TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      steps_json TEXT NOT NULL DEFAULT '[]',
      log TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      finished_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS reproduction_attempts (
      id TEXT PRIMARY KEY NOT NULL,
      reproduction_id TEXT NOT NULL REFERENCES reproductions(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES reproduction_runs(id) ON DELETE CASCADE,
      attempt_no INTEGER NOT NULL,
      step_id TEXT NOT NULL,
      class TEXT NOT NULL,
      confidence TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '',
      cause TEXT NOT NULL DEFAULT '',
      fix_json TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS daily_feed_cache (
      cache_key TEXT PRIMARY KEY NOT NULL,
      response_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_artifacts (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      turn_id TEXT,
      path TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      storage TEXT NOT NULL DEFAULT 'local',
      sha256 TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      modified_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'agent',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0,
      UNIQUE (thread_id, path)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_nodes (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES research_threads(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      current_revision_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      archived_by TEXT,
      archive_reason TEXT NOT NULL DEFAULT '',
      CHECK (kind IN ('question', 'idea', 'experiment', 'result', 'writing')),
      CHECK (status IN ('draft', 'active', 'retracted'))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_node_revisions (
      id TEXT PRIMARY KEY NOT NULL,
      node_id TEXT NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      parent_revision_id TEXT REFERENCES research_node_revisions(id) ON DELETE SET NULL,
      content_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      source_turn_id TEXT REFERENCES research_turns(id) ON DELETE SET NULL,
      source_event_id TEXT REFERENCES research_events(id) ON DELETE SET NULL,
      git_commit TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS research_edges (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES research_threads(id) ON DELETE SET NULL,
      from_node TEXT NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      from_revision TEXT NOT NULL REFERENCES research_node_revisions(id) ON DELETE CASCADE,
      to_node TEXT NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      to_revision TEXT NOT NULL REFERENCES research_node_revisions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      CHECK (kind IN (
        'generates', 'tests', 'produces', 'supports', 'contradicts',
        'inconclusive', 'informs', 'decides', 'refines', 'merges',
        'extends', 'replicates', 'cites'
      ))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS experiment_runs (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      backend TEXT NOT NULL DEFAULT 'local',
      command TEXT NOT NULL,
      cwd TEXT NOT NULL,
      commit_sha TEXT,
      log_path TEXT NOT NULL DEFAULT '',
      pid INTEGER,
      exit_code INTEGER,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      error TEXT NOT NULL DEFAULT '',
      started_at TEXT,
      ended_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (status IN ('starting', 'running', 'succeeded', 'failed', 'cancelled'))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS experiment_evidence (
      id TEXT PRIMARY KEY NOT NULL,
      run_id TEXT NOT NULL REFERENCES experiment_runs(id) ON DELETE CASCADE,
      turn_id TEXT,
      metrics_json TEXT NOT NULL,
      artifacts_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_experiment_evidence_run ON experiment_evidence(run_id, created_at);

    CREATE TABLE IF NOT EXISTS experiment_activities (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      run_id TEXT REFERENCES experiment_runs(id) ON DELETE CASCADE,
      turn_id TEXT REFERENCES research_turns(id) ON DELETE SET NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_experiment_activities_thread ON experiment_activities(thread_id, created_at);

    CREATE TABLE IF NOT EXISTS experiment_workspaces (
      node_id TEXT PRIMARY KEY NOT NULL REFERENCES research_nodes(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES project_workspaces(id),
      base_commit TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;

    CREATE TRIGGER IF NOT EXISTS research_node_revisions_immutable
    BEFORE UPDATE OF content_json, content_hash, node_id, parent_revision_id
    ON research_node_revisions
    BEGIN
      SELECT RAISE(ABORT, 'research node revisions are immutable');
    END;

    CREATE INDEX IF NOT EXISTS idx_research_nodes_project ON research_nodes(project_id, archived_at, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_node_revisions_node ON research_node_revisions(node_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_edges_project ON research_edges(project_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_edges_from ON research_edges(from_node);
    CREATE INDEX IF NOT EXISTS idx_research_edges_to ON research_edges(to_node);
    CREATE INDEX IF NOT EXISTS idx_experiment_runs_node ON experiment_runs(node_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_experiment_runs_thread ON experiment_runs(thread_id, created_at ASC);

    CREATE INDEX IF NOT EXISTS idx_library_papers_library ON library_papers(library_id, added_at DESC);
    CREATE INDEX IF NOT EXISTS idx_papers_title ON papers(title);
    CREATE INDEX IF NOT EXISTS idx_paper_reader_pages_paper ON paper_reader_pages(paper_id, page_number);

    CREATE INDEX IF NOT EXISTS idx_paper_user_state_user ON paper_user_state(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_chat_threads_thread ON paper_chat_threads(thread_id);
    CREATE INDEX IF NOT EXISTS idx_paper_reviews_updated ON paper_reviews(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_presentations_updated ON paper_presentations(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reproductions_updated ON reproductions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reproduction_runs_reproduction ON reproduction_runs(reproduction_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reproduction_attempts_run ON reproduction_attempts(run_id, attempt_no);
    CREATE INDEX IF NOT EXISTS idx_research_threads_updated ON research_threads(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_turns_thread ON research_turns(thread_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_events_turn ON research_events(turn_id, sequence ASC);
    CREATE INDEX IF NOT EXISTS idx_research_artifacts_thread ON research_artifacts(thread_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_artifacts_unseen ON research_artifacts(thread_id, seen);
    CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id, project_id);
    CREATE INDEX IF NOT EXISTS idx_thread_snapshots_thread ON thread_snapshots(thread_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_events_project ON audit_events(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_resource ON comments(project_id, resource_type, resource_id, created_at ASC);
  `);

  ensureColumn(db, "research_threads", "project_id", "TEXT");
  ensureColumn(db, "research_threads", "owner_id", "TEXT");
  ensureColumn(db, "research_threads", "visibility", "TEXT NOT NULL DEFAULT 'project'");
  ensureColumn(db, "research_threads", "archived_at", "TEXT");
  ensureColumn(db, "research_threads", "context_summary_through_turn_id", "TEXT");
  // Paper chat runs in a research thread, but it is not a research session: it
  // belongs to a paper, not to the workspace sidebar. `kind` keeps the two
  // apart so a briefing that is still running never appears as a new chat.
  ensureColumn(db, "research_threads", "kind", "TEXT NOT NULL DEFAULT 'research'");
  ensureColumn(db, "research_threads", "harness", "TEXT");
  // Older conversations have no harness column. Recover native identity from
  // local bindings when available, otherwise historical turns used the API.
  const hasBindings = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'native_agent_bindings'").get();
  if (hasBindings) {
    const hasBackend = db.prepare("PRAGMA table_info(native_agent_bindings)").all().some((column) => column.name === "backend");
    const bindingBackend = hasBackend ? "COALESCE((SELECT backend FROM native_agent_bindings WHERE thread_id = research_threads.id), 'codex')" : "'codex'";
    db.exec(`UPDATE research_threads SET harness = ${bindingBackend} WHERE harness IS NULL AND id IN (SELECT thread_id FROM native_agent_bindings)`);
  }
  db.exec("UPDATE research_threads SET harness = 'api' WHERE harness IS NULL AND kind = 'research' AND EXISTS (SELECT 1 FROM research_turns WHERE thread_id = research_threads.id)");
  db.prepare("UPDATE research_threads SET kind = 'paper' WHERE kind = 'research' AND id IN (SELECT thread_id FROM paper_chat_threads)").run();
  db.prepare("UPDATE research_threads SET kind = 'paper' WHERE kind = 'research' AND title LIKE 'You are preparing a durable research reading guide%'").run();
  ensureColumn(db, "research_projects", "workspace_path", "TEXT");
  ensureColumn(db, "research_threads", "workspace_path", "TEXT");
  ensureColumn(db, "research_projects", "owner_id", "TEXT");
  ensureColumn(db, "research_projects", "cloud_project_id", "TEXT");
  ensureColumn(db, "research_projects", "environment_id", "TEXT");
  ensureColumn(db, "research_projects", "git_state", "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, "research_projects", "git_branch", "TEXT");
  // Sessions are conversations inside a workspace; the folder they snapshot
  // stays in workspace_path so older clients keep working.
  ensureColumn(db, "research_threads", "workspace_id", "TEXT");
  ensureColumn(db, "research_threads", "parent_id", "TEXT");
  ensureColumn(db, "research_threads", "fork_id", "TEXT");
  ensureColumn(db, "research_threads", "pinned", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "research_threads", "last_viewed_at", "TEXT");
  ensureColumn(db, "research_threads", "unread_count", "INTEGER NOT NULL DEFAULT 0");
  // Artifact metadata records where a produced file lives without moving it.
  ensureColumn(db, "research_artifacts", "project_id", "TEXT");
  ensureColumn(db, "research_artifacts", "storage", "TEXT NOT NULL DEFAULT 'local'");
  ensureColumn(db, "research_artifacts", "sha256", "TEXT NOT NULL DEFAULT ''");
  // Research graph links: a conversation and an artifact can be attached to a
  // node revision without changing the existing thread/artifact ownership.
  ensureColumn(db, "research_threads", "node_id", "TEXT");
  ensureColumn(db, "research_threads", "node_revision_id", "TEXT");
  ensureColumn(db, "research_artifacts", "node_id", "TEXT");
  ensureColumn(db, "research_artifacts", "revision_id", "TEXT");
  // Research graph nodes and edges are scoped to one conversation/session.
  ensureColumn(db, "research_nodes", "thread_id", "TEXT");
  ensureColumn(db, "research_edges", "thread_id", "TEXT");
  // A result records the completed run that produced its evidence.
  ensureColumn(db, "research_nodes", "source_run_id", "TEXT");
  ensureColumn(db, "experiment_runs", "pid", "INTEGER");
  ensureColumn(db, "experiment_runs", "provenance_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, "experiment_workspaces", "parent_run_id", "TEXT");
  ensureColumn(db, "project_workspaces", "name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "project_members", "source", "TEXT NOT NULL DEFAULT 'local'");
  ensureColumn(db, "libraries", "project_id", "TEXT");
  ensureColumn(db, "libraries", "cloud_library_id", "TEXT");
  ensureColumn(db, "papers", "cloud_paper_id", "TEXT");
  ensureColumn(db, "paper_highlights", "source", "TEXT NOT NULL DEFAULT 'local'");
  ensureColumn(db, "paper_highlights", "project_id", "TEXT");
  ensureColumn(db, "paper_highlights", "author_id", "TEXT");
  ensureColumn(db, "paper_highlights", "visibility", "TEXT NOT NULL DEFAULT 'project'");
  ensureColumn(db, "papers", "conference_json", "TEXT NOT NULL DEFAULT 'null'");
  ensureColumn(db, "papers", "github_url", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "papers", "github_stars", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_research_projects_updated ON research_projects(updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_research_projects_cloud ON research_projects(cloud_project_id) WHERE cloud_project_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_research_threads_project ON research_threads(project_id, archived_at, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_threads_workspace ON research_threads(workspace_id, archived_at, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_research_threads_node ON research_threads(node_id);
    CREATE INDEX IF NOT EXISTS idx_research_nodes_thread ON research_nodes(thread_id, archived_at, updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_research_nodes_source_run ON research_nodes(source_run_id) WHERE source_run_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_research_edges_thread ON research_edges(thread_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_artifacts_node ON research_artifacts(node_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_project_environments_project ON project_environments(project_id);
    CREATE INDEX IF NOT EXISTS idx_project_workspaces_project ON project_workspaces(project_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_artifacts_project ON research_artifacts(project_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_libraries_project ON libraries(project_id, updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_libraries_cloud ON libraries(cloud_library_id) WHERE cloud_library_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_cloud ON papers(cloud_paper_id) WHERE cloud_paper_id IS NOT NULL;
  `);
  ensureLocalUser(db);
  const projectId = ensureDefaultProject(db);
  ensureProjectOwnership(db);
  db.prepare("UPDATE research_threads SET project_id = ? WHERE project_id IS NULL").run(projectId);
  db.prepare("UPDATE research_threads SET owner_id = ? WHERE owner_id IS NULL").run(localIdentity.userId);
  db.prepare("UPDATE research_threads SET visibility = 'project' WHERE visibility IS NULL OR visibility NOT IN ('project', 'private')").run();
  db.prepare("UPDATE libraries SET project_id = ? WHERE project_id IS NULL").run(projectId);
  migrateProjectScopedPaperData(db, projectId);
  backfillResearchGraphThreads(db);
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function createPaperReviewsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_reviews (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'private',
      review_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, paper_id, owner_id)
    ) STRICT;
  `);
}

function createPaperPresentationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_presentations (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'private',
      presentation_json TEXT NOT NULL,
      source_review_updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, paper_id, owner_id)
    ) STRICT;
  `);
}

function createPaperChatThreadsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_chat_threads (
      project_id TEXT NOT NULL,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES research_threads(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, paper_id)
    ) STRICT;
  `);
}

function migrateProjectScopedPaperData(db, projectId) {
  const now = timestamp();
  const ownerId = localIdentity.userId;
  db.prepare("UPDATE paper_highlights SET project_id = ? WHERE project_id IS NULL").run(projectId);
  db.prepare("UPDATE paper_highlights SET author_id = ? WHERE author_id IS NULL").run(ownerId);
  db.prepare(`
    INSERT OR IGNORE INTO paper_user_state (paper_id, user_id, reading_status, starred, notes, tags_json, created_at, updated_at)
    SELECT id, ?, reading_status, starred, notes, tags_json, created_at, updated_at FROM papers
  `).run(ownerId);

  if (!tableColumns(db, "paper_reviews").includes("project_id")) {
    db.exec("ALTER TABLE paper_reviews RENAME TO paper_reviews_legacy");
    createPaperReviewsTable(db);
    const legacyReviews = db.prepare("SELECT * FROM paper_reviews_legacy").all();
    for (const row of legacyReviews) {
      const reviewJson = typeof row.review_json === "string"
        ? row.review_json
        : JSON.stringify({ specialists: JSON.parse(row.specialists_json || "[]"), supervisor: { reason: row.audit || "" }, summary: { response: row.summary || "" } });
      db.prepare(`INSERT INTO paper_reviews (id, project_id, paper_id, owner_id, visibility, review_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'private', ?, ?, ?)`)
        .run(randomUUID(), projectId, row.paper_id, ownerId, reviewJson, row.created_at || now, row.updated_at || now);
    }
    db.exec("DROP TABLE paper_reviews_legacy");
  }

  if (!tableColumns(db, "paper_presentations").includes("project_id")) {
    db.exec("ALTER TABLE paper_presentations RENAME TO paper_presentations_legacy");
    createPaperPresentationsTable(db);
    const legacyPresentations = db.prepare("SELECT * FROM paper_presentations_legacy").all();
    for (const row of legacyPresentations) {
      db.prepare(`INSERT INTO paper_presentations (id, project_id, paper_id, owner_id, visibility, presentation_json, source_review_updated_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'private', ?, ?, ?, ?)`)
        .run(randomUUID(), projectId, row.paper_id, ownerId, row.presentation_json, row.source_review_updated_at || "", row.created_at || now, row.updated_at || now);
    }
    db.exec("DROP TABLE paper_presentations_legacy");
  }

  if (!tableColumns(db, "paper_chat_threads").includes("project_id")) {
    db.exec("ALTER TABLE paper_chat_threads RENAME TO paper_chat_threads_legacy");
    createPaperChatThreadsTable(db);
    const legacyThreads = db.prepare("SELECT * FROM paper_chat_threads_legacy").all();
    for (const row of legacyThreads) {
      db.prepare(`INSERT INTO paper_chat_threads (project_id, paper_id, thread_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`)
        .run(projectId, row.paper_id, row.thread_id, row.created_at || now, row.updated_at || now);
    }
    db.exec("DROP TABLE paper_chat_threads_legacy");
  }
  db.prepare("UPDATE research_threads SET project_id = ? WHERE id IN (SELECT thread_id FROM paper_chat_threads WHERE project_id = ?)").run(projectId, projectId);

  db.exec(`
    DROP INDEX IF EXISTS idx_paper_highlights_paper;
    CREATE INDEX IF NOT EXISTS idx_paper_highlights_paper ON paper_highlights(project_id, paper_id, page_number, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_reviews_project ON paper_reviews(project_id, paper_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_presentations_project ON paper_presentations(project_id, paper_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_paper_chat_threads_thread ON paper_chat_threads(thread_id);
  `);
}

function ensureProjectLibraries(db) {
  const projects = db.prepare("SELECT id FROM research_projects").all();
  const now = timestamp();
  for (const project of projects) {
    const existing = db.prepare("SELECT id FROM libraries WHERE project_id = ? ORDER BY created_at ASC LIMIT 1").get(project.id);
    if (existing) continue;
    db.prepare(`
      INSERT INTO libraries (id, project_id, name, description, color, created_at, updated_at)
      VALUES (?, ?, 'Project library', 'Papers and sources for this project', '#3973c8', ?, ?)
    `).run(randomUUID(), project.id, now, now);
  }
}

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function ensureLocalUser(db) {
  const now = timestamp();
  db.prepare(`
    INSERT INTO users (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at
  `).run(localIdentity.userId, localIdentity.displayName, now, now);
}

function ensureProjectMember(db, projectId, userId, role, invitedBy = null) {
  if (!isProjectRole(role)) throw new Error("Unknown project role.");
  const now = timestamp();
  db.prepare(`
    INSERT INTO project_members (project_id, user_id, role, joined_at, invited_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role
  `).run(projectId, userId, role, now, invitedBy);
}

function ensureProjectOwnership(db) {
  const projects = db.prepare("SELECT id, owner_id FROM research_projects").all();
  for (const project of projects) {
    const ownerId = project.owner_id || localIdentity.userId;
    if (!project.owner_id) {
      db.prepare("UPDATE research_projects SET owner_id = ?, updated_at = ? WHERE id = ?").run(ownerId, timestamp(), project.id);
    }
    const member = db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(project.id, ownerId);
    if (!member) ensureProjectMember(db, project.id, ownerId, "owner");
  }
}

function setLocalIdentity(identity) {
  if (!identity || typeof identity.userId !== "string" || !identity.userId.trim()) return localIdentity;
  localIdentity = {
    userId: identity.userId.trim(),
    displayName: String(identity.displayName || "Local user").trim() || "Local user",
    deviceId: String(identity.deviceId || ""),
    deviceName: String(identity.deviceName || ""),
  };
  return localIdentity;
}

function updateProjectMemberRole(projectId, userId, role) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "admin")) throw new Error("You do not have permission to change project members.");
  if (!isProjectRole(role)) throw new Error("Unknown project role.");
  const current = db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId);
  if (!current) throw new Error("Project member not found.");
  if (current.role === "owner" || role === "owner") throw new Error("Project ownership cannot be changed here.");
  db.prepare("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?").run(role, projectId, userId);
  recordAuditEvent(db, { projectId, action: "project.member_role_changed", targetType: "user", targetId: userId, metadata: { from: current.role, to: role } });
  return listProjectMembers(projectId).find((member) => member.user_id === userId) || null;
}

function removeProjectMember(projectId, userId) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "admin")) throw new Error("You do not have permission to remove project members.");
  const current = db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId);
  if (!current) throw new Error("Project member not found.");
  if (current.role === "owner") throw new Error("The project owner cannot be removed.");
  const result = db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId);
  recordAuditEvent(db, { projectId, action: "project.member_removed", targetType: "user", targetId: userId });
  return { removed: result.changes > 0 };
}

function listProjectMembers(projectId) {
  const db = requireDatabase();
  return db.prepare(`
    SELECT project_members.project_id, project_members.user_id, project_members.role,
      project_members.joined_at, project_members.invited_by, project_members.source,
      COALESCE(users.display_name, project_members.user_id) AS display_name,
      COALESCE(users.email, '') AS email,
      COALESCE(users.avatar_color, '') AS avatar_color
    FROM project_members
    LEFT JOIN users ON users.id = project_members.user_id
    WHERE project_members.project_id = ?
    ORDER BY CASE project_members.role
      WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'editor' THEN 2
      WHEN 'commenter' THEN 3 ELSE 4 END, project_members.joined_at ASC
  `).all(projectId).map((member) => ({ ...member, role: normalizeRole(member.role) }));
}

function projectRoleForUser(projectId, userId = localIdentity.userId) {
  const db = requireDatabase();
  const row = db.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").get(projectId, userId);
  return row ? normalizeRole(row.role) : null;
}

function canAccessProject(projectId, requiredRole = "viewer", userId = localIdentity.userId) {
  return hasRole(projectRoleForUser(projectId, userId), requiredRole);
}

function addProjectMember({ projectId, userId, role = "viewer", displayName = "", email = "" } = {}) {
  const db = requireDatabase();
  if (typeof projectId !== "string" || !projectId) throw new Error("A project is required.");
  if (!canAccessProject(projectId, "admin")) throw new Error("You do not have permission to add project members.");
  if (typeof userId !== "string" || !userId.trim()) throw new Error("A user is required.");
  if (!isProjectRole(role)) throw new Error("Unknown project role.");
  const now = timestamp();
  db.prepare(`
    INSERT INTO users (id, display_name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET display_name = CASE WHEN excluded.display_name = '' THEN users.display_name ELSE excluded.display_name END,
      email = CASE WHEN excluded.email = '' THEN users.email ELSE excluded.email END,
      updated_at = excluded.updated_at
  `).run(userId.trim(), String(displayName || userId), String(email || ""), now, now);
  ensureProjectMember(db, projectId, userId.trim(), role, localIdentity.userId);
  recordAuditEvent(db, { projectId, action: "project.member_added", targetType: "user", targetId: userId.trim(), metadata: { role } });
  return listProjectMembers(projectId).find((member) => member.user_id === userId.trim()) || null;
}

function ensureDefaultProject(db) {
  const existing = db.prepare("SELECT id FROM research_projects WHERE archived_at IS NULL ORDER BY created_at ASC LIMIT 1").get();
  if (existing) return existing.id;
  const id = randomUUID();
  const now = timestamp();
  db.prepare(`
    INSERT INTO research_projects (id, owner_id, name, description, workspace_path, created_at, updated_at)
    VALUES (?, ?, 'General', 'Default research project', ?, ?, ?)
  `).run(id, localIdentity.userId, activeWorkspace() ?? null, now, now);
  ensureProjectMember(db, id, localIdentity.userId, "owner");
  return id;
}


function requireDatabase() {
  const state = currentState();
  const database = state.database;
  if (!database) throw new Error("Open a workspace before accessing its research data.");
  if (state.localIdentity !== localIdentity) {
    ensureLocalUser(database);
    state.localIdentity = localIdentity;
  }
  return database;
}

function normalizeWorkspacePath(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const resolved = path.resolve(value.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error("The project folder does not exist or is not a directory.");
  }
  return fs.realpathSync(resolved);
}

/**
 * Papers imported before the repository was extracted have an empty github_url
 * even though their abstract names the code. Fill those in once per open: it is
 * a regex over a few hundred characters, and it writes only when it finds a link.
 */
/**
 * Research graph data was originally project-scoped. Assign existing nodes to
 * the conversation that produced them so each session gets an independent graph.
 * Node revisions carry the source turn; explicit thread links and the oldest
 * research session in the project are compatibility fallbacks.
 */
function backfillResearchGraphThreads(db) {
  db.prepare(`
    UPDATE research_nodes
    SET thread_id = (
      SELECT turns.thread_id
      FROM research_node_revisions revisions
      JOIN research_turns turns ON turns.id = revisions.source_turn_id
      WHERE revisions.node_id = research_nodes.id AND revisions.source_turn_id IS NOT NULL
      ORDER BY revisions.created_at ASC
      LIMIT 1
    )
    WHERE thread_id IS NULL
  `).run();
  db.prepare(`
    UPDATE research_nodes
    SET thread_id = (
      SELECT threads.id FROM research_threads threads
      WHERE threads.node_id = research_nodes.id
      ORDER BY threads.created_at ASC LIMIT 1
    )
    WHERE thread_id IS NULL
  `).run();
  db.prepare(`
    UPDATE research_nodes
    SET thread_id = (
      SELECT threads.id FROM research_threads threads
      WHERE threads.project_id = research_nodes.project_id AND threads.kind = 'research'
      ORDER BY threads.created_at ASC LIMIT 1
    )
    WHERE thread_id IS NULL
  `).run();
  db.prepare(`
    UPDATE research_edges
    SET thread_id = (
      SELECT nodes.thread_id FROM research_nodes nodes WHERE nodes.id = research_edges.from_node
    )
    WHERE thread_id IS NULL
  `).run();
  db.prepare(`
    UPDATE research_edges
    SET thread_id = NULL
    WHERE thread_id IS NOT NULL AND thread_id != (
      SELECT nodes.thread_id FROM research_nodes nodes WHERE nodes.id = research_edges.to_node
    )
  `).run();
  // Experiments now attach to ideas, never directly to the question. Remove
  // legacy question->experiment tests edges when the experiment already has an
  // idea parent; experiments without one are left for validateGraph to report.
  db.prepare(`
    DELETE FROM research_edges
    WHERE kind = 'tests'
      AND from_node IN (SELECT id FROM research_nodes WHERE kind = 'question')
      AND to_node IN (SELECT id FROM research_nodes WHERE kind = 'experiment')
      AND EXISTS (
        SELECT 1 FROM research_edges idea_edge
        JOIN research_nodes idea ON idea.id = idea_edge.from_node
        WHERE idea_edge.to_node = research_edges.to_node
          AND idea_edge.kind = 'tests' AND idea.kind = 'idea'
      )
  `).run();
  // An experiment inherited from a superseded idea has no active idea parent.
  // Keep it in History rather than showing it as a disconnected root in the
  // idea/experiment tree.
  db.prepare(`
    UPDATE research_nodes
    SET status = 'retracted', updated_at = ?
    WHERE kind = 'experiment'
      AND status != 'retracted'
      AND thread_id IN (SELECT id FROM research_threads WHERE mode = 'research')
      AND NOT EXISTS (
        SELECT 1 FROM research_edges edge
        JOIN research_nodes idea ON idea.id = edge.from_node
        WHERE edge.to_node = research_nodes.id
          AND edge.kind = 'tests'
          AND idea.kind = 'idea'
          AND idea.status != 'retracted'
      )
  `).run(timestamp());
}

function backfillPaperRepositories(db) {
  const rows = db.prepare("SELECT id, title, abstract FROM papers WHERE github_url = '' AND abstract <> ''").all();
  if (!rows.length) return 0;
  const update = db.prepare("UPDATE papers SET github_url = ?, updated_at = ? WHERE id = ?");
  let filled = 0;
  for (const row of rows) {
    const found = findRepositoryUrl({ paper: { title: row.title, abstract: row.abstract } }).url;
    if (!found) continue;
    update.run(found, timestamp(), row.id);
    filled += 1;
  }
  return filled;
}

/**
 * A new process has no Reproduce session to stop. An SSH process may still be
 * running on its host, so require the researcher to verify it before retrying.
 */
function reconcileInterruptedReproductions(db) {
  const now = timestamp();
  const stuck = db.prepare(`SELECT reproductions.id, (
    SELECT backend FROM reproduction_runs
    WHERE reproduction_id = reproductions.id AND status = 'running' ORDER BY started_at DESC LIMIT 1
  ) AS backend FROM reproductions WHERE status IN ('provisioning', 'running', 'diagnosing')`).all();
  if (!stuck.length) return 0;
  for (const row of stuck) {
    const message = /^ssh\b/i.test(row.backend || "")
      ? "Remote process status is unconfirmed after the app closed. Check the SSH host before running again."
      : "The app stopped while this was running. Start it again.";
    db.prepare("UPDATE reproductions SET status = 'blocked', error = ?, updated_at = ? WHERE id = ?").run(message, now, row.id);
    db.prepare("UPDATE reproduction_runs SET status = 'interrupted', error = ?, finished_at = ?, updated_at = ? WHERE reproduction_id = ? AND status = 'running'")
      .run(message, now, now, row.id);
  }
  return stuck.length;
}


function reconcileInterruptedResearch(db) {
  // A non-null local task identifies execution owned by this desktop process.
  // Cloud-imported turns have no local task and may still be running elsewhere.
  const turns = db.prepare(`SELECT t.id, t.thread_id, t.task_id, t.assistant_message,
      r.status AS task_status, r.response AS task_response
    FROM research_turns t JOIN task_runs r ON r.id = t.task_id
    WHERE t.status = 'running'`).all();
  const now = timestamp();
  db.exec("BEGIN");
  try {
    for (const turn of turns) {
      // finishTask may have been persisted just before an unexpected exit.
      const status = turn.task_status === "running" ? "interrupted" : turn.task_status;
      const savedResponse = turn.task_response || turn.assistant_message;
      const response = savedResponse || RECOVERED_TURN_NOTICE;
      db.prepare("UPDATE research_turns SET status = ?, assistant_message = ?, completed_at = ? WHERE id = ?").run(status, response, now, turn.id);
      db.prepare("UPDATE task_runs SET status = ?, response = ? WHERE id = ?").run(status, response, turn.task_id);
      const sequence = db.prepare("SELECT COALESCE(MAX(sequence), 0) + 1 AS value FROM research_events WHERE turn_id = ?").get(turn.id).value;
      db.prepare("INSERT INTO research_events (id, thread_id, turn_id, sequence, type, payload_json, created_at) VALUES (?, ?, ?, ?, 'run_recovered', ?, ?)")
        .run(randomUUID(), turn.thread_id, turn.id, sequence, JSON.stringify({ status, reason: "owning_process_exited", generated_notice: !savedResponse }), now);
      if (status === "completed" && !db.prepare("SELECT 1 FROM research_events WHERE turn_id = ? AND type = 'assistant_message'").get(turn.id)) {
        db.prepare("INSERT INTO research_events (id, thread_id, turn_id, sequence, type, payload_json, created_at) VALUES (?, ?, ?, ?, 'assistant_message', ?, ?)")
          .run(randomUUID(), turn.thread_id, turn.id, sequence + 1, JSON.stringify({ text: response, status }), now);
      }
    }
    for (const threadId of new Set(turns.map(turn => turn.thread_id))) {
      const running = db.prepare("SELECT 1 FROM research_turns WHERE thread_id = ? AND status = 'running' LIMIT 1").get(threadId);
      const latest = db.prepare("SELECT status FROM research_turns WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(threadId);
      const status = running ? "running" : ["failed", "incomplete"].includes(latest?.status) ? "error" : "idle";
      db.prepare("UPDATE research_threads SET status = ?, updated_at = ? WHERE id = ?").run(status, now, threadId);
    }
    db.prepare("UPDATE task_runs SET status = 'interrupted', response = CASE WHEN response = '' THEN ? ELSE response END WHERE status = 'running'").run(RECOVERED_TURN_NOTICE);
    db.prepare("UPDATE agent_actions SET status = 'rejected', resolved_at = ? WHERE status = 'pending'").run(now);
    db.prepare("UPDATE command_runs SET status = 'interrupted', completed_at = ? WHERE status = 'running'").run(now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function canonicalizeStoredWorkspacePaths(db) {
  for (const [table, column] of [["research_projects", "workspace_path"], ["research_threads", "workspace_path"], ["project_workspaces", "root"]]) {
    const rows = db.prepare(`SELECT id, ${column} AS root FROM ${table} WHERE ${column} IS NOT NULL AND ${column} <> ''`).all();
    const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
    for (const row of rows) {
      try { const root = normalizeWorkspacePath(row.root); if (root !== row.root) update.run(root, row.id); }
      catch { /* Keep missing historical locations visible; never move their files. */ }
    }
  }
}
function reconcileInterruptedExperimentRuns(db) {
  try {
    const rows = db.prepare("SELECT id, pid FROM experiment_runs WHERE status IN ('starting', 'running')").all();
    if (!rows.length) return;
    const now = timestamp();
    for (const row of rows) {
      let alive = false;
      const pid = Number(row.pid);
      if (Number.isSafeInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (error) {
          // EPERM means the process exists but belongs to another user.
          alive = error?.code === "EPERM";
        }
      }
      if (alive) {
        db.prepare("UPDATE experiment_runs SET error = ?, updated_at = ? WHERE id = ?")
          .run("A process with the saved PID is still present. Verify its identity before stopping or rerunning it.", now, row.id);
        continue;
      }
      db.prepare("UPDATE experiment_runs SET status = 'failed', error = ?, ended_at = ?, updated_at = ? WHERE id = ?")
        .run("The run process is no longer available.", now, now, row.id);
    }
  } catch {
    // A pre-migration workspace may not have the experiment_runs table yet.
  }
}


function openWorkspace(workspacePath) {
  workspacePath = normalizeWorkspacePath(workspacePath);
  if (!workspacePath) throw new Error("A data workspace is required.");
  let state = currentState();
  if (state.database && state.workspace === workspacePath) {
    if (!workspaceContext.getStore()) state.closing = false;
    return getSnapshot();
  }
  if (workspaceContext.getStore()) {
    if (state.workspace && state.workspace !== workspacePath) throw new Error("This operation belongs to a different data workspace.");
  } else {
    if (!state.managed) closeState(state);
    state = workspaceStates.get(workspacePath) || { workspace: workspacePath, database: null, leases: 0, managed: false, closing: false };
    defaultState = state;
    if (state.database) { state.closing = false; return getSnapshot(); }
  }
  return workspaceContext.run(state, () => {
    try { return initializeWorkspace(state, workspacePath); }
    catch (error) { closeState(state); throw error; }
  });
}

function initializeWorkspace(state, workspacePath) {
  const dataDir = path.join(workspacePath, ".archimedes");
  const databasePath = path.join(dataDir, "archimedes.db");
  const legacyName = ["ax", "iom"].join("");
  const legacyDir = path.join(workspacePath, `.${legacyName}`);
  const legacyDatabasePath = path.join(legacyDir, `${legacyName}.db`);
  const databaseFile = fs.statSync(databasePath, { bigint: true, throwIfNoEntry: false });
  const legacyFile = !databaseFile && fs.statSync(legacyDatabasePath, { bigint: true, throwIfNoEntry: false });
  const opened = [...workspaceStates.values()].find(other => sameDatabaseFile(databaseFile || legacyFile, other.databaseFile));
  if (opened && opened !== state) {
    // SQLite's WAL and shared-memory sidecars are path-based even when the DB file is linked.
    const original = fs.statSync(opened.databaseFile.path, { bigint: true, throwIfNoEntry: false });
    if (sameDatabaseFile(original, opened.databaseFile) && fs.realpathSync(opened.workspace) !== workspacePath) {
      throw new Error("This research database is already open from another workspace folder.");
    }
    if (opened.leases) throw new Error("The workspace data folder moved while work was still running. Let it finish or stop it in the original window, then reopen the moved folder.");
    closeState(opened);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  if (legacyFile) {
    fs.renameSync(legacyDatabasePath, databasePath);
    for (const suffix of ["-wal", "-shm"]) {
      const legacySidecar = `${legacyDatabasePath}${suffix}`;
      if (fs.existsSync(legacySidecar)) fs.renameSync(legacySidecar, `${databasePath}${suffix}`);
    }
    try { fs.rmdirSync(legacyDir); } catch { /* Preserve non-database legacy files. */ }
  }
  const database = new DatabaseSync(databasePath);
  state.database = database;
  const { ino, dev } = fs.statSync(databasePath, { bigint: true });
  state.databaseFile = { path: databasePath, ino, dev };
  state.workspace = workspacePath;
  state.closing = false;
  workspaceStates.set(workspacePath, state);
  schema(database);
  state.localIdentity = localIdentity;
  canonicalizeStoredWorkspacePaths(database);
  backfillPaperRepositories(database);
  // Reopening a file through another folder does not create a new process owner.
  const file = fs.statSync(databasePath, { bigint: true });
  const identity = `${file.dev}:${file.ino}:${file.birthtimeNs}`;
  if (!recoveredDatabases.has(identity)) {
    reconcileInterruptedExperimentRuns(database);
    reconcileInterruptedReproductions(database);
    reconcileInterruptedResearch(database);
    recoveredDatabases.add(identity);
  }
  migrateLegacyTasks(database);
  seedLibraries(database);
  ensureProjectLibraries(database);

  const updatedAt = timestamp();
  database.prepare(`
    INSERT INTO workspace_meta (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run("workspace_path", workspacePath, updatedAt);

  // Legacy projects were implicit children of the workspace they lived in.
  // Bind them once so the new project-folder model has a stable default.
  database.prepare("UPDATE research_projects SET workspace_path = ? WHERE workspace_path IS NULL OR workspace_path = ''")
    .run(workspacePath);

  migrateProjectWorkspaces(database);

  return getSnapshot();
}

function getSnapshot() {
  const db = requireDatabase();
  return {
    workspace: activeWorkspace(),
    tasks: db.prepare("SELECT id, prompt, response, status, created_at FROM task_runs ORDER BY created_at DESC LIMIT 24").all(),
    projects: listResearchProjects(),
    archivedProjects: listResearchProjects({ archived: true }),
    threads: listResearchThreads(),
    archivedThreads: listResearchThreads({ archived: true }),
    workspaces: listProjectWorkspaces(),
    commands: db.prepare("SELECT id, command, cwd, status, output, exit_code, created_at, completed_at FROM command_runs ORDER BY created_at DESC LIMIT 24").all(),
    actions: db.prepare("SELECT id, task_id, kind, payload_json, status, created_at, resolved_at FROM agent_actions ORDER BY created_at DESC LIMIT 24").all().map(hydrateAction),
  };
}

function threadTitle(prompt) {
  const normalized = String(prompt || "").replace(/\s+/g, " ").trim();
  return normalized.slice(0, 72) || "New research task";
}

function migrateLegacyTasks(db) {
  const legacyTasks = db.prepare(`
    SELECT task_runs.* FROM task_runs
    LEFT JOIN research_turns ON research_turns.task_id = task_runs.id
    WHERE research_turns.id IS NULL AND task_runs.status != 'running'
    ORDER BY task_runs.created_at ASC
  `).all();
  if (!legacyTasks.length) return;

  const projectId = ensureDefaultProject(db);

  const insertThread = db.prepare(`
    INSERT INTO research_threads (id, project_id, owner_id, visibility, title, mode, status, context_summary, created_at, updated_at)
    VALUES (?, ?, ?, 'project', ?, 'idea-spark', ?, '', ?, ?)
  `);
  const insertTurn = db.prepare(`
    INSERT INTO research_turns (id, thread_id, task_id, mode, user_message, assistant_message, status, created_at, completed_at)
    VALUES (?, ?, ?, 'idea-spark', ?, ?, ?, ?, ?)
  `);
  for (const task of legacyTasks) {
    const threadId = randomUUID();
    insertThread.run(threadId, projectId, localIdentity.userId, threadTitle(task.prompt), task.status, task.created_at, task.created_at);
    insertTurn.run(randomUUID(), threadId, task.id, task.prompt, task.response, task.status, task.created_at, task.created_at);
  }
}

function hydrateAction(row) {
  return { ...row, payload: JSON.parse(row.payload_json) };
}

function canonicalPaperKey(paper) {
  for (const key of ["s2_id", "arxiv_id", "doi"]) {
    const value = bibliographyRecords.identifier[key](paper[key]);
    if (value) return `${key === "s2_id" ? "s2" : key === "arxiv_id" ? "arxiv" : "doi"}:${value}`;
  }
  return bibliographyRecords.canonicalTitleKey(paper);
}

function seedLibraries(db) {
  const seeded = db.prepare("SELECT value FROM workspace_meta WHERE key = 'library_seed_version'").get();
  if (seeded) return;

  const projectId = ensureDefaultProject(db);
  const insertLibrary = db.prepare("INSERT OR IGNORE INTO libraries (id, project_id, name, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertPaper = db.prepare(`
    INSERT OR IGNORE INTO papers (
      id, canonical_key, title, authors_json, year, venue, abstract, url, pdf_url, doi, arxiv_id, s2_id,
      source, citation_count, reading_status, starred, notes, tags_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', 0, '', '[]', ?, ?)
  `);
  const linkPaper = db.prepare("INSERT OR IGNORE INTO library_papers (library_id, paper_id, added_at) VALUES (?, ?, ?)");
  const createdAt = timestamp();

  db.exec("BEGIN");
  try {
    for (const library of librarySeeds.libraries) {
      insertLibrary.run(library.id, projectId, library.name, library.description, library.color, createdAt, createdAt);
      for (const paper of library.papers) {
        insertPaper.run(
          paper.id,
          canonicalPaperKey(paper),
          paper.title,
          JSON.stringify(paper.authors || []),
          paper.year || null,
          paper.venue || "",
          paper.abstract || "",
          paper.url || "",
          paper.pdf_url || "",
          paper.doi || "",
          paper.arxiv_id || "",
          paper.s2_id || "",
          paper.source || "seed",
          paper.citation_count || 0,
          createdAt,
          createdAt,
        );
        linkPaper.run(library.id, paper.id, createdAt);
      }
    }
    db.prepare("INSERT INTO workspace_meta (key, value, updated_at) VALUES ('library_seed_version', '1', ?)").run(createdAt);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function paperUserState(paperId, userId = localIdentity.userId) {
  const row = requireDatabase().prepare("SELECT * FROM paper_user_state WHERE paper_id = ? AND user_id = ?").get(paperId, userId);
  return row || null;
}

function hydratePaper(row) {
  const state = paperUserState(row.id);
  const bibliography = bibliographyRecords.bibliography(requireDatabase(), row.id);
  return {
    ...row,
    authors: JSON.parse(row.authors_json || "[]"),
    tags: JSON.parse(state?.tags_json ?? row.tags_json ?? "[]"),
    conference: JSON.parse(row.conference_json || "null") || undefined,
    reading_status: state?.reading_status ?? row.reading_status,
    starred: Boolean(state?.starred ?? row.starred),
    notes: state?.notes ?? row.notes,
    state_updated_at: state?.updated_at ?? null,
    citekey: bibliography.citekey,
    entry_type: bibliography.entryType,
  };
}

function resolveLibraryProject(projectId) {
  const db = requireDatabase();
  return projectId || ensureDefaultProject(db);
}

function researchAppReadScope(projectId) {
  if (typeof projectId !== "string" || !projectId || !canAccessProject(projectId, "viewer")) throw new Error("Research App reads require an accessible current project.");
  return { projectId, userId: localIdentity.userId };
}

function searchResearchAppLibrary(projectId, input) {
  return require("./research-app-library.cjs").libraryAccess(requireDatabase(), researchAppReadScope(projectId)).search(input);
}

function readResearchAppLibrary(projectId, resourceId, part) {
  return require("./research-app-library.cjs").libraryAccess(requireDatabase(), researchAppReadScope(projectId)).read(resourceId, part);
}

function listLibraries(projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "viewer")) return [];
  return db.prepare(`
    SELECT libraries.id, libraries.project_id, libraries.name, libraries.description, libraries.color,
      libraries.cloud_library_id, libraries.created_at, libraries.updated_at, COUNT(library_papers.paper_id) AS paper_count
    FROM libraries
    LEFT JOIN library_papers ON library_papers.library_id = libraries.id
    WHERE libraries.project_id = ?
    GROUP BY libraries.id
    ORDER BY libraries.updated_at DESC, libraries.name ASC
  `).all(resolvedProject);
}

/**
 * Summarises which projects actually hold libraries. The library view is
 * project-scoped, so an empty project otherwise reads as "my data is gone".
 */
function listLibraryProjects() {
  const db = requireDatabase();
  return db.prepare(`
    SELECT research_projects.id AS project_id,
      research_projects.name AS name,
      COUNT(DISTINCT libraries.id) AS library_count,
      COUNT(library_papers.paper_id) AS paper_count
    FROM research_projects
    INNER JOIN libraries ON libraries.project_id = research_projects.id
    LEFT JOIN library_papers ON library_papers.library_id = libraries.id
    GROUP BY research_projects.id
    HAVING COUNT(DISTINCT libraries.id) > 0
    ORDER BY paper_count DESC, research_projects.updated_at DESC
  `).all().map((row) => ({
    project_id: row.project_id,
    name: row.name,
    library_count: Number(row.library_count) || 0,
    paper_count: Number(row.paper_count) || 0,
  }));
}

function createLibrary({ projectId = null, name, description = "", color = "#3973c8" }) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "editor")) throw new Error("You do not have permission to add libraries to this project.");
  const createdAt = timestamp();
  const library = { id: randomUUID(), project_id: resolvedProject, name: name.trim(), description: description.trim(), color, cloud_library_id: null, created_at: createdAt, updated_at: createdAt, paper_count: 0 };
  db.prepare("INSERT INTO libraries (id, project_id, name, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(library.id, library.project_id, library.name, library.description, library.color, library.created_at, library.updated_at);
  recordAuditEvent(db, { projectId: resolvedProject, action: "library.created", targetType: "library", targetId: library.id, metadata: { name: library.name } });
  return library;
}

function updateLibrary(id, patch) {
  const db = requireDatabase();
  const current = db.prepare("SELECT id, project_id, name, description, color, created_at, updated_at FROM libraries WHERE id = ?").get(id);
  if (!current) throw new Error("Library not found.");
  if (!canAccessProject(current.project_id, "editor")) throw new Error("You do not have permission to edit this library.");
  const next = {
    name: typeof patch.name === "string" ? patch.name.trim() : current.name,
    description: typeof patch.description === "string" ? patch.description.trim() : current.description,
    color: typeof patch.color === "string" ? patch.color : current.color,
    updated_at: timestamp(),
  };
  db.prepare("UPDATE libraries SET name = ?, description = ?, color = ?, updated_at = ? WHERE id = ?")
    .run(next.name, next.description, next.color, next.updated_at, id);
  recordAuditEvent(db, { projectId: current.project_id, action: "library.updated", targetType: "library", targetId: id, metadata: { name: next.name } });
  return listLibraries(current.project_id).find((library) => library.id === id);
}

function deleteLibrary(id) {
  const db = requireDatabase();
  const current = db.prepare("SELECT project_id FROM libraries WHERE id = ?").get(id);
  if (!current) return { deleted: false };
  if (!canAccessProject(current.project_id, "editor")) throw new Error("You do not have permission to delete this library.");
  const count = db.prepare("SELECT COUNT(*) AS count FROM libraries WHERE project_id = ?").get(current.project_id);
  if (Number(count?.count) <= 1) throw new Error("A project needs at least one library.");
  const result = db.prepare("DELETE FROM libraries WHERE id = ?").run(id);
  db.prepare("DELETE FROM papers WHERE id NOT IN (SELECT paper_id FROM library_papers)").run();
  recordAuditEvent(db, { projectId: current.project_id, action: "library.deleted", targetType: "library", targetId: id });
  return { deleted: result.changes > 0 };
}

function listPapers(libraryId, query = "") {
  const db = requireDatabase();
  const library = db.prepare("SELECT project_id FROM libraries WHERE id = ?").get(libraryId);
  if (!library) throw new Error("Library not found.");
  if (!canAccessProject(library.project_id, "viewer")) throw new Error("You do not have access to this library.");
  const pattern = `%${query.trim()}%`;
  return db.prepare(`
    SELECT papers.* FROM papers
    INNER JOIN library_papers ON library_papers.paper_id = papers.id
    LEFT JOIN paper_user_state ON paper_user_state.paper_id = papers.id AND paper_user_state.user_id = ?
    WHERE library_papers.library_id = ?
      AND (? = '' OR papers.title LIKE ? OR papers.abstract LIKE ? OR papers.authors_json LIKE ? OR papers.venue LIKE ?)
    ORDER BY COALESCE(paper_user_state.starred, papers.starred) DESC, papers.year DESC, library_papers.added_at DESC
  `).all(localIdentity.userId, libraryId, query.trim(), pattern, pattern, pattern, pattern).map(hydratePaper);
}

function getPaper(id) {
  const db = requireDatabase();
  const paper = db.prepare("SELECT * FROM papers WHERE id = ?").get(id);
  return paper ? hydratePaper(paper) : null;
}

function getPaperReader(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "viewer")) throw new Error("You do not have access to this paper in this project.");
  const asset = db.prepare("SELECT * FROM paper_reader_assets WHERE paper_id = ?").get(paperId);
  const pages = db.prepare("SELECT page_number, text FROM paper_reader_pages WHERE paper_id = ? ORDER BY page_number ASC").all(paperId);
  const highlights = db.prepare(`
    SELECT * FROM paper_highlights
    WHERE paper_id = ? AND project_id = ? AND (visibility = 'project' OR author_id = ?)
    ORDER BY page_number ASC, created_at DESC
  `).all(paperId, resolvedProject, localIdentity.userId);
  return { asset: asset ? { ...asset, truncated: Boolean(asset.truncated) } : null, pages, highlights };
}

function listPaperHighlights(projectId, paperId = null) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return [];
  const rows = paperId
    ? db.prepare("SELECT * FROM paper_highlights WHERE project_id = ? AND paper_id = ? AND (visibility = 'project' OR author_id = ?) ORDER BY page_number ASC, created_at ASC").all(projectId, paperId, localIdentity.userId)
    : db.prepare("SELECT * FROM paper_highlights WHERE project_id = ? AND (visibility = 'project' OR author_id = ?) ORDER BY page_number ASC, created_at ASC").all(projectId, localIdentity.userId);
  return rows;
}

function getOwnPaperReview(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  return db.prepare("SELECT * FROM paper_reviews WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(resolvedProject, paperId, localIdentity.userId) || null;
}

function getOwnPaperPresentation(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  return db.prepare("SELECT * FROM paper_presentations WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(resolvedProject, paperId, localIdentity.userId) || null;
}

function upsertCloudHighlight(projectId, highlight, { currentCloudUserId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return null;
  const paper = db.prepare("SELECT id FROM papers WHERE cloud_paper_id = ?").get(String(highlight.paper_id || ""));
  if (!paper) return null;
  const authorId = highlight.author_id && highlight.author_id === currentCloudUserId ? localIdentity.userId : String(highlight.author_id || "");
  const highlightId = String(highlight.id || randomUUID());
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_highlights (id, project_id, paper_id, author_id, visibility, page_number, quote, start_offset, end_offset, note, color, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cloud', ?, ?)
    ON CONFLICT(id) DO UPDATE SET visibility = excluded.visibility, quote = excluded.quote, start_offset = excluded.start_offset,
      end_offset = excluded.end_offset, note = excluded.note, color = excluded.color, source = 'cloud', updated_at = excluded.updated_at
  `).run(
    highlightId, projectId, paper.id, authorId,
    highlight.visibility === "private" ? "private" : "project",
    Number(highlight.page_number) || 1, String(highlight.quote || ""),
    Number.isInteger(highlight.start_offset) ? highlight.start_offset : null,
    Number.isInteger(highlight.end_offset) ? highlight.end_offset : null,
    String(highlight.note || ""), String(highlight.color || "green"),
    String(highlight.created_at || now), String(highlight.updated_at || now),
  );
  return db.prepare("SELECT * FROM paper_highlights WHERE id = ?").get(highlightId);
}

function upsertCloudReview(projectId, review, { currentCloudUserId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return null;
  const paper = db.prepare("SELECT id FROM papers WHERE cloud_paper_id = ?").get(String(review.paper_id || ""));
  if (!paper) return null;
  const ownerId = review.owner_id === currentCloudUserId ? localIdentity.userId : String(review.owner_id || "");
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_reviews (id, project_id, paper_id, owner_id, visibility, review_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, paper_id, owner_id) DO UPDATE SET visibility = excluded.visibility,
      review_json = excluded.review_json, updated_at = excluded.updated_at
  `).run(
    String(review.id || randomUUID()), projectId, paper.id, ownerId,
    review.visibility === "project" ? "project" : "private",
    typeof review.review_json === "string" ? review.review_json : JSON.stringify(review.review_json ?? {}),
    String(review.created_at || now), String(review.updated_at || now),
  );
  return db.prepare("SELECT * FROM paper_reviews WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(projectId, paper.id, ownerId);
}

function upsertCloudPresentation(projectId, presentation, { currentCloudUserId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return null;
  const paper = db.prepare("SELECT id FROM papers WHERE cloud_paper_id = ?").get(String(presentation.paper_id || ""));
  if (!paper) return null;
  const ownerId = presentation.owner_id === currentCloudUserId ? localIdentity.userId : String(presentation.owner_id || "");
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_presentations (id, project_id, paper_id, owner_id, visibility, presentation_json, source_review_updated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, paper_id, owner_id) DO UPDATE SET visibility = excluded.visibility,
      presentation_json = excluded.presentation_json, source_review_updated_at = excluded.source_review_updated_at,
      updated_at = excluded.updated_at
  `).run(
    String(presentation.id || randomUUID()), projectId, paper.id, ownerId,
    presentation.visibility === "project" ? "project" : "private",
    typeof presentation.presentation_json === "string" ? presentation.presentation_json : JSON.stringify(presentation.presentation_json ?? {}),
    String(presentation.source_review_updated_at || ""),
    String(presentation.created_at || now), String(presentation.updated_at || now),
  );
  return db.prepare("SELECT * FROM paper_presentations WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(projectId, paper.id, ownerId);
}

const PAPER_REVIEWER_IDS = new Set(["related", "method", "experiments", "limitations"]);

function paperReviewText(value, limit = OUTPUT_LIMIT) {
  return String(value || "").slice(0, limit);
}

function normalizePaperReview(review) {
  if (!review || typeof review !== "object") throw new Error("A completed paper review is required.");
  const summary = paperReviewText(review.summary?.response);
  if (!summary.trim()) throw new Error("A completed research memorandum is required to save a paper review.");
  const specialists = Array.isArray(review.specialists) ? review.specialists
    .filter((report) => report && PAPER_REVIEWER_IDS.has(report.id))
    .map((report) => ({
      id: report.id,
      title: paperReviewText(report.title, 500),
      status: report.status === "complete" ? "complete" : "error",
      response: paperReviewText(report.response),
      error: paperReviewText(report.error, 10_000),
      repaired: Boolean(report.repaired),
    })) : [];
  if (!specialists.length) throw new Error("At least one specialist reading is required to save a paper review.");
  return {
    specialists,
    audit: paperReviewText(review.supervisor?.reason, 20_000),
    summary,
    ...(review.reading ? { reading: require("../shared/paper-deep-reading.cjs").normalizeReport(review.reading) } : {}),
  };
}

function getPaperReview(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "viewer")) return null;
  let row = db.prepare("SELECT * FROM paper_reviews WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(resolvedProject, paperId, localIdentity.userId);
  if (!row) row = db.prepare("SELECT * FROM paper_reviews WHERE project_id = ? AND paper_id = ? AND visibility = 'project' ORDER BY updated_at DESC LIMIT 1").get(resolvedProject, paperId);
  if (!row) return null;
  try {
    // Version 0.1.0 originally stored the complete review as review_json.
    // Continue to read it so an upgrade never discards an already completed review.
    if (typeof row.review_json === "string") {
      const legacy = JSON.parse(row.review_json);
      const normalized = normalizePaperReview({
        specialists: legacy.specialists,
        reading: legacy.reading,
        supervisor: { reason: legacy.audit ?? legacy.supervisor?.reason },
        summary: { response: typeof legacy.summary === "string" ? legacy.summary : legacy.summary?.response },
      });
      return { ...normalized, created_at: row.created_at, updated_at: row.updated_at };
    }
    // Some short-lived development builds used split columns. Keep them readable
    // rather than making a workspace's existing reviews disappear on upgrade.
    const specialists = JSON.parse(row.specialists_json);
    if (!Array.isArray(specialists)) throw new Error("Invalid specialist review data.");
    return {
      specialists,
      audit: String(row.audit || ""),
      summary: String(row.summary || ""),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  } catch {
    // A malformed legacy row should not prevent opening the paper reader.
    return null;
  }
}

function savePaperReview(paperId, review, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "editor")) throw new Error("You do not have permission to save a review in this project.");
  if (!db.prepare("SELECT 1 FROM papers WHERE id = ?").get(paperId)) throw new Error("Paper not found.");
  const normalized = normalizePaperReview(review);
  const now = timestamp();
  const serialized = JSON.stringify({
    specialists: normalized.specialists,
    ...(normalized.reading ? { reading: normalized.reading } : {}),
    supervisor: { reason: normalized.audit },
    summary: { response: normalized.summary },
  });
  db.prepare(`
    INSERT INTO paper_reviews (id, project_id, paper_id, owner_id, visibility, review_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'private', ?, ?, ?)
    ON CONFLICT(project_id, paper_id, owner_id) DO UPDATE SET review_json = excluded.review_json, updated_at = excluded.updated_at
  `).run(randomUUID(), resolvedProject, paperId, localIdentity.userId, serialized, now, now);
  recordAuditEvent(db, { projectId: resolvedProject, action: "review.saved", targetType: "paper", targetId: paperId });
  return getPaperReview(paperId, resolvedProject);
}

const PAPER_PRESENTATION_SECTIONS = ["background", "related_work", "method", "experiments", "limitations"];
const PAPER_PRESENTATION_LAYOUTS = new Set(["outline", "editorial", "figure-led", "table-led", "split", "process", "comparison", "metrics", "evidence-pair", "boundaries", "closing"]);
const PAPER_PRESENTATION_VISUAL_KINDS = new Set(["source", "outline", "process", "comparison", "metrics", "table-led", "evidence-pair", "boundaries", "closing"]);
const PAPER_PRESENTATION_SOURCE_KINDS = new Set(["figure", "table", "diagram", "text", "page"]);
const PAPER_PRESENTATION_SOURCE_FOCUS = new Set(["full", "top", "middle", "bottom", "left", "right"]);

function normalizedPresentationCrop(crop) {
  if (!crop || typeof crop !== "object") return null;
  const values = [crop.x, crop.y, crop.width, crop.height].map(Number);
  if (!values.every(Number.isFinite)) return null;
  const [x, y, width, height] = values;
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) return null;
  return { x, y, width, height };
}

function normalizePaperPresentationSlide(slide, index) {
  const section = PAPER_PRESENTATION_SECTIONS.includes(slide?.section) ? slide.section : "";
  if (!section) throw new Error(`Slide ${index + 1} has an unsupported presentation section.`);
  const sourceInput = slide.source && typeof slide.source === "object" ? slide.source : null;
  const page = Math.max(1, Math.min(5_000, Number(sourceInput?.page ?? slide.page) || 1));
  const visualInput = slide.visual && typeof slide.visual === "object" ? slide.visual : null;
  const normalized = {
    id: paperReviewText(slide.id || `${section}-${index + 1}`, 200),
    section,
    title: paperReviewText(slide.title, 1_000),
    summary: paperReviewText(slide.summary, 4_000),
    lead: paperReviewText(slide.lead ?? slide.summary, 4_000),
    bullets: Array.isArray(slide.bullets)
      ? slide.bullets.map((bullet) => paperReviewText(bullet, 1_000)).filter(Boolean).slice(0, 5)
      : [],
    takeaway: paperReviewText(slide.takeaway, 2_000),
    speaker_notes: paperReviewText(slide.speaker_notes, 6_000),
    page,
  };
  if (PAPER_PRESENTATION_LAYOUTS.has(slide.layout)) normalized.layout = slide.layout;
  if (sourceInput) {
    normalized.source = {
      page,
      label: paperReviewText(sourceInput.label || `PDF p. ${page}`, 1_000),
      kind: PAPER_PRESENTATION_SOURCE_KINDS.has(sourceInput.kind) ? sourceInput.kind : "page",
      figure: paperReviewText(sourceInput.figure, 300),
      panel: paperReviewText(sourceInput.panel, 200),
      focus: PAPER_PRESENTATION_SOURCE_FOCUS.has(sourceInput.focus) ? sourceInput.focus : "full",
      crop: normalizedPresentationCrop(sourceInput.crop),
    };
  }
  if (visualInput) {
    normalized.visual = {
      kind: PAPER_PRESENTATION_VISUAL_KINDS.has(visualInput.kind) ? visualInput.kind : "source",
      items: Array.isArray(visualInput.items) ? visualInput.items.slice(0, 6).map((item) => ({
        label: paperReviewText(item?.label, 500),
        value: paperReviewText(item?.value, 500),
        detail: paperReviewText(item?.detail, 2_000),
      })).filter((item) => item.label || item.value || item.detail) : [],
    };
  }
  return normalized;
}

function normalizePaperPresentation(presentation) {
  if (!presentation || typeof presentation !== "object") throw new Error("A completed paper presentation is required.");
  const slides = Array.isArray(presentation.slides) ? presentation.slides : [];
  // Content slides plus the separately rendered cover may total 15–18 pages.
  // Do not truncate the final limitations/discussion pages before validation.
  const normalizedSlides = slides.slice(0, 17).map(normalizePaperPresentationSlide);
  for (const section of PAPER_PRESENTATION_SECTIONS) {
    if (!normalizedSlides.some((slide) => slide.section === section)) throw new Error(`The paper presentation is missing its ${section} section.`);
  }
  let artifact;
  if (["pptd", "pptx"].includes(presentation.artifact?.kind)) {
    const safePath = (value, extension) => {
      const text = String(value || "").replaceAll("\\", "/");
      if (!/^\.archimedes\/presentations\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9.-]+$/i.test(text) ||
          !text.endsWith(extension) || text.split("/").includes("..")) {
        throw new Error("The presentation artifact path is invalid.");
      }
      return text;
    };
    const pageCount = Number(presentation.artifact.page_count);
    const isPptd = presentation.artifact.kind === "pptd";
    const expectedValidation = isPptd ? "passed" : "rendered";
    if (pageCount !== normalizedSlides.length + 1 || presentation.artifact.validation !== expectedValidation) {
      throw new Error("The presentation artifact is not a complete rendered deck.");
    }
    artifact = {
      kind: presentation.artifact.kind,
      pptx_path: safePath(presentation.artifact.pptx_path, ".pptx"),
      pdf_path: safePath(presentation.artifact.pdf_path, ".pdf"),
      page_count: pageCount,
      validation: expectedValidation,
      ...(isPptd ? { pptd_path: safePath(presentation.artifact.pptd_path, ".pptd") } : { renderer: "native-pptx" }),
    };
  }
  return {
    skill: {
      id: paperReviewText(presentation.skill?.id || "paper-presentation", 200),
      name: paperReviewText(presentation.skill?.name || "Paper presentation", 500),
      description: paperReviewText(presentation.skill?.description, 2_000),
      version: Math.max(1, Number(presentation.skill?.version) || 1),
    },
    title: paperReviewText(presentation.title, 2_000),
    subtitle: paperReviewText(presentation.subtitle, 4_000),
    source_sufficiency: ["full-paper", "partial-paper", "review-grounded"].includes(presentation.source_sufficiency)
      ? presentation.source_sufficiency
      : "review-grounded",
    generation_mode: presentation.generation_mode === "paper" ? "paper" : "review",
    slides: normalizedSlides,
    ...(artifact ? { artifact } : {}),
  };
}

function getPaperPresentation(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "viewer")) return null;
  let row = db.prepare("SELECT * FROM paper_presentations WHERE project_id = ? AND paper_id = ? AND owner_id = ?").get(resolvedProject, paperId, localIdentity.userId);
  if (!row) row = db.prepare("SELECT * FROM paper_presentations WHERE project_id = ? AND paper_id = ? AND visibility = 'project' ORDER BY updated_at DESC LIMIT 1").get(resolvedProject, paperId);
  if (!row) return null;
  try {
    return {
      ...normalizePaperPresentation(JSON.parse(row.presentation_json)),
      source_review_updated_at: row.source_review_updated_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  } catch {
    return null;
  }
}

function savePaperPresentation(paperId, presentation, sourceReviewUpdatedAt, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "editor")) throw new Error("You do not have permission to save a presentation in this project.");
  if (!db.prepare("SELECT 1 FROM papers WHERE id = ?").get(paperId)) throw new Error("Paper not found.");
  if (!String(sourceReviewUpdatedAt || "").trim()) throw new Error("The source review timestamp is required.");
  const normalized = normalizePaperPresentation(presentation);
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_presentations (id, project_id, paper_id, owner_id, visibility, presentation_json, source_review_updated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'private', ?, ?, ?, ?)
    ON CONFLICT(project_id, paper_id, owner_id) DO UPDATE SET presentation_json = excluded.presentation_json,
      source_review_updated_at = excluded.source_review_updated_at, updated_at = excluded.updated_at
  `).run(randomUUID(), resolvedProject, paperId, localIdentity.userId, JSON.stringify(normalized), sourceReviewUpdatedAt, now, now);
  recordAuditEvent(db, { projectId: resolvedProject, action: "presentation.saved", targetType: "paper", targetId: paperId });
  return getPaperPresentation(paperId, resolvedProject);
}

function replacePaperReaderAsset(paperId, asset) {
  const db = requireDatabase();
  if (!db.prepare("SELECT 1 FROM papers WHERE id = ?").get(paperId)) throw new Error("Paper not found.");
  const now = timestamp();
  const insertPage = db.prepare("INSERT INTO paper_reader_pages (paper_id, page_number, text) VALUES (?, ?, ?)");
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM paper_reader_pages WHERE paper_id = ?").run(paperId);
    for (const page of asset.pages || []) insertPage.run(paperId, page.page_number, page.text || "");
    db.prepare(`
      INSERT INTO paper_reader_assets (paper_id, source_url, relative_path, sha256, status, error, size_bytes, page_count, truncated, warning, indexed_at, updated_at)
      VALUES (?, ?, ?, ?, 'ready', '', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(paper_id) DO UPDATE SET source_url = excluded.source_url, relative_path = excluded.relative_path,
        sha256 = excluded.sha256, status = excluded.status, error = excluded.error, size_bytes = excluded.size_bytes,
        page_count = excluded.page_count, truncated = excluded.truncated, warning = excluded.warning,
        indexed_at = excluded.indexed_at, updated_at = excluded.updated_at
    `).run(paperId, asset.source_url || "", asset.relative_path, asset.sha256, asset.size_bytes, asset.page_count,
      Number(Boolean(asset.truncated)), asset.warning || "", now, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getPaperReader(paperId);
}

function setPaperReaderFailed(paperId, error) {
  const db = requireDatabase();
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_reader_assets (paper_id, status, error, indexed_at, updated_at)
    VALUES (?, 'failed', ?, ?, ?)
    ON CONFLICT(paper_id) DO UPDATE SET status = 'failed', error = excluded.error, updated_at = excluded.updated_at
  `).run(paperId, String(error || "Unable to prepare the PDF."), now, now);
}

function findPaperPassages(paperId, query) {
  const db = requireDatabase();
  const needle = String(query || "").trim();
  if (!needle || needle.length > 200) throw new Error("Enter a search phrase of at most 200 characters.");
  // PDF extraction commonly inserts newlines, soft hyphens, or non-breaking
  // spaces inside one visible phrase. Build a normalized string while keeping
  // an index back to the stored page text for excerpts and highlights.
  const normalize = (value) => String(value || "").normalize("NFKC").toLocaleLowerCase()
    .replace(/[\u00ad\u200b]/g, "").replace(/[‐‑‒–—]/g, "-").replace(/-\s+/g, "-").replace(/\s+/g, " ").trim();
  const normalizedNeedle = normalize(needle);
  const rows = db.prepare("SELECT page_number, text FROM paper_reader_pages WHERE paper_id = ? ORDER BY page_number ASC")
    .all(paperId);
  const hits = [];
  for (const row of rows) {
    const source = String(row.text || "");
    const compact = [];
    const positions = [];
    for (let index = 0; index < source.length; index += 1) {
      const character = source[index].normalize("NFKC").toLocaleLowerCase();
      if (/[\u00ad\u200b]/.test(character)) continue;
      const value = /[‐‑‒–—]/.test(character) ? "-" : /\s/.test(character) ? " " : character;
      // A line ending hyphen is a PDF layout artefact, not a word boundary.
      if (value === " " && (compact.at(-1) === " " || compact.at(-1) === "-")) continue;
      compact.push(value); positions.push(index);
    }
    while (compact[0] === " ") { compact.shift(); positions.shift(); }
    while (compact.at(-1) === " ") { compact.pop(); positions.pop(); }
    const normalizedText = compact.join("");
    const index = normalizedText.indexOf(normalizedNeedle);
    if (index < 0) continue;
    const start = positions[index] ?? 0;
    const end = (positions[index + normalizedNeedle.length - 1] ?? start) + 1;
    hits.push({ page_number: row.page_number, start_offset: start, end_offset: end,
      excerpt: source.slice(Math.max(0, start - 180), Math.min(source.length, end + 220)).replace(/\s+/g, " ") });
    if (hits.length >= 24) break;
  }
  return hits;
}

function createPaperHighlight(paperId, input, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "commenter")) throw new Error("You do not have permission to annotate this project.");
  const pageNumber = Number(input?.page_number);
  const quote = String(input?.quote || "").trim();
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || !quote || quote.length > 5_000) throw new Error("Choose a valid page and a short text selection.");
  if (!db.prepare("SELECT 1 FROM paper_reader_pages WHERE paper_id = ? AND page_number = ?").get(paperId, pageNumber)) throw new Error("That page has not been indexed yet.");
  const now = timestamp();
  const id = randomUUID();
  const visibility = input?.visibility === "private" ? "private" : "project";
  db.prepare(`INSERT INTO paper_highlights (id, project_id, paper_id, author_id, visibility, page_number, quote, start_offset, end_offset, note, color, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, resolvedProject, paperId, localIdentity.userId, visibility, pageNumber, quote,
      Number.isInteger(input.start_offset) ? input.start_offset : null,
      Number.isInteger(input.end_offset) ? input.end_offset : null, String(input.note || "").slice(0, 5_000),
      ["green", "yellow", "blue", "pink", "red"].includes(input.color) ? input.color : "green", now, now);
  return db.prepare("SELECT * FROM paper_highlights WHERE id = ?").get(id);
}

function deletePaperHighlight(id, projectId = null) {
  const db = requireDatabase();
  const highlight = db.prepare("SELECT id, project_id, author_id FROM paper_highlights WHERE id = ?").get(id);
  if (!highlight) return { deleted: false };
  if (projectId && highlight.project_id && projectId !== highlight.project_id) throw new Error("This annotation belongs to a different project.");
  const resolvedProject = projectId || highlight.project_id || ensureDefaultProject(db);
  if (!canAccessProject(resolvedProject, "commenter")) throw new Error("You do not have permission to remove this annotation.");
  if (highlight.author_id !== localIdentity.userId && !canAccessProject(resolvedProject, "editor")) throw new Error("You can only remove your own annotations.");
  return { deleted: db.prepare("DELETE FROM paper_highlights WHERE id = ?").run(id).changes > 0 };
}

function getPaperChatThread(paperId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "viewer")) return null;
  const row = db.prepare("SELECT thread_id FROM paper_chat_threads WHERE project_id = ? AND paper_id = ?").get(resolvedProject, paperId);
  if (!row) return null;
  try { return getResearchThread(row.thread_id); }
  catch {
    db.prepare("DELETE FROM paper_chat_threads WHERE project_id = ? AND paper_id = ?").run(resolvedProject, paperId);
    return null;
  }
}

function setPaperChatThread(paperId, threadId, projectId = null) {
  const db = requireDatabase();
  const resolvedProject = resolveLibraryProject(projectId);
  if (!canAccessProject(resolvedProject, "editor")) throw new Error("You do not have permission to save a paper chat in this project.");
  if (!db.prepare("SELECT 1 FROM papers WHERE id = ?").get(paperId)) throw new Error("Paper not found.");
  if (!db.prepare("SELECT 1 FROM research_threads WHERE id = ?").get(threadId)) throw new Error("Research thread not found.");
  const now = timestamp();
  db.prepare(`INSERT INTO paper_chat_threads (project_id, paper_id, thread_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id, paper_id) DO UPDATE SET thread_id = excluded.thread_id, updated_at = excluded.updated_at`).run(resolvedProject, paperId, threadId, now, now);
  db.prepare("UPDATE research_threads SET project_id = ?, updated_at = ? WHERE id = ?").run(resolvedProject, now, threadId);
  return getPaperChatThread(paperId, resolvedProject);
}

function addPaper(libraryId, paper) {
  return addPaperWithOutcome(libraryId, paper).paper;
}

function addPaperWithOutcome(libraryId, paper, { initializeUserState = true, cloudPaperId } = {}) {
  const db = requireDatabase();
  const library = db.prepare("SELECT id, project_id FROM libraries WHERE id = ?").get(libraryId);
  if (!library) throw new Error("Choose a valid library before importing a paper.");
  if (!canAccessProject(library.project_id, "editor")) throw new Error("You do not have permission to add papers to this library.");
  const conferenceJson = paper.conference && typeof paper.conference === "object" ? JSON.stringify(paper.conference) : null;
  if (conferenceJson && conferenceJson.length > 10000) throw new Error("Conference metadata is too large.");
  const now = timestamp();
  const key = String(paper.canonical_key || "").trim() || canonicalPaperKey(paper);
  const existing = bibliographyRecords.findImportMatch(db, paper, key, { libraryId: library.id, projectId: library.project_id, cloudPaperId });
  const paperId = existing?.id || randomUUID();

  if (!existing) {
    // Preserve legacy title keys while giving distinct works with the same
    // normalized title separate local records.
    const storedKey = key.startsWith("title:") && db.prepare("SELECT 1 FROM papers WHERE canonical_key = ?").get(key)
      ? canonicalPaperKey(paper) : key;
    db.prepare(`
      INSERT INTO papers (
        id, canonical_key, title, authors_json, year, venue, abstract, url, pdf_url, doi, arxiv_id, s2_id,
        source, citation_count, github_url, github_stars, reading_status, starred, notes, tags_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', 0, '', '[]', ?, ?)
    `).run(
      paperId, storedKey, paper.title.trim(), JSON.stringify(paper.authors || []), paper.year || null,
      paper.venue || "", paper.abstract || "", paper.url || "", paper.pdf_url || "", paper.doi || "",
      paper.arxiv_id || "", paper.s2_id || "", paper.source || "manual", paper.citation_count || 0,
      paper.github_url || "", Number(paper.github_stars) || 0, now, now,
    );
  } else {
    const fields = ["venue", "abstract", "url", "pdf_url", "doi", "arxiv_id", "s2_id"];
    const assignments = fields.map(field => `${field} = CASE WHEN ${field} = '' THEN ? ELSE ${field} END`);
    db.prepare(`UPDATE papers SET ${assignments.join(", ")},
      authors_json = CASE WHEN authors_json = '[]' THEN ? ELSE authors_json END,
      year = COALESCE(year, ?), updated_at = ? WHERE id = ?`)
      .run(...fields.map(field => paper[field] || ""), JSON.stringify(paper.authors || []), paper.year || null, now, paperId);
  }
  if (initializeUserState) {
    db.prepare(`
      INSERT OR IGNORE INTO paper_user_state (paper_id, user_id, reading_status, starred, notes, tags_json, created_at, updated_at)
      VALUES (?, ?, 'unread', 0, '', '[]', ?, ?)
    `).run(paperId, localIdentity.userId, now, now);
  }
  if (paper.github_url) {
    db.prepare("UPDATE papers SET github_url = CASE WHEN github_url = '' THEN ? ELSE github_url END, github_stars = MAX(github_stars, ?), updated_at = ? WHERE id = ?")
      .run(paper.github_url, Number(paper.github_stars) || 0, now, paperId);
  }
  if (conferenceJson) {
    db.prepare(`UPDATE papers SET conference_json = CASE WHEN conference_json IS NULL OR conference_json IN ('', 'null') THEN ? ELSE conference_json END, venue = CASE WHEN venue = '' THEN ? ELSE venue END, year = COALESCE(year, ?),
      pdf_url = CASE WHEN pdf_url = '' THEN ? ELSE pdf_url END, updated_at = ? WHERE id = ?`)
      .run(conferenceJson, paper.venue || "", paper.year || null, paper.pdf_url || "", now, paperId);
  }
  db.prepare("INSERT OR IGNORE INTO library_papers (library_id, paper_id, added_at) VALUES (?, ?, ?)").run(libraryId, paperId, now);
  db.prepare("UPDATE libraries SET updated_at = ? WHERE id = ?").run(now, libraryId);
  return { paper: getPaper(paperId), created: !existing };
}

function getPaperBibliography(paperId) {
  const db = requireDatabase(); bibliographyRecords.assertPaperAccess(db, paperId, canAccessProject);
  return bibliographyRecords.bibliography(db, paperId);
}
function setPaperBibliography(paperId, patch = {}) { return bibliographyRecords.setBibliography(requireDatabase(), paperId, patch, canAccessProject); }
function repairLibraryPaperMetadata(paperId, patch = {}) {
  const db = requireDatabase(); bibliographyRecords.repairMetadata(db, paperId, patch, canAccessProject);
  return hydratePaper(db.prepare("SELECT * FROM papers WHERE id = ?").get(paperId));
}

function addLibraryPaper(libraryId, paper) {
  if (paper.source !== "bibtex" || typeof paper.citekey !== "string" || typeof paper.entry_type !== "string") {
    return addPaper(libraryId, paper);
  }

  const db = requireDatabase();
  db.exec("BEGIN");
  try {
    const saved = addPaper(libraryId, paper);
    // BibTeX imports name a local paper ID only for an explicitly selected replacement.
    if (paper.id && paper.id !== saved.id) throw new Error("Paper not found.");
    const keepExistingKey = saved.citekey && !paper.id;
    const key = keepExistingKey ? saved.citekey : paper.citekey;
    bibliographyRecords.assertCitationKeyAvailable(db, saved.id, key, libraryId);
    if (!keepExistingKey) {
      bibliographyRecords.setBibliography(db, saved.id, { citekey: key, entryType: paper.entry_type }, canAccessProject);
    }
    const result = keepExistingKey ? saved : getPaper(saved.id);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function linkLibraryToCloud(libraryId, cloudLibraryId) {
  const db = requireDatabase();
  const library = db.prepare("SELECT project_id FROM libraries WHERE id = ?").get(libraryId);
  if (!library) throw new Error("Library not found.");
  if (!canAccessProject(library.project_id, "editor")) throw new Error("You do not have permission to share this library.");
  const normalized = String(cloudLibraryId || "").trim();
  if (!normalized) throw new Error("A cloud library is required.");
  db.prepare("UPDATE libraries SET cloud_library_id = ?, updated_at = ? WHERE id = ?").run(normalized, timestamp(), libraryId);
  return listLibraries(library.project_id).find((candidate) => candidate.id === libraryId) || null;
}

function importCloudLibrary(projectId, { cloudLibraryId, name, description = "", color = "#3973c8" } = {}) {
  const db = requireDatabase();
  const normalized = String(cloudLibraryId || "").trim();
  if (!normalized) throw new Error("A cloud library is required.");
  const existing = db.prepare("SELECT id, project_id FROM libraries WHERE cloud_library_id = ?").get(normalized);
  if (existing) {
    return listLibraries(existing.project_id).find((candidate) => candidate.id === existing.id) || null;
  }
  const library = createLibrary({ projectId, name: String(name || "Shared library"), description, color });
  return linkLibraryToCloud(library.id, normalized);
}

function linkPaperToCloud(paperId, cloudPaperId) {
  const db = requireDatabase();
  const normalized = String(cloudPaperId || "").trim();
  if (!normalized) throw new Error("A cloud paper is required.");
  db.prepare("UPDATE papers SET cloud_paper_id = ?, updated_at = ? WHERE id = ?").run(normalized, timestamp(), paperId);
  return getPaper(paperId);
}

function syncPaperFromCloud(libraryId, cloudPaper) {
  const db = requireDatabase();
  const library = db.prepare("SELECT id, project_id FROM libraries WHERE id = ?").get(libraryId);
  if (!library) throw new Error("Library not found.");
  if (!canAccessProject(library.project_id, "editor")) throw new Error("You do not have permission to add papers to this library.");
  const cloudPaperId = String(cloudPaper.id || "").trim();
  const canonicalKey = String(cloudPaper.canonical_key || "").trim() || canonicalPaperKey(cloudPaper);
  let existing = cloudPaperId
    ? db.prepare("SELECT * FROM papers WHERE cloud_paper_id = ?").get(cloudPaperId)
    : null;
  if (!existing) existing = db.prepare("SELECT * FROM papers WHERE canonical_key = ?").get(canonicalKey);
  let local;
  if (existing) {
    if (cloudPaperId) db.prepare("UPDATE papers SET cloud_paper_id = COALESCE(cloud_paper_id, ?) WHERE id = ?").run(cloudPaperId, existing.id);
    db.prepare("INSERT OR IGNORE INTO library_papers (library_id, paper_id, added_at) VALUES (?, ?, ?)").run(libraryId, existing.id, timestamp());
    db.prepare("UPDATE libraries SET updated_at = ? WHERE id = ?").run(timestamp(), libraryId);
    local = getPaper(existing.id);
  } else {
    const { paper, created } = addPaperWithOutcome(libraryId, {
      ...cloudPaper,
      canonical_key: canonicalKey,
      authors: Array.isArray(cloudPaper.authors) ? cloudPaper.authors : [],
      conference: cloudPaper.conference || undefined,
    }, { initializeUserState: false, cloudPaperId });
    local = created || (cloudPaperId && !paper.cloud_paper_id)
      ? linkPaperToCloud(paper.id, cloudPaperId || paper.id)
      : paper;
  }
  return local.state_updated_at === null ? applyCloudPaperState(local.id, cloudPaper) : local;
}

function applyCloudPaperState(paperId, state) {
  if (!state) return getPaper(paperId);
  const db = requireDatabase();
  const now = timestamp();
  db.prepare(`
    INSERT INTO paper_user_state (paper_id, user_id, reading_status, starred, notes, tags_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(paper_id, user_id) DO UPDATE SET reading_status = excluded.reading_status, starred = excluded.starred,
      notes = excluded.notes, tags_json = excluded.tags_json, updated_at = excluded.updated_at
  `).run(
    paperId,
    localIdentity.userId,
    ["unread", "reading", "read"].includes(state.reading_status) ? state.reading_status : "unread",
    state.starred ? 1 : 0,
    String(state.notes || ""),
    JSON.stringify(Array.isArray(state.tags) ? state.tags : (Array.isArray(state.tags_json) ? state.tags_json : [])),
    String(state.created_at || state.state_updated_at || now),
    String(state.state_updated_at || now),
  );
  return getPaper(paperId);
}

function updatePaper(id, patch) {
  const db = requireDatabase();
  const current = db.prepare("SELECT * FROM papers WHERE id = ?").get(id);
  if (!current) throw new Error("Paper not found.");
  const state = paperUserState(id) || {
    reading_status: current.reading_status,
    starred: current.starred,
    notes: current.notes,
    tags_json: current.tags_json,
    created_at: current.created_at,
  };
  const next = {
    title: typeof patch.title === "string" ? patch.title.trim() : current.title,
    reading_status: ["unread", "reading", "read"].includes(patch.reading_status) ? patch.reading_status : state.reading_status,
    starred: typeof patch.starred === "boolean" ? Number(patch.starred) : state.starred,
    notes: typeof patch.notes === "string" ? patch.notes : state.notes,
    tags_json: Array.isArray(patch.tags) ? JSON.stringify(patch.tags) : state.tags_json,
    updated_at: timestamp(),
  };
  db.prepare("UPDATE papers SET title = ?, updated_at = ? WHERE id = ?").run(next.title, next.updated_at, id);
  db.prepare(`
    INSERT INTO paper_user_state (paper_id, user_id, reading_status, starred, notes, tags_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(paper_id, user_id) DO UPDATE SET reading_status = excluded.reading_status, starred = excluded.starred,
      notes = excluded.notes, tags_json = excluded.tags_json, updated_at = excluded.updated_at
  `).run(id, localIdentity.userId, next.reading_status, next.starred, next.notes, next.tags_json, state.created_at || next.updated_at, next.updated_at);
  return hydratePaper(db.prepare("SELECT * FROM papers WHERE id = ?").get(id));
}

function removePaper(libraryId, paperId) {
  const db = requireDatabase();
  const library = db.prepare("SELECT project_id FROM libraries WHERE id = ?").get(libraryId);
  if (!library) throw new Error("Library not found.");
  if (!canAccessProject(library.project_id, "editor")) throw new Error("You do not have permission to remove papers from this library.");
  const result = db.prepare("DELETE FROM library_papers WHERE library_id = ? AND paper_id = ?").run(libraryId, paperId);
  db.prepare("DELETE FROM papers WHERE id = ? AND id NOT IN (SELECT paper_id FROM library_papers)").run(paperId);
  db.prepare("UPDATE libraries SET updated_at = ? WHERE id = ?").run(timestamp(), libraryId);
  return { removed: result.changes > 0 };
}

function getDailyFeedCache(cacheKey, maxAgeMs = Number.POSITIVE_INFINITY) {
  const db = requireDatabase();
  const row = db.prepare("SELECT response_json, fetched_at FROM daily_feed_cache WHERE cache_key = ?").get(cacheKey);
  if (!row) return null;
  const age = Date.now() - new Date(row.fetched_at).getTime();
  if (!Number.isFinite(age) || age > maxAgeMs) return null;
  return { ...JSON.parse(row.response_json), fetched_at: row.fetched_at };
}

function setDailyFeedCache(cacheKey, response) {
  const db = requireDatabase();
  const fetchedAt = timestamp();
  db.prepare(`
    INSERT INTO daily_feed_cache (cache_key, response_json, fetched_at) VALUES (?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET response_json = excluded.response_json, fetched_at = excluded.fetched_at
  `).run(cacheKey, JSON.stringify(response), fetchedAt);
  db.prepare("DELETE FROM daily_feed_cache WHERE fetched_at < ?").run(new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString());
  return { ...response, fetched_at: fetchedAt };
}

function normalizeGitState(value) {
  return GIT_STATES.has(value) ? value : "none";
}

function resolveProjectRoot(project) {
  const candidate = String(project?.workspace_path || "").trim();
  if (candidate) return path.resolve(candidate);
  return activeWorkspace() ? path.resolve(activeWorkspace()) : "";
}

async function refreshProjectGitState(projectId) {
  const db = requireDatabase();
  const project = db.prepare("SELECT * FROM research_projects WHERE id = ?").get(projectId);
  if (!project) return null;
  const root = resolveProjectRoot(project);
  let state = "none";
  let branch = null;
  try {
    state = normalizeGitState(await detectGitState(root));
    branch = await gitBranch(root, state);
  } catch {
    state = "none";
    branch = null;
  }
  db.prepare("UPDATE research_projects SET git_state = ?, git_branch = ? WHERE id = ? AND workspace_path IS ?")
    .run(state, branch, projectId, project.workspace_path);
  return db.prepare("SELECT * FROM research_projects WHERE id = ?").get(projectId);
}

async function refreshWorkspaceGitStates() {
  const projects = requireDatabase().prepare("SELECT id FROM research_projects").all();
  for (const project of projects) await refreshProjectGitState(project.id);
}

/**
 * Isolated workspaces get a name from the curated studio/residence library on
 * creation. Existing unnamed workspaces are backfilled the same way; once the
 * library is exhausted, the helper falls back to random building names.
 */
function assignMissingWorkspaceNames(db) {
  const rows = db.prepare(`
    SELECT id FROM project_workspaces
    WHERE kind <> 'shared' AND (name IS NULL OR name = '')
    ORDER BY created_at ASC
  `).all();
  for (const row of rows) {
    db.prepare("UPDATE project_workspaces SET name = ? WHERE id = ?").run(suggestWorkspaceName(db), row.id);
  }
}

function ensureProjectEnvironment(db, project) {
  if (project.environment_id) {
    const existing = db.prepare("SELECT id FROM project_environments WHERE id = ? AND project_id = ?")
      .get(project.environment_id, project.id);
    if (existing) return existing.id;
  }
  const now = timestamp();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO project_environments (id, project_id, kind, provider, binding_json, created_at, updated_at)
    VALUES (?, ?, 'local', 'local', '{}', ?, ?)
  `).run(id, project.id, now, now);
  db.prepare("UPDATE research_projects SET environment_id = ? WHERE id = ?").run(id, project.id);
  return id;
}

function ensureProjectSharedWorkspace(db, project) {
  const root = resolveProjectRoot(project);
  if (!root) return null;
  const existing = db.prepare(`
    SELECT * FROM project_workspaces WHERE project_id = ? AND kind = 'shared'
    ORDER BY created_at ASC LIMIT 1
  `).get(project.id);
  const now = timestamp();
  if (existing) {
    if (existing.root !== root) {
      db.prepare("UPDATE project_workspaces SET root = ?, updated_at = ? WHERE id = ?").run(root, now, existing.id);
      existing.root = root;
    }
    if (!existing.name) {
      const name = suggestRandomWorkspaceName(db);
      db.prepare("UPDATE project_workspaces SET name = ?, updated_at = ? WHERE id = ?").run(name, now, existing.id);
      existing.name = name;
    }
    return existing;
  }
  const id = randomUUID();
  db.prepare(`
    INSERT INTO project_workspaces (id, project_id, kind, name, root, base_ref, last_session_id, created_at, updated_at)
    VALUES (?, ?, 'shared', ?, ?, NULL, NULL, ?, ?)
  `).run(id, project.id, suggestRandomWorkspaceName(db), root, now, now);
  return db.prepare("SELECT * FROM project_workspaces WHERE id = ?").get(id);
}

function hydrateProjectWorkspace(row, counts = {}) {
  if (!row) return null;
  return {
    id: row.id,
    project_id: row.project_id,
    kind: WORKSPACE_KINDS.has(row.kind) ? row.kind : "shared",
    name: row.name || "",
    root: row.root,
    base_ref: row.base_ref || null,
    last_session_id: row.last_session_id || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    session_count: Number(counts.session_count) || 0,
    is_default: row.kind === "shared",
  };
}

function listProjectWorkspaces(projectId = null) {
  const db = requireDatabase();
  const rows = db.prepare(`
    SELECT project_workspaces.*,
      (SELECT COUNT(*) FROM research_threads
        WHERE research_threads.workspace_id = project_workspaces.id
          AND research_threads.archived_at IS NULL
          AND COALESCE(research_threads.kind, 'research') = 'research') AS session_count
    FROM project_workspaces
    WHERE (? IS NULL OR project_workspaces.project_id = ?)
    ORDER BY CASE project_workspaces.kind WHEN 'shared' THEN 0 WHEN 'sandbox' THEN 1 ELSE 2 END,
      project_workspaces.created_at ASC
  `).all(projectId, projectId);
  return rows.map((row) => hydrateProjectWorkspace(row, row));
}

function getProjectWorkspace(id) {
  const db = requireDatabase();
  const row = db.prepare(`
    SELECT project_workspaces.*,
      (SELECT COUNT(*) FROM research_threads
        WHERE research_threads.workspace_id = project_workspaces.id
          AND research_threads.archived_at IS NULL
          AND COALESCE(research_threads.kind, 'research') = 'research') AS session_count
    FROM project_workspaces WHERE project_workspaces.id = ?
  `).get(id);
  return hydrateProjectWorkspace(row, row || {});
}

function defaultProjectWorkspace(projectId) {
  const db = requireDatabase();
  const row = db.prepare(`
    SELECT project_workspaces.*,
      (SELECT COUNT(*) FROM research_threads
        WHERE research_threads.workspace_id = project_workspaces.id
          AND research_threads.archived_at IS NULL
          AND COALESCE(research_threads.kind, 'research') = 'research') AS session_count
    FROM project_workspaces
    WHERE project_workspaces.project_id = ? AND project_workspaces.kind = 'shared'
    ORDER BY project_workspaces.created_at ASC LIMIT 1
  `).get(projectId);
  return hydrateProjectWorkspace(row, row || {});
}

/**
 * Projects created before workspaces existed get one shared workspace rooted
 * at the project folder, and every historical session is attached to it. This
 * keeps old data readable without copying any files.
 */
function migrateProjectWorkspaces(db) {
  const projects = db.prepare("SELECT * FROM research_projects ORDER BY created_at ASC").all();
  for (const project of projects) {
    ensureProjectEnvironment(db, project);
    const workspace = ensureProjectSharedWorkspace(db, project);
    if (!workspace) continue;
    db.prepare(`
      UPDATE research_threads SET workspace_id = ?
      WHERE project_id = ?
        AND (workspace_id IS NULL OR workspace_id = ''
          OR workspace_id NOT IN (SELECT id FROM project_workspaces WHERE project_id = ?))
    `).run(workspace.id, project.id, project.id);
  }
  assignMissingWorkspaceNames(db);
  db.prepare(`
    UPDATE research_artifacts
    SET project_id = (SELECT project_id FROM research_threads WHERE research_threads.id = research_artifacts.thread_id)
    WHERE project_id IS NULL
  `).run();
  db.prepare("UPDATE research_artifacts SET storage = 'local' WHERE storage IS NULL OR storage = ''").run();
}

function createSandboxCopy(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  function copyDirectory(from, to) {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (SANDBOX_SKIP.has(entry.name)) continue;
      const sourcePath = path.join(from, entry.name);
      const targetPath = path.join(to, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(targetPath, { recursive: true });
        copyDirectory(sourcePath, targetPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(sourcePath, targetPath);
      }
    }
  }
  copyDirectory(source, destination);
}

async function createProjectWorkspaceInternal({ projectId, kind = "shared", name = "", baseCommit = null } = {}, experiment = null) {
  const db = requireDatabase();
  if (typeof projectId !== "string" || !projectId) throw new Error("A project is required.");
  if (!WORKSPACE_KINDS.has(kind)) throw new Error("Unknown workspace kind.");
  if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to change this project.");
  const project = db.prepare("SELECT * FROM research_projects WHERE id = ? AND archived_at IS NULL").get(projectId);
  if (!project) throw new Error("Research project not found.");
  const shared = ensureProjectSharedWorkspace(db, project);
  if (kind === "shared") return hydrateProjectWorkspace(shared, shared);

  const requestedName = normalizeWorkspaceName(name);
  if (requestedName && !workspaceNameAvailable(db, projectId, requestedName)) {
    throw new Error("A workspace with this name already exists in this project.");
  }
  const root = resolveProjectRoot(project);
  if (!root) throw new Error("Bind a project folder before creating a workspace.");
  const id = randomUUID();
  const shortId = id.slice(0, 8);
  const now = timestamp();
  let workspaceRoot;
  let baseRef = null;
  let branch = null;
  let commit = null;

  if (kind === "worktree") {
    const refreshed = await refreshProjectGitState(projectId);
    if (!refreshed || resolveProjectRoot(refreshed) !== root) throw new Error("The project folder changed. Try again.");
    if (refreshed?.git_state !== "ready") {
      throw new Error("Create a commit in the project repository before opening a worktree.");
    }
    if (baseCommit && !/^[0-9a-f]{40,64}$/.test(baseCommit)) throw new Error("A full Git commit is required as the worktree base.");
    baseRef = baseCommit || refreshed.git_branch || "HEAD";
    workspaceRoot = path.join(root, ".archimedes", "worktrees", shortId);
    fs.mkdirSync(path.dirname(workspaceRoot), { recursive: true });
    branch = `archimedes/${shortId}`;
    const result = await runGit(root, ["worktree", "add", "-b", branch, workspaceRoot, baseRef], { timeout: 120_000 });
    if (result.status !== 0) {
      await fs.promises.rm(workspaceRoot, { recursive: true, force: true });
      const detail = String(result.stderr || result.stdout || result.error?.message || "").trim();
      throw new Error(`Could not create the worktree${detail ? `: ${detail}` : "."}`);
    }
  } else {
    workspaceRoot = path.join(root, ".archimedes", "sandboxes", shortId);
    createSandboxCopy(root, workspaceRoot);
  }

  try {
    if (experiment) {
      commit = await gitOutput(workspaceRoot, ["rev-parse", "--verify", "HEAD"]);
      if (!commit) throw new Error("Could not read the experiment workspace base commit.");
      if (experimentWorkspaceBase(experiment.nodeId, experiment.parentRunId).baseCommit !== baseCommit) {
        throw new Error("The experiment worktree base changed. Try again.");
      }
    }
    if (branch) {
      const current = getResearchProject(projectId);
      if (!current || current.archived_at || resolveProjectRoot(current) !== root) throw new Error("The project folder changed. Try again.");
      if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to change this project.");
      if (requestedName && !workspaceNameAvailable(db, projectId, requestedName)) {
        throw new Error("A workspace with this name already exists in this project.");
      }
    }
    const resolvedName = requestedName || suggestWorkspaceName(db);
    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO project_workspaces (id, project_id, kind, name, root, base_ref, last_session_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(id, projectId, kind, resolvedName, workspaceRoot, baseRef, now, now);
      if (experiment) {
        db.prepare("INSERT INTO experiment_workspaces (node_id, workspace_id, base_commit, branch_name, created_at, parent_run_id) VALUES (?, ?, ?, ?, ?, ?)")
          .run(experiment.nodeId, id, commit, branch, now, experiment.parentRunId);
      }
      recordAuditEvent(db, {
        projectId,
        action: "workspace.created",
        targetType: "workspace",
        targetId: id,
        metadata: { kind, name: resolvedName, root: workspaceRoot, baseRef },
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (branch) {
      await removeGitWorktree(root, workspaceRoot);
      await runGit(root, ["branch", "-D", branch]);
    }
    throw error;
  }
  return getProjectWorkspace(id);
}

// An experiment worktree is created only on explicit request. It starts at the
// committed project HEAD; uncommitted and untracked files remain untouched.
function getExperimentWorkspace(nodeId) {
  const node = getResearchNode(nodeId);
  if (!node || node.kind !== "experiment") throw new Error("Experiment not found.");
  const row = requireDatabase().prepare("SELECT * FROM experiment_workspaces WHERE node_id = ?").get(nodeId);
  if (!row) return null;
  const workspace = getProjectWorkspace(row.workspace_id);
  if (!workspace || workspace.project_id !== node.project_id || workspace.kind !== "worktree") {
    throw new Error("The linked experiment workspace is unavailable.");
  }
  return { ...workspace, base_commit: row.base_commit, branch_name: row.branch_name, parent_run_id: row.parent_run_id || null };
}

function experimentWorkspaceBase(nodeId, parentRunId = null) {
  const node = getResearchNode(nodeId);
  if (!node || node.kind !== "experiment") throw new Error("Experiment not found.");
  if (node.archived || node.status === "retracted") throw new Error("Restore the experiment before preparing its workspace.");
  if (!canAccessProject(node.project_id, "editor")) throw new Error("You do not have permission to change this experiment.");
  const parents = listResearchEdges({ projectId: node.project_id, threadId: node.thread_id })
    .filter((edge) => edge.to_node === nodeId && ["extends", "replicates", "merges"].includes(edge.kind));
  if (!parentRunId) {
    if (parents.length) throw new Error("Choose a recorded parent experiment run before preparing this workspace.");
    return { parentRunId: null, baseCommit: null };
  }
  const run = getExperimentRun(parentRunId);
  if (!run || run.project_id !== node.project_id || run.thread_id !== node.thread_id || !parents.some((edge) => edge.from_node === run.node_id)) {
    throw new Error("The chosen run must belong to a parent experiment in this session.");
  }
  const parentEdge = parents.find((edge) => edge.from_node === run.node_id);
  if (!parentEdge || parentEdge.from_revision !== run.provenance?.experimentRevisionId) {
    throw new Error("The parent run must match the parent experiment revision linked to this child.");
  }
  if (!["succeeded", "failed", "cancelled"].includes(run.status) || !run.commit_sha || !/^[0-9a-f]{40,64}$/.test(run.commit_sha)) {
    throw new Error("Choose a finished parent run with a recorded full Git commit.");
  }
  const parentWorkspace = getExperimentWorkspace(run.node_id);
  if (!parentWorkspace || run.provenance?.workspace?.id !== parentWorkspace.id || run.provenance?.codeSnapshot?.commit !== run.commit_sha) {
    throw new Error("The parent run must have a recorded experiment workspace and code snapshot.");
  }
  return { parentRunId: run.id, baseCommit: run.commit_sha };
}

async function createExperimentWorkspace(nodeId, { parentRunId = null } = {}) {
  const base = experimentWorkspaceBase(nodeId, parentRunId);
  const node = getResearchNode(nodeId);
  const existing = getExperimentWorkspace(nodeId);
  if (existing) {
    if (existing.parent_run_id !== base.parentRunId) throw new Error("This experiment workspace is already tied to a different base.");
    return { workspace: existing, existing: true };
  }
  await createProjectWorkspace({ projectId: node.project_id, kind: "worktree", baseCommit: base.baseCommit }, { nodeId, parentRunId: base.parentRunId });
  return { workspace: getExperimentWorkspace(nodeId), existing: false };
}

function suggestProjectWorkspaceName() {
  const db = requireDatabase();
  return suggestWorkspaceName(db);
}

function renameProjectWorkspace(id, name) {
  const db = requireDatabase();
  const workspace = db.prepare("SELECT id, project_id FROM project_workspaces WHERE id = ?").get(id);
  if (!workspace) throw new Error("Workspace not found.");
  if (!canAccessProject(workspace.project_id, "editor")) throw new Error("You do not have permission to change this project.");
  const normalized = normalizeWorkspaceName(name);
  if (!normalized) throw new Error("A workspace name is required.");
  if (!workspaceNameAvailable(db, workspace.project_id, normalized, id)) {
    throw new Error("A workspace with this name already exists in this project.");
  }
  db.prepare("UPDATE project_workspaces SET name = ?, updated_at = ? WHERE id = ?")
    .run(normalized, timestamp(), id);
  recordAuditEvent(db, {
    projectId: workspace.project_id,
    action: "workspace.renamed",
    targetType: "workspace",
    targetId: id,
    metadata: { name: normalized },
  });
  return getProjectWorkspace(id);
}

async function removeGitWorktree(root, workspaceRoot) {
  const result = await runGit(root, ["worktree", "remove", "--force", workspaceRoot], { timeout: 60_000 });
  if (result.status !== 0) await fs.promises.rm(workspaceRoot, { recursive: true, force: true });
  await runGit(root, ["worktree", "prune"], { timeout: 30_000 });
}

async function deleteProjectWorkspaceInternal(id) {
  const db = requireDatabase();
  const workspace = db.prepare("SELECT * FROM project_workspaces WHERE id = ?").get(id);
  if (!workspace) throw new Error("Workspace not found.");
  if (!canAccessProject(workspace.project_id, "editor")) throw new Error("You do not have permission to change this project.");
  if (workspace.kind === "shared") throw new Error("The shared workspace cannot be deleted.");
  if (db.prepare("SELECT 1 FROM experiment_workspaces WHERE workspace_id = ?").get(id)) {
    throw new Error("This workspace is linked to an experiment and cannot be deleted here.");
  }
  const project = db.prepare("SELECT * FROM research_projects WHERE id = ?").get(workspace.project_id);
  let fallback = ensureProjectSharedWorkspace(db, project);
  if (workspace.kind === "worktree") {
    await removeGitWorktree(resolveProjectRoot(project), workspace.root);
    if (!getProjectWorkspace(id)) return { deleted: true };
    // Another window may have rebound the project folder while Git was
    // removing the worktree. Migrate sessions to the current shared root.
    const currentProject = db.prepare("SELECT * FROM research_projects WHERE id = ?").get(workspace.project_id);
    fallback = currentProject ? ensureProjectSharedWorkspace(db, currentProject) : null;
  } else {
    fs.rmSync(workspace.root, { recursive: true, force: true });
  }
  const now = timestamp();
  if (fallback) {
    db.prepare("UPDATE research_threads SET workspace_id = ?, workspace_path = ?, updated_at = ? WHERE workspace_id = ?")
      .run(fallback.id, fallback.root, now, workspace.id);
  }
  db.prepare("DELETE FROM project_workspaces WHERE id = ?").run(workspace.id);
  db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, workspace.project_id);
  recordAuditEvent(db, {
    projectId: workspace.project_id,
    action: "workspace.deleted",
    targetType: "workspace",
    targetId: workspace.id,
    metadata: { kind: workspace.kind, root: workspace.root },
  });
  return { deleted: true };
}

let pendingWorkspaceMutations = 0;

async function trackWorkspaceMutation(work) {
  pendingWorkspaceMutations += 1;
  try { return await work(); }
  finally { pendingWorkspaceMutations -= 1; }
}

function createProjectWorkspace(args = {}, experiment = null) {
  return trackWorkspaceMutation(() => createProjectWorkspaceInternal(args, experiment));
}

function deleteProjectWorkspace(id) {
  return trackWorkspaceMutation(() => deleteProjectWorkspaceInternal(id));
}

function hasPendingWorkspaceMutations() {
  return pendingWorkspaceMutations > 0;
}

function setWorkspaceLastSession(workspaceId, sessionId) {
  const db = requireDatabase();
  if (!workspaceId || !sessionId) return { updated: false };
  const result = db.prepare("UPDATE project_workspaces SET last_session_id = ?, updated_at = ? WHERE id = ?")
    .run(sessionId, timestamp(), workspaceId);
  return { updated: Number(result.changes) > 0 };
}

function listResearchProjects({ archived = false } = {}) {
  const db = requireDatabase();
  return db.prepare(`
    SELECT research_projects.*,
      COUNT(CASE WHEN research_threads.id IS NOT NULL
        AND paper_chat_threads.thread_id IS NULL
        AND COALESCE(research_threads.kind, 'research') = 'research'
        AND (CASE WHEN ? = 1 THEN research_threads.archived_at IS NOT NULL ELSE research_threads.archived_at IS NULL END)
        THEN 1 END) AS chat_count,
      MAX(CASE WHEN paper_chat_threads.thread_id IS NULL THEN research_threads.updated_at END) AS last_chat_at
    FROM research_projects
    LEFT JOIN research_threads ON research_threads.project_id = research_projects.id
    LEFT JOIN paper_chat_threads ON paper_chat_threads.thread_id = research_threads.id
    WHERE CASE WHEN ? = 1 THEN research_projects.archived_at IS NOT NULL ELSE research_projects.archived_at IS NULL END
      AND EXISTS (SELECT 1 FROM project_members WHERE project_members.project_id = research_projects.id AND project_members.user_id = ?)
    GROUP BY research_projects.id
    ORDER BY COALESCE(MAX(research_threads.updated_at), research_projects.updated_at) DESC
  `).all(archived ? 1 : 0, archived ? 1 : 0, localIdentity.userId);
}

function createResearchProject({ name, description = "", workspacePath = "" }) {
  const db = requireDatabase();
  const normalizedName = String(name || "").replace(/\s+/g, " ").trim();
  if (!normalizedName || normalizedName.length > 100) throw new Error("A project name of at most 100 characters is required.");
  const now = timestamp();
  const resolvedWorkspace = normalizeWorkspacePath(workspacePath) || activeWorkspace();
  const project = {
    id: randomUUID(),
    owner_id: localIdentity.userId,
    name: normalizedName,
    description: String(description || "").slice(0, 500),
    workspace_path: resolvedWorkspace,
    cloud_project_id: null,
    created_at: now,
    updated_at: now,
    archived_at: null,
    chat_count: 0,
    last_chat_at: null,
  };
  db.prepare(`
    INSERT INTO research_projects (id, owner_id, name, description, workspace_path, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(project.id, project.owner_id, project.name, project.description, project.workspace_path, project.created_at, project.updated_at);
  ensureProjectMember(db, project.id, project.owner_id, "owner");
  ensureProjectEnvironment(db, project);
  ensureProjectSharedWorkspace(db, project);
  const stored = getResearchProject(project.id);
  ensureProjectLibraries(db);
  return {
    ...project,
    environment_id: stored.environment_id,
    git_state: stored.git_state,
    git_branch: stored.git_branch,
  };
}

function getResearchProject(id) {
  const db = requireDatabase();
  return db.prepare("SELECT * FROM research_projects WHERE id = ?").get(id) || null;
}

function linkResearchProjectToCloud(id, cloudProjectId) {
  const db = requireDatabase();
  if (!canAccessProject(id, "admin")) throw new Error("You do not have permission to share this project.");
  const normalized = String(cloudProjectId || "").trim();
  if (!normalized) throw new Error("A cloud project is required.");
  const existing = db.prepare("SELECT id FROM research_projects WHERE cloud_project_id = ? AND id <> ?").get(normalized, id);
  if (existing) throw new Error("That cloud project is already linked to another local project.");
  db.prepare("UPDATE research_projects SET cloud_project_id = ?, updated_at = ? WHERE id = ?").run(normalized, timestamp(), id);
  recordAuditEvent(db, { projectId: id, action: "project.cloud_linked", targetType: "project", targetId: normalized });
  return getResearchProject(id);
}

function importCloudProject({ cloudProjectId, name, description = "" } = {}) {
  const db = requireDatabase();
  const normalized = String(cloudProjectId || "").trim();
  if (!normalized) throw new Error("A cloud project is required.");
  const existing = db.prepare("SELECT * FROM research_projects WHERE cloud_project_id = ?").get(normalized);
  if (existing) return existing;
  const project = createResearchProject({ name, description });
  return linkResearchProjectToCloud(project.id, normalized);
}

function syncProjectMembersFromCloud(projectId, members = [], { currentEmail = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  const email = String(currentEmail || "").trim().toLowerCase();
  const now = timestamp();
  const remoteIds = [];
  db.exec("BEGIN");
  try {
    for (const member of Array.isArray(members) ? members : []) {
      const remoteId = String(member?.user_id || "").trim();
      if (!remoteId) continue;
      const memberEmail = String(member.email || "").trim().toLowerCase();
      if (email && memberEmail === email) continue;
      let memberRole = normalizeRole(member.role);
      if (memberRole === "owner") memberRole = "admin";
      const userId = remoteId;
      db.prepare(`
        INSERT INTO users (id, display_name, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET display_name = CASE WHEN excluded.display_name = '' THEN users.display_name ELSE excluded.display_name END,
          email = CASE WHEN excluded.email = '' THEN users.email ELSE excluded.email END,
          updated_at = excluded.updated_at
      `).run(userId, String(member.display_name || memberEmail || remoteId), memberEmail, now, now);
      db.prepare(`
        INSERT INTO project_members (project_id, user_id, role, joined_at, invited_by, source) VALUES (?, ?, ?, ?, NULL, 'cloud')
        ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role, source = 'cloud'
      `).run(projectId, userId, memberRole, String(member.joined_at || now));
      remoteIds.push(userId);
    }
    if (remoteIds.length) {
      const placeholders = remoteIds.map(() => "?").join(", ");
      db.prepare(`DELETE FROM project_members WHERE project_id = ? AND source = 'cloud' AND user_id NOT IN (${placeholders})`).run(projectId, ...remoteIds);
    } else {
      db.prepare("DELETE FROM project_members WHERE project_id = ? AND source = 'cloud'").run(projectId);
    }
    db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, projectId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return listProjectMembers(projectId);
}

function setResearchProjectWorkspace(id, workspacePath) {
  const db = requireDatabase();
  const resolvedWorkspace = normalizeWorkspacePath(workspacePath);
  if (!resolvedWorkspace) throw new Error("A project folder is required.");
  const now = timestamp();
  const result = db.prepare("UPDATE research_projects SET workspace_path = ?, updated_at = ?, git_state = 'none', git_branch = NULL WHERE id = ?")
    .run(resolvedWorkspace, now, id);
  if (!result.changes) throw new Error("Research project not found.");
  const project = db.prepare("SELECT * FROM research_projects WHERE id = ?").get(id);
  ensureProjectSharedWorkspace(db, project);
  return listResearchProjects().find((item) => item.id === id)
    || listResearchProjects({ archived: true }).find((item) => item.id === id);
}

function renameResearchProject(id, name) {
  const db = requireDatabase();
  const normalizedName = String(name || "").replace(/\s+/g, " ").trim();
  if (!normalizedName || normalizedName.length > 100) throw new Error("A project name of at most 100 characters is required.");
  const now = timestamp();
  const result = db.prepare("UPDATE research_projects SET name = ?, updated_at = ? WHERE id = ?").run(normalizedName, now, id);
  if (!result.changes) throw new Error("Research project not found.");
  return listResearchProjects().find((project) => project.id === id);
}

function archiveResearchProject(id, archived = true) {
  const db = requireDatabase();
  const project = db.prepare("SELECT id FROM research_projects WHERE id = ?").get(id);
  if (!project) throw new Error("Research project not found.");
  const now = timestamp();
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE research_projects SET archived_at = ?, updated_at = ? WHERE id = ?").run(archived ? now : null, now, id);
    db.prepare("UPDATE research_threads SET archived_at = ?, updated_at = ? WHERE project_id = ?").run(archived ? now : null, now, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { archived };
}

function deleteResearchProject(id) {
  const db = requireDatabase();
  const project = db.prepare("SELECT id FROM research_projects WHERE id = ?").get(id);
  if (!project) throw new Error("Research project not found.");
  const runningThread = db.prepare("SELECT id FROM research_threads WHERE project_id = ? AND status = 'running' LIMIT 1").get(id);
  if (runningThread) throw new Error("Stop the running research turn before removing this project.");

  db.exec("BEGIN");
  try {
    db.prepare(`
      DELETE FROM task_runs
      WHERE id IN (
        SELECT task_id FROM research_turns
        WHERE thread_id IN (SELECT id FROM research_threads WHERE project_id = ?)
          AND task_id IS NOT NULL
      )
    `).run(id);
    db.prepare("DELETE FROM research_threads WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM libraries WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM papers WHERE id NOT IN (SELECT paper_id FROM library_papers)").run();
    db.prepare("DELETE FROM research_projects WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { deleted: true };
}

function listResearchThreads({ archived = false, projectId = null, workspaceId = null } = {}) {
  const db = requireDatabase();
  return db.prepare(`
    SELECT research_threads.*,
      COUNT(research_turns.id) AS turn_count,
      COALESCE(MAX(research_turns.created_at), research_threads.created_at) AS last_turn_at,
      (SELECT COUNT(*) FROM agent_actions
        JOIN research_turns pending_turn ON pending_turn.task_id = agent_actions.task_id
        WHERE pending_turn.thread_id = research_threads.id AND agent_actions.status = 'pending') AS pending_actions
    FROM research_threads
    LEFT JOIN research_turns ON research_turns.thread_id = research_threads.id
    LEFT JOIN paper_chat_threads ON paper_chat_threads.thread_id = research_threads.id
    WHERE CASE WHEN ? = 1 THEN research_threads.archived_at IS NOT NULL ELSE research_threads.archived_at IS NULL END
      AND (? IS NULL OR research_threads.project_id = ?)
      AND (? IS NULL OR research_threads.workspace_id = ?)
      AND paper_chat_threads.thread_id IS NULL
      AND COALESCE(research_threads.kind, 'research') = 'research'
      AND EXISTS (SELECT 1 FROM project_members WHERE project_members.project_id = research_threads.project_id AND project_members.user_id = ?)
      AND (research_threads.visibility = 'project' OR research_threads.owner_id = ?)
    GROUP BY research_threads.id
    ORDER BY research_threads.updated_at DESC
    LIMIT 120
  `).all(archived ? 1 : 0, projectId, projectId, workspaceId, workspaceId, localIdentity.userId, localIdentity.userId);
}

function createResearchThread({
  prompt,
  mode,
  projectId,
  workspacePath = "",
  workspaceId = null,
  visibility = "project",
  kind = "research",
  title,
  parentId = null,
  forkId = null,
} = {}) {
  const db = requireDatabase();
  const selectedProject = projectId
    ? db.prepare("SELECT id, workspace_path FROM research_projects WHERE id = ? AND archived_at IS NULL").get(projectId)
    : null;
  if (projectId && (!selectedProject || !canAccessProject(projectId, "editor"))) throw new Error("You do not have access to create a thread in this project.");
  const resolvedProjectId = selectedProject?.id || ensureDefaultProject(db);
  const projectRow = db.prepare("SELECT * FROM research_projects WHERE id = ?").get(resolvedProjectId);
  let workspace = workspaceId
    ? db.prepare("SELECT * FROM project_workspaces WHERE id = ? AND project_id = ?").get(workspaceId, resolvedProjectId)
    : null;
  if (workspaceId && !workspace) throw new Error("That workspace does not belong to this project.");
  if (!workspace) workspace = ensureProjectSharedWorkspace(db, projectRow);
  const projectWorkspace = selectedProject?.workspace_path
    || projectRow?.workspace_path
    || workspace?.root;
  // A session inherits its project's folder by default. Passing an explicit
  // path only snapshots that default; it is not a required binding step.
  const resolvedWorkspace = normalizeWorkspacePath(workspacePath)
    || workspace?.root
    || projectWorkspace
    || activeWorkspace();
  const now = timestamp();
  const thread = {
    id: randomUUID(),
    project_id: resolvedProjectId,
    owner_id: localIdentity.userId,
    visibility: visibility === "private" ? "private" : "project",
    kind: kind === "paper" ? "paper" : "research",
    title: typeof title === "string" && title.trim() ? title.trim().slice(0, 72) : threadTitle(prompt),
    mode,
    status: "idle",
    context_summary: "",
    workspace_path: resolvedWorkspace,
    workspace_id: workspace?.id ?? null,
    parent_id: typeof parentId === "string" && parentId ? parentId : null,
    fork_id: typeof forkId === "string" && forkId ? forkId : null,
    pinned: 0,
    last_viewed_at: null,
    unread_count: 0,
    created_at: now,
    updated_at: now,
    archived_at: null,
  };
  db.prepare(`
    INSERT INTO research_threads (id, project_id, owner_id, visibility, title, mode, status, context_summary, workspace_path, workspace_id, parent_id, fork_id, pinned, last_viewed_at, unread_count, created_at, updated_at, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)
  `).run(
    thread.id, thread.project_id, thread.owner_id, thread.visibility, thread.title, thread.mode,
    thread.status, thread.context_summary, thread.workspace_path, thread.workspace_id,
    thread.parent_id, thread.fork_id, thread.created_at, thread.updated_at, thread.kind,
  );
  db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, resolvedProjectId);
  if (workspace?.id) setWorkspaceLastSession(workspace.id, thread.id);
  return { ...thread, turn_count: 0, last_turn_at: now };
}

function hydrateResearchRevision(row) {
  if (!row) return null;
  let content = {};
  try {
    content = JSON.parse(row.content_json || "{}");
  } catch {
    content = {};
  }
  return {
    id: row.id,
    node_id: row.node_id,
    parent_revision_id: row.parent_revision_id || null,
    content,
    content_hash: row.content_hash,
    source_turn_id: row.source_turn_id || null,
    source_event_id: row.source_event_id || null,
    git_commit: row.git_commit || null,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

function hydrateResearchNode(row) {
  if (!row) return null;
  let currentRevision = null;
  if (row.current_revision_id) {
    currentRevision = hydrateResearchRevision({
      id: row.current_revision_id,
      node_id: row.id,
      parent_revision_id: row.revision_parent_revision_id,
      content_json: row.content_json,
      content_hash: row.content_hash,
      source_turn_id: row.source_turn_id,
      source_event_id: row.source_event_id,
      git_commit: row.git_commit,
      created_by: row.revision_created_by,
      created_at: row.revision_created_at,
    });
  }
  return {
    id: row.id,
    project_id: row.project_id,
    thread_id: row.thread_id || null,
    kind: row.kind,
    status: row.status,
    title: row.title,
    summary: row.summary || "",
    current_revision_id: row.current_revision_id || null,
    current_revision: currentRevision,
    source_run_id: row.source_run_id || null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at || null,
    archived_by: row.archived_by || null,
    archive_reason: row.archive_reason || "",
    archived: Boolean(row.archived_at),
  };
}

function hydrateResearchEdge(row) {
  if (!row) return null;
  let metadata = {};
  try {
    metadata = JSON.parse(row.metadata_json || "{}");
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    project_id: row.project_id,
    thread_id: row.thread_id || null,
    from_node: row.from_node,
    from_revision: row.from_revision,
    to_node: row.to_node,
    to_revision: row.to_revision,
    kind: row.kind,
    metadata,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

function getResearchNode(id) {
  const db = requireDatabase();
  const row = db.prepare(`
    SELECT n.*,
      r.parent_revision_id AS revision_parent_revision_id,
      r.content_json,
      r.content_hash,
      r.source_turn_id,
      r.source_event_id,
      r.git_commit,
      r.created_by AS revision_created_by,
      r.created_at AS revision_created_at
    FROM research_nodes n
    LEFT JOIN research_node_revisions r ON r.id = n.current_revision_id
    WHERE n.id = ?
  `).get(id);
  if (!row) return null;
  if (!canAccessProject(row.project_id, "viewer")) throw new Error("You do not have access to this research node.");
  return hydrateResearchNode(row);
}

function getResearchNodeBySourceRun(sourceRunId) {
  if (!sourceRunId) return null;
  const db = requireDatabase();
  const row = db.prepare(`
    SELECT n.*,
      r.parent_revision_id AS revision_parent_revision_id,
      r.content_json,
      r.content_hash,
      r.source_turn_id,
      r.source_event_id,
      r.git_commit,
      r.created_by AS revision_created_by,
      r.created_at AS revision_created_at
    FROM research_nodes n
    LEFT JOIN research_node_revisions r ON r.id = n.current_revision_id
    WHERE n.source_run_id = ?
  `).get(sourceRunId);
  if (!row) return null;
  if (!canAccessProject(row.project_id, "viewer")) throw new Error("You do not have access to this research node.");
  return hydrateResearchNode(row);
}

function listResearchGraph({ projectId, threadId = null, includeArchived = false } = {}) {  if (!projectId) throw new Error("A project is required to list the research graph.");
  if (!canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  const db = requireDatabase();
  if (threadId) {
    const thread = db.prepare("SELECT project_id FROM research_threads WHERE id = ?").get(threadId);
    if (!thread || thread.project_id !== projectId) throw new Error("The research session does not belong to this project.");
  }
  const nodeFilter = threadId ? "AND n.thread_id = ?" : "";
  const nodeParams = threadId ? [projectId, threadId, includeArchived ? 1 : 0] : [projectId, includeArchived ? 1 : 0];
  const nodes = db.prepare(`
    SELECT n.*,
      r.parent_revision_id AS revision_parent_revision_id,
      r.content_json,
      r.content_hash,
      r.source_turn_id,
      r.source_event_id,
      r.git_commit,
      r.created_by AS revision_created_by,
      r.created_at AS revision_created_at
    FROM research_nodes n
    LEFT JOIN research_node_revisions r ON r.id = n.current_revision_id
    WHERE n.project_id = ?
      ${nodeFilter}
      AND (? = 1 OR n.archived_at IS NULL)
    ORDER BY n.created_at ASC, n.rowid ASC
  `).all(...nodeParams).map(hydrateResearchNode);
  const edgeFilter = threadId ? "AND e.thread_id = ?" : "";
  const edgeParams = threadId ? [projectId, threadId, includeArchived ? 1 : 0] : [projectId, includeArchived ? 1 : 0];
  const edges = db.prepare(`
    SELECT e.*
    FROM research_edges e
    JOIN research_nodes source ON source.id = e.from_node
    JOIN research_nodes target ON target.id = e.to_node
    WHERE e.project_id = ?
      ${edgeFilter}
      AND (? = 1 OR (source.archived_at IS NULL AND target.archived_at IS NULL))
    ORDER BY e.created_at ASC, e.rowid ASC
  `).all(...edgeParams).map(hydrateResearchEdge);
  return { projectId, threadId, nodes, edges };
}

function listResearchEdges({ projectId, threadId = null } = {}) {
  if (!projectId) throw new Error("A project is required to list research edges.");
  if (!canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  const db = requireDatabase();
  if (threadId) {
    return db.prepare("SELECT * FROM research_edges WHERE project_id = ? AND thread_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(projectId, threadId)
      .map(hydrateResearchEdge);
  }
  return db.prepare("SELECT * FROM research_edges WHERE project_id = ? ORDER BY created_at ASC, rowid ASC")
    .all(projectId)
    .map(hydrateResearchEdge);
}

function findResearchEdge({ fromNodeId, toNodeId, kind } = {}) {
  const db = requireDatabase();
  const row = db.prepare("SELECT * FROM research_edges WHERE from_node = ? AND to_node = ? AND kind = ? LIMIT 1")
    .get(fromNodeId, toNodeId, kind);
  return hydrateResearchEdge(row);
}

function getResearchNodeHistory(nodeId) {
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  const db = requireDatabase();
  return db.prepare("SELECT * FROM research_node_revisions WHERE node_id = ? ORDER BY created_at ASC, rowid ASC")
    .all(nodeId)
    .map(hydrateResearchRevision);
}

let researchGraphSavepoint = 0;

// Savepoints let individual writes compose into one synchronous graph update.
// Releasing an inner savepoint does not commit its enclosing patch.
function withResearchGraphTransaction(write) {
  const db = requireDatabase();
  const savepoint = `research_graph_${++researchGraphSavepoint}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    const result = write();
    if (result && typeof result.then === "function") throw new Error("Research graph transactions must be synchronous.");
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    throw error;
  }
}

function createResearchNode({
  projectId,
  threadId = null,
  kind,
  status = "draft",
  title,
  summary = "",
  contentJson,
  contentHash,
  parents = [],
  sourceTurnId = null,
  sourceEventId = null,
  sourceRunId = null,
  createdBy = localIdentity.userId,
} = {}) {
  if (!projectId) throw new Error("A project is required to create a research node.");
  if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to create a research node in this project.");
  if (!researchGraphConstants.isNodeKind(kind)) throw new Error(`Unknown research node kind: ${kind}`);
  if (!researchGraphConstants.isNodeStatus(status)) throw new Error(`Unknown research node status: ${status}`);
  const normalizedTitle = String(title || "").trim();
  if (!normalizedTitle || normalizedTitle.length > 200) throw new Error("A research node title of at most 200 characters is required.");
  if (typeof contentJson !== "string" || typeof contentHash !== "string") throw new Error("A research node requires serialized content and a content hash.");
  if (!Array.isArray(parents) || parents.length > 8) throw new Error("A research node accepts at most eight parents.");
  if (["experiment", "result"].includes(kind) && parents.length === 0) {
    throw new Error(`A ${kind} node requires a parent.`);
  }
  const db = requireDatabase();
  const project = db.prepare("SELECT id FROM research_projects WHERE id = ? AND archived_at IS NULL").get(projectId);
  if (!project) throw new Error("Project not found.");
  if (threadId) {
    const thread = db.prepare("SELECT project_id FROM research_threads WHERE id = ?").get(threadId);
    if (!thread || thread.project_id !== projectId) throw new Error("The research session does not belong to this project.");
  }
  const now = timestamp();
  const nodeId = randomUUID();
  const revisionId = randomUUID();
  return withResearchGraphTransaction(() => {
    db.prepare(`
      INSERT INTO research_nodes (id, project_id, thread_id, kind, status, title, summary, current_revision_id, source_run_id, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run(nodeId, projectId, threadId, kind, status, normalizedTitle, String(summary || "").slice(0, 500), sourceRunId, createdBy, now, now);
    db.prepare(`
      INSERT INTO research_node_revisions (id, node_id, parent_revision_id, content_json, content_hash, source_turn_id, source_event_id, git_commit, created_by, created_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?)
    `).run(revisionId, nodeId, contentJson, contentHash, sourceTurnId, sourceEventId, createdBy, now);
    db.prepare("UPDATE research_nodes SET current_revision_id = ? WHERE id = ?").run(revisionId, nodeId);
    for (const parent of parents) {
      if (!parent || typeof parent.nodeId !== "string" || !parent.nodeId) throw new Error("Each parent requires a node id.");
      const parentNode = db.prepare("SELECT current_revision_id, thread_id FROM research_nodes WHERE id = ? AND project_id = ?").get(parent.nodeId, projectId);
      const fromRevision = parent.revisionId || parentNode?.current_revision_id;
      if (!fromRevision) throw new Error("A parent research node has no current revision.");
      if (threadId && parentNode.thread_id !== threadId) throw new Error("Parents must belong to the same research session.");
      db.prepare(`
        INSERT INTO research_edges (id, project_id, thread_id, from_node, from_revision, to_node, to_revision, kind, metadata_json, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), projectId, threadId, parent.nodeId, fromRevision, nodeId, revisionId, parent.kind, JSON.stringify(parent.metadata || {}), createdBy, now);
    }
    db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, projectId);
    recordAuditEvent(db, {
      projectId,
      action: "research.node_created",
      targetType: "research_node",
      targetId: nodeId,
      metadata: { kind, parentCount: parents.length },
    });
    return getResearchNode(nodeId);
  });
}

function reviseResearchNode({
  nodeId,
  title,
  summary,
  contentJson,
  contentHash,
  sourceTurnId = null,
  sourceEventId = null,
  gitCommit = null,
  createdBy = localIdentity.userId,
} = {}) {
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  if (!canAccessProject(node.project_id, "editor")) throw new Error("You do not have permission to revise this research node.");
  if (node.archived) throw new Error("Restore this research node before revising it.");
  if (typeof contentJson !== "string" || typeof contentHash !== "string") throw new Error("A revision requires serialized content and a content hash.");
  const db = requireDatabase();
  const now = timestamp();
  const revisionId = randomUUID();
  return withResearchGraphTransaction(() => {
    db.prepare(`
      INSERT INTO research_node_revisions (id, node_id, parent_revision_id, content_json, content_hash, source_turn_id, source_event_id, git_commit, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(revisionId, nodeId, node.current_revision_id, contentJson, contentHash, sourceTurnId, sourceEventId, gitCommit, createdBy, now);
    db.prepare(`
      UPDATE research_nodes
      SET current_revision_id = ?, title = COALESCE(?, title), summary = COALESCE(?, summary), updated_at = ?
      WHERE id = ?
    `).run(revisionId, typeof title === "string" && title.trim() ? title.trim().slice(0, 200) : null, typeof summary === "string" ? summary.slice(0, 500) : null, now, nodeId);
    db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, node.project_id);
    recordAuditEvent(db, {
      projectId: node.project_id,
      action: "research.node_revised",
      targetType: "research_node",
      targetId: nodeId,
      metadata: { revisionId, parentRevisionId: node.current_revision_id },
    });
    return getResearchNode(nodeId);
  });
}

function linkResearchNodes({
  fromNodeId,
  toNodeId,
  kind,
  fromRevisionId = null,
  toRevisionId = null,
  metadataJson = "{}",
  createdBy = localIdentity.userId,
} = {}) {
  if (!researchGraphConstants.isEdgeKind(kind)) throw new Error(`Unknown research edge kind: ${kind}`);
  const from = getResearchNode(fromNodeId);
  const to = getResearchNode(toNodeId);
  if (!from || !to) throw new Error("Both research nodes must exist.");
  if (from.project_id !== to.project_id) throw new Error("Research edges must connect nodes in the same project.");
  if (from.thread_id !== to.thread_id) throw new Error("Research edges must connect nodes in the same session.");
  if (from.archived || to.archived) throw new Error("Restore archived nodes before linking them.");
  if (!canAccessProject(from.project_id, "editor")) throw new Error("You do not have permission to link research nodes.");
  const db = requireDatabase();
  const resolvedFromRevision = fromRevisionId || from.current_revision_id;
  const resolvedToRevision = toRevisionId || to.current_revision_id;
  const fromRevision = db.prepare("SELECT node_id FROM research_node_revisions WHERE id = ?").get(resolvedFromRevision);
  const toRevision = db.prepare("SELECT node_id FROM research_node_revisions WHERE id = ?").get(resolvedToRevision);
  if (!fromRevision || fromRevision.node_id !== fromNodeId) throw new Error("The source revision does not belong to the source node.");
  if (!toRevision || toRevision.node_id !== toNodeId) throw new Error("The target revision does not belong to the target node.");
  if (findResearchEdge({ fromNodeId, toNodeId, kind })) throw new Error("This research edge already exists.");
  const now = timestamp();
  const edgeId = randomUUID();
  return withResearchGraphTransaction(() => {
    db.prepare(`
      INSERT INTO research_edges (id, project_id, thread_id, from_node, from_revision, to_node, to_revision, kind, metadata_json, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(edgeId, from.project_id, from.thread_id, fromNodeId, resolvedFromRevision, toNodeId, resolvedToRevision, kind, metadataJson, createdBy, now);
    db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, from.project_id);
    recordAuditEvent(db, {
      projectId: from.project_id,
      action: "research.edge_created",
      targetType: "research_edge",
      targetId: edgeId,
      metadata: { from: fromNodeId, to: toNodeId, kind },
    });
    return hydrateResearchEdge(db.prepare("SELECT * FROM research_edges WHERE id = ?").get(edgeId));
  });
}

function archiveResearchNode({ nodeId, reason = "", createdBy = localIdentity.userId } = {}) {
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  if (!canAccessProject(node.project_id, "editor")) throw new Error("You do not have permission to archive this research node.");
  const db = requireDatabase();
  const now = timestamp();
  db.prepare("UPDATE research_nodes SET archived_at = ?, archived_by = ?, archive_reason = ?, updated_at = ? WHERE id = ?")
    .run(now, createdBy, String(reason || "").slice(0, 500), now, nodeId);
  recordAuditEvent(db, {
    projectId: node.project_id,
    action: "research.node_archived",
    targetType: "research_node",
    targetId: nodeId,
    metadata: { reason: String(reason || "").slice(0, 500) },
  });
  return getResearchNode(nodeId);
}

function restoreResearchNode({ nodeId, createdBy = localIdentity.userId } = {}) {
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  if (!canAccessProject(node.project_id, "editor")) throw new Error("You do not have permission to restore this research node.");
  const db = requireDatabase();
  const now = timestamp();
  db.prepare("UPDATE research_nodes SET archived_at = NULL, archived_by = NULL, archive_reason = '', updated_at = ? WHERE id = ?")
    .run(now, nodeId);
  recordAuditEvent(db, {
    projectId: node.project_id,
    action: "research.node_restored",
    targetType: "research_node",
    targetId: nodeId,
    metadata: { by: createdBy },
  });
  return getResearchNode(nodeId);
}

function setResearchNodeStatus({ nodeId, status, reason = "", createdBy = localIdentity.userId } = {}) {
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  if (!canAccessProject(node.project_id, "editor")) throw new Error("You do not have permission to change this research node.");
  if (!researchGraphConstants.isNodeStatus(status)) throw new Error(`Unknown research node status: ${status}`);
  if (node.archived) throw new Error("Restore this research node before changing its status.");
  if (node.status === status) return node;
  const db = requireDatabase();
  const now = timestamp();
  db.prepare("UPDATE research_nodes SET status = ?, updated_at = ? WHERE id = ?").run(status, now, nodeId);
  recordAuditEvent(db, {
    projectId: node.project_id,
    action: "research.node_status_changed",
    targetType: "research_node",
    targetId: nodeId,
    metadata: { from: node.status, to: status, reason: String(reason || "").slice(0, 500) },
  });
  return getResearchNode(nodeId);
}

function hydrateExperimentRun(row) {
  if (!row) return null;
  let metrics = {};
  try {
    metrics = JSON.parse(row.metrics_json || "{}");
  } catch {
    metrics = {};
  }
  return {
    id: row.id,
    project_id: row.project_id,
    thread_id: row.thread_id,
    node_id: row.node_id,
    status: row.status,
    backend: row.backend,
    command: row.command,
    cwd: row.cwd,
    commit_sha: row.commit_sha || null,
    log_path: row.log_path || "",
    pid: row.pid == null ? null : Number(row.pid),
    exit_code: row.exit_code == null ? null : row.exit_code,
    metrics,
    evidence: requireDatabase().prepare("SELECT id, turn_id, metrics_json, artifacts_json, created_at FROM experiment_evidence WHERE run_id = ? ORDER BY created_at ASC, rowid ASC").all(row.id).map((entry) => ({
      id: entry.id, turn_id: entry.turn_id, metrics: JSON.parse(entry.metrics_json), artifacts: JSON.parse(entry.artifacts_json), created_at: entry.created_at,
    })),
    provenance: (() => {
      try { return JSON.parse(row.provenance_json || "{}"); } catch { return {}; }
    })(),
    error: row.error || "",
    started_at: row.started_at || null,
    ended_at: row.ended_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function experimentRunScope({ projectId = null, threadId = null, nodeId = null } = {}) {
  const db = requireDatabase();
  let resolvedProjectId = projectId || null;
  if (threadId) {
    const thread = db.prepare("SELECT project_id FROM research_threads WHERE id = ?").get(threadId);
    if (!thread) throw new Error("Research session not found.");
    if (resolvedProjectId && thread.project_id !== resolvedProjectId) throw new Error("The research session does not belong to this project.");
    resolvedProjectId = thread.project_id;
  }
  if (nodeId) {
    const node = db.prepare("SELECT project_id, thread_id, kind FROM research_nodes WHERE id = ?").get(nodeId);
    if (!node) throw new Error("Research node not found.");
    if (resolvedProjectId && node.project_id !== resolvedProjectId) throw new Error("The research node does not belong to this project.");
    if (threadId && node.thread_id !== threadId) throw new Error("The research node does not belong to this session.");
    resolvedProjectId = node.project_id;
  }
  if (!resolvedProjectId) throw new Error("A project, session, or experiment is required.");
  if (!canAccessProject(resolvedProjectId, "viewer")) throw new Error("You do not have access to this experiment.");
  return { projectId: resolvedProjectId, threadId, nodeId };
}

function getExperimentRun(id) {
  if (!id) return null;
  const db = requireDatabase();
  const row = db.prepare("SELECT * FROM experiment_runs WHERE id = ?").get(id);
  if (!row) return null;
  if (!canAccessProject(row.project_id, "viewer")) throw new Error("You do not have access to this experiment run.");
  return hydrateExperimentRun(row);
}

function listExperimentRuns({ projectId = null, threadId = null, nodeId = null } = {}) {
  const scope = experimentRunScope({ projectId, threadId, nodeId });
  const db = requireDatabase();
  const clauses = ["project_id = ?"];
  const params = [scope.projectId];
  if (scope.threadId) {
    clauses.push("thread_id = ?");
    params.push(scope.threadId);
  }
  if (scope.nodeId) {
    clauses.push("node_id = ?");
    params.push(scope.nodeId);
  }
  return db.prepare(`SELECT * FROM experiment_runs WHERE ${clauses.join(" AND ")} ORDER BY created_at ASC, rowid ASC`)
    .all(...params)
    .map(hydrateExperimentRun);
}

async function createExperimentRun({
  id = randomUUID(),
  projectId,
  threadId,
  nodeId,
  status = "starting",
  backend = "local",
  command,
  cwd,
  commitSha = null,
  logPath = "",
  metricsJson = "{}",
  experimentWorkspaceId = null,
  codeSnapshot = null,
  verifyStart,
  expectedRevisionId = null,
} = {}) {
  if (!projectId || !threadId || !nodeId) throw new Error("A project, session, and experiment node are required to start a run.");
  if (!["starting", "running"].includes(status)) throw new Error("A new experiment run must start or run.");
  const text = String(command || "").trim();
  if (!text) throw new Error("An experiment run requires a command.");
  const runCwd = String(cwd || "").trim();
  if (!runCwd) throw new Error("An experiment run requires a working folder.");
  let workspaceProvenance = null;
  if (experimentWorkspaceId) {
    if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to start this experiment.");
    const linked = getExperimentWorkspace(nodeId);
    if (!linked || linked.id !== experimentWorkspaceId || linked.project_id !== projectId) throw new Error("The experiment workspace does not match this run.");
    const branch = await gitOutput(linked.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (branch !== linked.branch_name) throw new Error("The experiment worktree is no longer on its recorded branch.");
    const realRoot = fs.realpathSync(linked.root);
    const realCwd = fs.realpathSync(runCwd);
    if (realCwd !== realRoot && !realCwd.startsWith(`${realRoot}${path.sep}`)) throw new Error("The run folder is outside the experiment workspace.");
    workspaceProvenance = { id: linked.id, root: linked.root, branchName: linked.branch_name, baseCommit: linked.base_commit, parentRunId: linked.parent_run_id };
  }
  verifyStart?.();
  if (codeSnapshot && workspaceProvenance) {
    const currentCode = await inspectCodeState(workspaceProvenance.root);
    if (currentCode.commit !== codeSnapshot.commit) {
      throw new Error("The experiment commit changed while saving its code snapshot. Try again.");
    }
  }
  const node = getResearchNode(nodeId);
  if (!node) throw new Error("Research node not found.");
  if (node.kind !== "experiment") throw new Error("Only an experiment node can start a run.");
  if (node.project_id !== projectId || node.thread_id !== threadId) throw new Error("The experiment does not belong to this session.");
  if (node.archived || node.status === "retracted") throw new Error("Restore the experiment before starting a run.");
  if (expectedRevisionId && node.current_revision_id !== expectedRevisionId) {
    throw new Error("The experiment changed while its run was being prepared. Start the run again.");
  }
  if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to start this experiment.");
  const active = requireDatabase().prepare("SELECT id FROM experiment_runs WHERE node_id = ? AND status IN ('starting', 'running') LIMIT 1").get(nodeId);
  if (active) throw new Error("This experiment already has a run in progress.");
  let normalizedMetrics = "{}";
  try {
    normalizedMetrics = JSON.stringify(metricsJson && typeof metricsJson === "object" ? metricsJson : JSON.parse(metricsJson || "{}"));
  } catch {
    normalizedMetrics = "{}";
  }
  const db = requireDatabase();
  // Capture the revisions named by the original tests edges, not an idea’s
  // potentially newer current revision. Legacy runs remain explicitly empty.
  const edges = listResearchEdges({ projectId, threadId });
  const ideas = edges.filter((edge) => edge.to_node === nodeId && edge.kind === "tests")
    .map((edge) => ({ nodeId: edge.from_node, revisionId: edge.from_revision, experimentRevisionId: edge.to_revision }));
  const ancestry = [];
  const pending = ideas.map((idea) => ({ nodeId: idea.nodeId, revisionId: idea.revisionId }));
  const visited = new Set();
  while (pending.length) {
    const current = pending.pop();
    const key = `${current.nodeId}:${current.revisionId}`;
    if (visited.has(key)) continue;
    visited.add(key);
    for (const edge of edges) {
      if (edge.to_node !== current.nodeId || edge.to_revision !== current.revisionId) continue;
      const parent = getResearchNode(edge.from_node);
      if (!parent || !["question", "idea"].includes(parent.kind)) continue;
      ancestry.push({ nodeId: parent.id, kind: parent.kind, revisionId: edge.from_revision,
        childNodeId: current.nodeId, childRevisionId: current.revisionId, relationship: edge.kind });
      pending.push({ nodeId: parent.id, revisionId: edge.from_revision });
    }
  }
  const provenance = JSON.stringify({ experimentRevisionId: node.current_revision_id, ideas, ancestry, workspace: workspaceProvenance, codeSnapshot });
  const now = timestamp();
  db.prepare(`
    INSERT INTO experiment_runs (
      id, project_id, thread_id, node_id, status, backend, command, cwd,
      commit_sha, log_path, exit_code, metrics_json, error, started_at, ended_at,
      created_at, updated_at, provenance_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, '', NULL, NULL, ?, ?, ?)
  `).run(
    id, projectId, threadId, nodeId, status, String(backend || "local"), text, runCwd,
    commitSha || null, String(logPath || ""), normalizedMetrics, now, now, provenance,
  );
  recordAuditEvent(db, {
    projectId,
    action: "experiment.run_started",
    targetType: "experiment_run",
    targetId: id,
    metadata: { nodeId, command: text.slice(0, 500), backend },
  });
  return getExperimentRun(id);
}

function listExperimentActivities({ projectId, threadId } = {}) {
  if (!projectId || !threadId) throw new Error("A project and session are required.");
  if (!canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  const db = requireDatabase();
  const thread = db.prepare("SELECT project_id FROM research_threads WHERE id = ?").get(threadId);
  if (!thread || thread.project_id !== projectId) throw new Error("The research session does not belong to this project.");
  return db.prepare("SELECT * FROM experiment_activities WHERE project_id = ? AND thread_id = ? ORDER BY created_at ASC, rowid ASC").all(projectId, threadId);
}

function recordExperimentActivity({ projectId, threadId, nodeId, runId = null, turnId = null, category, status, title } = {}) {
  if (!projectId || !threadId || !nodeId) throw new Error("A project, session and experiment are required.");
  if (!canAccessProject(projectId, "editor")) throw new Error("You do not have permission to record experiment activity.");
  const node = getResearchNode(nodeId);
  if (!node || node.kind !== "experiment" || node.project_id !== projectId || node.thread_id !== threadId) throw new Error("Experiment not found in this session.");
  if (node.archived || node.status === "retracted") throw new Error("Restore the experiment before recording activity.");
  if (!["preparation", "reproduction", "baseline", "implementation", "execution", "repair", "observation"].includes(category)) throw new Error("Unknown experiment activity category.");
  if (!["started", "completed", "failed", "note"].includes(status)) throw new Error("Unknown experiment activity status.");
  const normalizedTitle = String(title || "").replace(/\s+/g, " ").trim();
  if (!normalizedTitle || normalizedTitle.length > 200) throw new Error("An activity title of at most 200 characters is required.");
  const db = requireDatabase();
  if (runId) {
    const run = getExperimentRun(runId);
    if (!run || run.node_id !== nodeId || run.thread_id !== threadId) throw new Error("Run does not belong to this experiment.");
  }
  if (turnId && !db.prepare("SELECT 1 FROM research_turns WHERE id = ? AND thread_id = ?").get(turnId, threadId)) throw new Error("Turn does not belong to this session.");
  const id = randomUUID();
  db.prepare("INSERT INTO experiment_activities (id, project_id, thread_id, node_id, run_id, turn_id, category, status, title, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent_reported', ?)")
    .run(id, projectId, threadId, nodeId, runId || null, turnId || null, category, status, normalizedTitle, timestamp());
  recordAuditEvent(db, { projectId, action: "experiment.activity_recorded", targetType: "experiment", targetId: nodeId, metadata: { activityId: id, category, status, runId } });
  return db.prepare("SELECT * FROM experiment_activities WHERE id = ?").get(id);
}

function addExperimentEvidence({ runId, turnId = null, metrics = {}, artifacts = [] } = {}) {
  const run = getExperimentRun(runId);
  if (!run) throw new Error("Experiment run not found.");
  if (!canAccessProject(run.project_id, "editor")) throw new Error("You do not have permission to record experiment evidence.");
  if (!["succeeded", "failed", "cancelled"].includes(run.status)) throw new Error("Wait for the run to finish before recording evidence.");
  const id = randomUUID();
  const db = requireDatabase();
  db.prepare("INSERT INTO experiment_evidence (id, run_id, turn_id, metrics_json, artifacts_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, runId, turnId || null, JSON.stringify(metrics), JSON.stringify(artifacts), timestamp());
  recordAuditEvent(db, { projectId: run.project_id, action: "experiment.evidence_recorded", targetType: "experiment_run", targetId: runId, metadata: { evidenceId: id, metricCount: Object.keys(metrics).length, artifactCount: artifacts.length } });
  return getExperimentRun(runId);
}

function updateExperimentRun({
  runId,
  status,
  exitCode,
  error = null,
  metricsJson = null,
  logPath = null,
  pid = undefined,
  startedAt = null,
  endedAt = null,
} = {}) {
  if (!runId) throw new Error("An experiment run id is required.");
  if (!["starting", "running", "succeeded", "failed", "cancelled"].includes(status)) throw new Error(`Unknown experiment run status: ${status}`);
  const run = getExperimentRun(runId);
  if (!run) throw new Error("Experiment run not found.");
  if (!canAccessProject(run.project_id, "editor")) throw new Error("You do not have permission to update this experiment run.");
  const terminal = ["succeeded", "failed", "cancelled"];
  if (terminal.includes(run.status) && run.status !== status) throw new Error("A finished experiment run cannot change status.");
  const allowed = {
    starting: ["starting", "running", "succeeded", "failed", "cancelled"],
    running: ["running", "succeeded", "failed", "cancelled"],
  };
  if (!terminal.includes(run.status) && !allowed[run.status]?.includes(status)) {
    throw new Error(`Cannot move an experiment run from ${run.status} to ${status}.`);
  }
  const db = requireDatabase();
  const now = timestamp();
  const nextStartedAt = startedAt || run.started_at || (status === "running" ? now : null);
  const nextEndedAt = terminal.includes(status) ? (endedAt || run.ended_at || now) : null;
  const nextExitCode = exitCode === undefined ? run.exit_code : exitCode;
  const nextError = error === null ? run.error : String(error || "").slice(0, 2000);
  const nextMetrics = metricsJson === null ? JSON.stringify(run.metrics || {}) : metricsJson;
  const nextPid = pid === undefined ? null : pid;
  db.prepare(`
    UPDATE experiment_runs
    SET status = ?, exit_code = ?, metrics_json = ?, error = ?,
      log_path = COALESCE(?, log_path), pid = COALESCE(?, pid),
      started_at = ?, ended_at = ?, updated_at = ?
    WHERE id = ?
  `).run(status, nextExitCode, nextMetrics, nextError, logPath, nextPid, nextStartedAt, nextEndedAt, now, runId);
  recordAuditEvent(db, {
    projectId: run.project_id,
    action: "experiment.run_status_changed",
    targetType: "experiment_run",
    targetId: runId,
    metadata: { from: run.status, to: status, exitCode: nextExitCode },
  });
  return getExperimentRun(runId);
}

function bindResearchThreadHarness(id, harness) {
  if (!["api", "codex", "claude", "opencode", "antigravity"].includes(harness)) throw new Error("Unknown Agent backend.");
  const db = requireDatabase();
  const thread = getResearchThread(id);
  if (!canAccessProject(thread.project_id, "editor")) throw new Error("You do not have permission to edit this conversation.");
  let bound = thread.harness;
  // Imported or legacy histories may arrive after startup migration.
  if (!bound && thread.turns.length) {
    bound = nativeAgentBindings(id).get()?.backend || "api";
    db.prepare("UPDATE research_threads SET harness = ? WHERE id = ? AND harness IS NULL").run(bound, id);
  }
  if (bound && bound !== harness) throw new Error("This conversation uses a different harness. Start a new chat to use this agent.");
  db.prepare("UPDATE research_threads SET harness = ? WHERE id = ? AND harness IS NULL").run(harness, id);
  return harness;
}


function setResearchThreadVisibility(id, visibility) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT id, project_id, owner_id, visibility FROM research_threads WHERE id = ?").get(id);
  if (!thread) throw new Error("Research thread not found.");
  if (!thread.project_id || !canAccessProject(thread.project_id, "editor")) throw new Error("You do not have permission to change this thread.");
  const nextVisibility = visibility === "private" ? "private" : "project";
  db.prepare("UPDATE research_threads SET visibility = ?, updated_at = ? WHERE id = ?").run(nextVisibility, timestamp(), id);
  recordAuditEvent(db, { projectId: thread.project_id, action: "thread.visibility_changed", targetType: "thread", targetId: id, metadata: { from: thread.visibility, to: nextVisibility } });
  return { visibility: nextVisibility };
}

function snapshotThread(threadId) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT * FROM research_threads WHERE id = ?").get(threadId);
  if (!thread) throw new Error("Research thread not found.");
  if (!canAccessProject(thread.project_id, "viewer")) throw new Error("You do not have access to this thread.");
  if (thread.visibility === "private" && thread.owner_id !== localIdentity.userId) throw new Error("This research thread is a private draft.");
  return thread;
}

function listThreadSnapshotTurns(threadId) {
  snapshotThread(threadId);
  return requireDatabase().prepare(`SELECT id, substr(user_message, 1, 180) AS user_message, created_at
    FROM research_turns WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 2000`).all(threadId).reverse();
}

function createThreadSnapshot(threadId, options = {}) {
  const db = requireDatabase();
  const thread = snapshotThread(threadId);
  const ids = options.turnIds;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== "string" || !id || id.length > 200) || new Set(ids).size !== ids.length)) throw new Error("Select between 1 and 500 distinct conversation turns.");
  const selected = Array.isArray(ids);
  const placeholders = selected ? ids.map(() => "?").join(",") : "";
  const turnFilter = selected ? ` AND id IN (${placeholders})` : "";
  const eventFilter = selected ? ` AND turn_id IN (${placeholders}) AND ${options.includeSources === false ? "0" : "type IN ('source_evidence', 'tool_result')"}` : "";
  const params = selected ? [threadId, ...ids] : [threadId];
  const stats = db.prepare(`SELECT count(*) AS count, coalesce(sum(length(user_message) + length(assistant_message)), 0) AS size FROM research_turns WHERE thread_id = ?${turnFilter}`).get(...params);
  if (selected && stats.count !== ids.length) throw new Error("Selected conversation turns are no longer available in this session.");
  const eventsSize = db.prepare(`SELECT coalesce(sum(length(payload_json)), 0) AS size FROM research_events WHERE thread_id = ?${eventFilter}`).get(...params).size;
  if (stats.size + eventsSize > 4_500_000) throw new Error("SNAPSHOT_TOO_LARGE: Choose fewer turns to create a snapshot.");
  const turns = db.prepare(`
    SELECT id, mode, user_message, assistant_message, status, created_at, completed_at
    FROM research_turns WHERE thread_id = ?${turnFilter} ORDER BY created_at ASC, rowid ASC
  `).all(...params);
  const events = db.prepare(`
    SELECT id, turn_id, sequence, type, payload_json, created_at
    FROM research_events WHERE thread_id = ?${eventFilter} ORDER BY created_at ASC, sequence ASC
  `).all(...params);
  const references = [];
  for (const event of events) {
    if (event.type !== "source_evidence" && event.type !== "tool_result") continue;
    try {
      const payload = JSON.parse(event.payload_json);
      if (payload.url && !references.some((item) => item.url === payload.url)) references.push({ url: payload.url, title: payload.title || "" });
    } catch {
      // A malformed historical event should not block the snapshot.
    }
  }
  const sequence = events.reduce((max, event) => Math.max(max, Number(event.sequence) || 0), 0);
  const manifest = {
    version: 1,
    ...(selected ? { partial: true, diagnostics_omitted: true, sources_omitted: options.includeSources === false } : {}),
    thread: {
      id: thread.id,
      project_id: thread.project_id,
      owner_id: thread.owner_id,
      visibility: thread.visibility,
      title: thread.title,
      mode: thread.mode,
      created_at: thread.created_at,
      updated_at: thread.updated_at,
    },
    sequence,
    turns: turns.map((turn) => ({ ...turn, assistant_message: presentStoredAssistantMessage(turn.assistant_message) })),
    events: events.map((event) => ({ ...event, payload: JSON.parse(event.payload_json) })),
    references,
    artifacts: [],
  };
  const serialized = JSON.stringify(manifest);
  if (serialized.length > 5_000_000) throw new Error("SNAPSHOT_TOO_LARGE: Choose fewer turns to create a snapshot.");
  const id = randomUUID();
  const now = timestamp();
  db.prepare(`INSERT INTO thread_snapshots (id, thread_id, project_id, owner_id, sequence, manifest_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, thread.id, thread.project_id, localIdentity.userId, sequence, serialized, now);
  recordAuditEvent(db, { projectId: thread.project_id, action: "thread.snapshot_created", targetType: "thread", targetId: thread.id, metadata: { snapshotId: id, sequence } });
  return { id, thread_id: thread.id, project_id: thread.project_id, sequence, created_at: now, manifest };
}

function listThreadSnapshots(threadId) {
  const db = requireDatabase();
  return db.prepare("SELECT id, thread_id, project_id, owner_id, sequence, created_at FROM thread_snapshots WHERE thread_id = ? ORDER BY created_at DESC").all(threadId);
}

function getThreadSnapshot(id) {
  const db = requireDatabase();
  const row = db.prepare("SELECT * FROM thread_snapshots WHERE id = ?").get(id);
  if (!row) return null;
  try { return { ...row, manifest: JSON.parse(row.manifest_json) }; }
  catch { return null; }
}

function archiveResearchThread(id, archived = true) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT id, project_id, status FROM research_threads WHERE id = ?").get(id);
  if (!thread) throw new Error("Research thread not found.");
  if (thread.status === "running") throw new Error("Stop the running research turn before archiving this chat.");
  const now = timestamp();
  db.prepare("UPDATE research_threads SET archived_at = ?, updated_at = ? WHERE id = ?").run(archived ? now : null, now, id);
  if (thread.project_id) db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(now, thread.project_id);
  return getResearchThread(id);
}

function pinResearchThread(id, pinned = true) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT id, project_id FROM research_threads WHERE id = ?").get(id);
  if (!thread) throw new Error("Research thread not found.");
  db.prepare("UPDATE research_threads SET pinned = ?, updated_at = ? WHERE id = ?")
    .run(pinned ? 1 : 0, timestamp(), id);
  return getResearchThread(id);
}

/** Mark the session as seen without changing the conversation's updated time. */
function markResearchThreadViewed(id) {
  const db = requireDatabase();
  const row = db.prepare("SELECT id, workspace_id, last_viewed_at FROM research_threads WHERE id = ?").get(id);
  if (!row) throw new Error("Research thread not found.");
  const viewedAt = timestamp();
  db.prepare("UPDATE research_threads SET last_viewed_at = ?, unread_count = 0 WHERE id = ?").run(viewedAt, id);
  if (row.workspace_id) setWorkspaceLastSession(row.workspace_id, id);
  return { id, last_viewed_at: viewedAt, unread_count: 0 };
}

function deleteResearchThread(id) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT id, project_id, status FROM research_threads WHERE id = ?").get(id);
  if (!thread) throw new Error("Research thread not found.");
  if (thread.status === "running") throw new Error("Stop the running research turn before permanently deleting this chat.");

  db.exec("BEGIN");
  try {
    db.prepare(`
      DELETE FROM task_runs
      WHERE id IN (
        SELECT task_id FROM research_turns
        WHERE thread_id = ? AND task_id IS NOT NULL
      )
    `).run(id);
    db.prepare("DELETE FROM research_threads WHERE id = ?").run(id);
    if (thread.project_id) db.prepare("UPDATE research_projects SET updated_at = ? WHERE id = ?").run(timestamp(), thread.project_id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { deleted: true };
}

function deleteInternalPaperReviewThreads() {
  const db = requireDatabase();
  const rows = db.prepare(`
    SELECT DISTINCT research_threads.id
    FROM research_threads
    JOIN research_turns ON research_turns.thread_id = research_threads.id
    WHERE research_threads.archived_at IS NULL
      AND research_turns.mode = 'paper-review'
      AND (
        research_turns.user_message LIKE 'You are the % specialist in an evidence-first paper review of %'
        OR research_turns.user_message LIKE 'You are the Evidence Supervisor for a multi-agent review of %'
        OR research_turns.user_message LIKE 'You are revising the % report for % after an evidence audit.%'
        OR research_turns.user_message LIKE 'You are the Summary agent for an evidence-audited review of %'
      )
  `).all();
  const threadIds = rows.map((row) => row.id);
  for (const id of threadIds) deleteResearchThread(id);
  return { threadIds };
}

function listProjectThreadsForSync(projectId) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return [];
  return db.prepare("SELECT * FROM research_threads WHERE project_id = ? ORDER BY created_at ASC").all(projectId);
}

function listResearchThreadEvents(threadId) {
  const db = requireDatabase();
  return db.prepare(`
    SELECT e.id, e.turn_id, e.sequence, e.type, e.payload_json, e.created_at
    FROM research_events e
    JOIN research_turns t ON t.id = e.turn_id
    WHERE e.thread_id = ?
    ORDER BY t.created_at ASC, t.rowid ASC, e.sequence ASC
  `).all(threadId).map((event, index) => ({ ...event, ordinal: index + 1 }));
}

function listProjectComments(projectId, { resourceType = "", resourceId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return [];
  const conditions = ["project_id = ?"];
  const params = [projectId];
  if (resourceType) { conditions.push("resource_type = ?"); params.push(resourceType); }
  if (resourceId) { conditions.push("resource_id = ?"); params.push(resourceId); }
  return db.prepare(`SELECT * FROM comments WHERE ${conditions.join(" AND ")} ORDER BY created_at ASC`).all(...params);
}

function applyCloudThread(projectId, detail, { currentCloudUserId = "", localUserId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) throw new Error("You do not have access to this project.");
  const thread = detail.thread;
  if (!thread) throw new Error("Cloud thread is missing.");
  const ownerId = !thread.owner_id || thread.owner_id === currentCloudUserId ? localUserId : thread.owner_id;
  const now = timestamp();
  db.prepare(`
    INSERT INTO research_threads (id, project_id, owner_id, visibility, title, mode, status, context_summary, workspace_path, created_at, updated_at, archived_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET owner_id = excluded.owner_id, visibility = excluded.visibility, title = excluded.title,
      mode = excluded.mode, status = excluded.status, context_summary = excluded.context_summary,
      updated_at = excluded.updated_at, archived_at = excluded.archived_at
  `).run(
    thread.id, projectId, ownerId, thread.visibility === "private" ? "private" : "project",
    String(thread.title || "Research thread"), String(thread.mode || "free-chat"), String(thread.status || "idle"),
    String(thread.context_summary || ""), String(thread.created_at || now), String(thread.updated_at || now), thread.archived_at || null,
  );
  for (const turn of detail.turns || []) {
    db.prepare(`
      INSERT INTO research_turns (id, thread_id, task_id, mode, user_message, assistant_message, status, created_at, completed_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, user_message = excluded.user_message,
        assistant_message = excluded.assistant_message, status = excluded.status,
        completed_at = excluded.completed_at
    `).run(
      turn.id, thread.id, String(turn.mode || "free-chat"), String(turn.user_message || ""),
      String(turn.assistant_message || ""), String(turn.status || "completed"),
      String(turn.created_at || now), turn.completed_at || null,
    );
  }
  for (const event of detail.events || []) {
    db.prepare(`
      INSERT INTO research_events (id, thread_id, turn_id, sequence, type, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET sequence = excluded.sequence, type = excluded.type,
        payload_json = excluded.payload_json, created_at = excluded.created_at
    `).run(
      event.id, thread.id, event.turn_id, Number(event.sequence) || 1, String(event.type || "event"),
      typeof event.payload_json === "string" ? event.payload_json : JSON.stringify(event.payload_json || event.payload || {}),
      String(event.created_at || now),
    );
  }
  return db.prepare("SELECT * FROM research_threads WHERE id = ?").get(thread.id);
}

function applyCloudComment(projectId, comment, { currentCloudUserId = "", localUserId = "" } = {}) {
  const db = requireDatabase();
  if (!canAccessProject(projectId, "viewer")) return null;
  const authorId = comment.author_id === currentCloudUserId ? localUserId : String(comment.author_id || "");
  const now = timestamp();
  db.prepare(`
    INSERT INTO comments (id, project_id, resource_type, resource_id, parent_id, anchor_json, body, author_id, resolved_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET anchor_json = excluded.anchor_json, body = excluded.body,
      resolved_at = excluded.resolved_at, updated_at = excluded.updated_at
      WHERE excluded.updated_at >= comments.updated_at
  `).run(
    comment.id, projectId, String(comment.resource_type || "thread"), String(comment.resource_id || ""),
    comment.parent_id || null,
    typeof comment.anchor_json === "string" ? comment.anchor_json : JSON.stringify(comment.anchor_json || comment.anchor || {}),
    String(comment.body || ""), authorId, comment.resolved_at || null,
    String(comment.created_at || now), String(comment.updated_at || now),
  );
  return db.prepare("SELECT * FROM comments WHERE id = ?").get(comment.id);
}

function getResearchThread(id) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT * FROM research_threads WHERE id = ?").get(id);
  if (!thread) throw new Error("Research thread not found.");
  if (thread.project_id && !canAccessProject(thread.project_id, "viewer")) throw new Error("You do not have access to this research thread.");
  if (thread.visibility === "private" && thread.owner_id !== localIdentity.userId) throw new Error("This research thread is a private draft.");
  const turns = db.prepare(`
    SELECT id, thread_id, task_id, mode, user_message, assistant_message, status, created_at, completed_at
    FROM research_turns WHERE thread_id = ? ORDER BY created_at ASC, rowid ASC
  `).all(id).map((turn) => ({
    ...turn,
    assistant_message: presentStoredAssistantMessage(turn.assistant_message),
  }));
  const attachmentsByTurn = new Map();
  const attachmentRows = db.prepare(`SELECT a.turn_id, a.position, a.metadata_json FROM research_turn_attachments a
    JOIN research_turns t ON t.id = a.turn_id WHERE t.thread_id = ? ORDER BY a.position`).all(id);
  for (const row of attachmentRows) {
    try {
      const items = attachmentsByTurn.get(row.turn_id) || [];
      items.push({ ...JSON.parse(row.metadata_json), position: row.position, threadId: id });
      attachmentsByTurn.set(row.turn_id, items);
    } catch { /* Ignore invalid legacy attachment metadata. */ }
  }
  const sourcesByTurn = new Map();
  const sourceEvents = db.prepare(`
    SELECT turn_id, type, payload_json FROM research_events
    WHERE thread_id = ? AND type IN ('source_evidence', 'tool_result')
    ORDER BY CASE WHEN type = 'source_evidence' THEN 0 ELSE 1 END, created_at ASC, sequence ASC
  `).all(id);
  for (const event of sourceEvents) {
    try {
      const payload = JSON.parse(event.payload_json);
      if (event.type === "source_evidence") {
        if (payload.kind !== "read" || !payload.url) continue;
        const sources = sourcesByTurn.get(event.turn_id) || [];
        const previous = sources.find((item) => item.url === payload.url && item.endPage !== null && item.endPage + 1 === payload.page);
        if (previous) previous.endPage = payload.page;
        else if (!sources.some((item) => item.url === payload.url && item.startPage === (payload.page || null))) {
          sources.push({ url: payload.url, title: payload.title || new URL(payload.url).hostname,
            startPage: payload.page || null, endPage: payload.page || null,
            excerpt: payload.excerpt || "", query: payload.query || "", retrievedAt: payload.retrieved_at || "" });
        }
        sourcesByTurn.set(event.turn_id, sources);
        continue;
      }
      if (!["read_found_paper_pdf", "read_attached_paper_pdf", "open_web_page"].includes(payload.name)) continue;
      const result = JSON.parse(payload.content);
      const url = result.source_url || result.url;
      if (!url || !result.pages?.length && !result.text) continue;
      const sources = sourcesByTurn.get(event.turn_id) || [];
      if (sources.some((item) => item.url === url && item.retrievedAt)) continue;
      const source = {
        url,
        title: result.title || result.name || new URL(url).hostname,
        startPage: result.pages?.length ? result.start_page : null,
        endPage: result.pages?.length ? result.end_page : null,
      };
      if (!sources.some((item) => item.url === source.url && item.startPage === source.startPage && item.endPage === source.endPage)) {
        sources.push(source);
        sourcesByTurn.set(event.turn_id, sources);
      }
    } catch { /* Tool errors and older event formats do not contain source records. */ }
  }
  const events = db.prepare(`
    SELECT e.id, e.turn_id, e.sequence, e.type, e.payload_json, e.created_at
    FROM research_events e
    JOIN research_turns t ON t.id = e.turn_id
    WHERE e.thread_id = ?
    ORDER BY t.created_at ASC, t.rowid ASC, e.sequence ASC
  `).all(id).map((event, index) => {
    let payload;
    try {
      payload = JSON.parse(event.payload_json);
    } catch {
      payload = event.payload_json;
    }
    // `sequence` is scoped to a turn (every turn starts at 1). Journey,
    // Trajectory focus, summary coverage, and seen markers need one stable
    // order across the whole thread, so expose a thread-wide ordinal.
    return { id: event.id, turn_id: event.turn_id, sequence: event.sequence, ordinal: index + 1, type: event.type, payload, created_at: event.created_at };
  });
  // Older recovery records have the reason but no generated_notice field.
  // Match their exact fallback text below. New records also distinguish a
  // saved model answer that happens to contain the same text.
  const recoveryNoticeTurns = new Set(events.filter((event) => event.type === "run_recovered"
    && event.payload?.reason === "owning_process_exited" && event.payload.generated_notice !== false).map((event) => event.turn_id));
  const changeSets = db.prepare(`
    SELECT agent_actions.id, agent_actions.task_id, agent_actions.kind, agent_actions.payload_json,
      agent_actions.status, agent_actions.created_at, agent_actions.resolved_at, research_turns.id AS turn_id
    FROM agent_actions
    JOIN research_turns ON research_turns.task_id = agent_actions.task_id
    WHERE research_turns.thread_id = ? AND agent_actions.status = 'approved'
    ORDER BY agent_actions.created_at ASC
  `).all(id).flatMap((row) => {
    const action = hydrateAction(row);
    const changes = Array.isArray(action.payload.changes)
      ? action.payload.changes
      : action.payload.change ? [action.payload.change] : [];
    return changes.length ? [{
      id: action.id,
      actionId: action.id,
      taskId: action.task_id,
      threadId: id,
      turnId: row.turn_id,
      kind: action.kind,
      changes,
      createdAt: action.created_at,
    }] : [];
  });
  const pendingActions = db.prepare(`
    SELECT COUNT(*) AS count FROM agent_actions
    JOIN research_turns ON research_turns.task_id = agent_actions.task_id
    WHERE research_turns.thread_id = ? AND agent_actions.status = 'pending'
  `).get(id).count;
  return {
    ...thread,
    pending_actions: pendingActions,
    turn_count: turns.length,
    last_turn_at: turns.at(-1)?.created_at || thread.created_at,
    turns,
    changeSets,
    events,
    messages: turns.flatMap((turn) => {
      const items = [{ id: `${turn.id}:user`, turn_id: turn.id, role: "user", text: turn.user_message, attachments: attachmentsByTurn.get(turn.id) || [], created_at: turn.created_at }];
      if (turn.assistant_message) {
        const recoveryNotice = recoveryNoticeTurns.has(turn.id) && turn.assistant_message === RECOVERED_TURN_NOTICE;
        items.push({ id: `${turn.id}:assistant`, turn_id: turn.id, role: "assistant", text: turn.assistant_message, created_at: turn.completed_at || turn.created_at, sources: sourcesByTurn.get(turn.id) || [], ...(recoveryNotice ? { recoveryNotice } : {}) });
      }
      return items;
    }),
  };
}

function getResearchTurnImage(threadId, turnId, position) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT project_id, visibility, owner_id FROM research_threads WHERE id = ?").get(threadId);
  if (!thread) throw new Error("Research thread not found.");
  if (thread.project_id && !canAccessProject(thread.project_id, "viewer")) throw new Error("You do not have access to this research thread.");
  if (thread.visibility === "private" && thread.owner_id !== localIdentity.userId) throw new Error("This research thread is a private draft.");
  if (!Number.isInteger(position) || position < 0) throw new Error("Invalid attachment position.");
  const row = db.prepare(`SELECT a.image_data FROM research_turn_attachments a
    JOIN research_turns t ON t.id = a.turn_id WHERE t.thread_id = ? AND t.id = ? AND a.position = ?`).get(threadId, turnId, position);
  return row?.image_data || null;
}

function getResearchThreadIdForTask(taskId) {
  const db = requireDatabase();
  const turn = db.prepare(`
    SELECT thread_id FROM research_turns
    WHERE task_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(taskId);
  return turn?.thread_id || null;
}

function getResearchThreadContext(id) {
  const thread = getResearchThread(id);
  const checkpoint = thread.turns.findIndex((turn) => turn.id === thread.context_summary_through_turn_id);
  return {
    id: thread.id,
    title: thread.title,
    mode: thread.mode,
    context_summary: thread.context_summary,
    events: thread.events,
    turns: checkpoint >= 0 ? thread.turns.slice(checkpoint + 1) : thread.turns,
  };
}

function assertEditableIdleThread(id) {
  const thread = getResearchThread(id);
  if (!canAccessProject(thread.project_id, "editor")) throw new Error("You do not have permission to edit this conversation.");
  if (thread.status === "running" || thread.turns.some((turn) => turn.status === "running")) throw new Error("Stop the running turn before changing this conversation.");
  return thread;
}

// Copies get new IDs and no task bindings: historical approvals must never be
// executable from a fork. Source text and evidence events remain available.
function copyResearchThread(source, { title, visibility = source.visibility, turns = source.turns, forkId = null, parentId = null } = {}) {
  const db = requireDatabase();
  const copy = createResearchThread({
    prompt: source.title,
    title,
    mode: source.mode,
    projectId: source.project_id,
    workspacePath: source.workspace_path,
    workspaceId: source.workspace_id || null,
    visibility,
    forkId,
    parentId,
  });
  const turnIds = new Map();
  for (const turn of turns) {
    const id = randomUUID();
    turnIds.set(turn.id, id);
    db.prepare(`INSERT INTO research_turns (id, thread_id, task_id, mode, user_message, assistant_message, status, created_at, completed_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`).run(id, copy.id, turn.mode, turn.user_message, turn.assistant_message, turn.status, turn.created_at, turn.completed_at);
    db.prepare(`INSERT INTO research_turn_attachments (turn_id, position, metadata_json, image_data)
      SELECT ?, position, metadata_json, image_data FROM research_turn_attachments WHERE turn_id = ?`).run(id, turn.id);
  }
  for (const event of source.events || []) {
    const turnId = turnIds.get(event.turn_id);
    if (!turnId) continue;
    db.prepare(`INSERT INTO research_events (id, thread_id, turn_id, sequence, type, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), copy.id, turnId, event.sequence, event.type, JSON.stringify(event.payload), event.created_at);
  }
  db.prepare("UPDATE research_threads SET context_summary = ?, context_summary_through_turn_id = ?, harness = ? WHERE id = ?")
    .run(source.context_summary, turnIds.get(source.context_summary_through_turn_id) || null, turns.length ? source.harness : null, copy.id);
  return getResearchThread(copy.id);
}

function forkResearchThread(id, { side = false } = {}) {
  const source = assertEditableIdleThread(id);
  const db = requireDatabase();
  db.exec("BEGIN");
  try {
    const copy = copyResearchThread(source, { title: `${side ? "Side" : "Fork"}: ${source.title}`, forkId: source.id });
    recordAuditEvent(db, { projectId: source.project_id, action: "thread.forked", targetType: "thread", targetId: copy.id, metadata: { sourceThreadId: id, side } });
    db.exec("COMMIT");
    return copy;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

function undoResearchTurn(id) {
  const source = assertEditableIdleThread(id);
  const lastTurn = source.turns.at(-1);
  if (!lastTurn) throw new Error("There is no turn to undo.");
  const db = requireDatabase();
  db.exec("BEGIN");
  try {
    // A private archived copy makes every undo recoverable from Work > Archived.
    const backup = copyResearchThread(source, { title: `Before undo: ${source.title}`, visibility: "private" });
    db.prepare("UPDATE research_threads SET archived_at = ? WHERE id = ?").run(timestamp(), backup.id);
    if (lastTurn.task_id) db.prepare("UPDATE agent_actions SET status = 'rejected', resolved_at = ? WHERE task_id = ? AND status = 'pending'").run(timestamp(), lastTurn.task_id);
    db.prepare("DELETE FROM research_turns WHERE id = ? AND thread_id = ?").run(lastTurn.id, id);
    db.prepare("UPDATE research_threads SET status = 'idle', context_summary = '', context_summary_through_turn_id = NULL, updated_at = ? WHERE id = ?").run(timestamp(), id);
    recordAuditEvent(db, { projectId: source.project_id, action: "thread.turn_undone", targetType: "thread", targetId: id, metadata: { turnId: lastTurn.id, backupThreadId: backup.id } });
    db.exec("COMMIT");
    return { thread: getResearchThread(id), prompt: lastTurn.user_message, backupThreadId: backup.id };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

function compactResearchThread(id, summary, expectedTurnId) {
  const thread = assertEditableIdleThread(id);
  if (!expectedTurnId || thread.turns.at(-1)?.id !== expectedTurnId) throw new Error("This conversation changed during compaction. Please retry.");
  if (typeof summary !== "string" || !summary.trim() || summary.length > 32_000) throw new Error("The conversation summary must contain between 1 and 32000 characters.");
  requireDatabase().prepare("UPDATE research_threads SET context_summary = ?, context_summary_through_turn_id = ?, updated_at = ? WHERE id = ?")
    .run(summary.trim(), expectedTurnId, timestamp(), id);
  return getResearchThread(id);
}

function startResearchTurn({ threadId, taskId, prompt, mode, contextItems = [] }) {
  const db = requireDatabase();
  const thread = db.prepare("SELECT id FROM research_threads WHERE id = ?").get(threadId);
  if (!thread) throw new Error("Research thread not found.");
  const turn = {
    id: randomUUID(),
    thread_id: threadId,
    task_id: taskId,
    mode,
    user_message: prompt,
    assistant_message: "",
    status: "running",
    created_at: timestamp(),
    completed_at: null,
  };
  db.prepare(`
    INSERT INTO research_turns (id, thread_id, task_id, mode, user_message, assistant_message, status, created_at, completed_at)
    VALUES (?, ?, ?, ?, ?, '', 'running', ?, NULL)
  `).run(turn.id, turn.thread_id, turn.task_id, turn.mode, turn.user_message, turn.created_at);
  const insertAttachment = db.prepare("INSERT INTO research_turn_attachments (turn_id, position, metadata_json, image_data) VALUES (?, ?, ?, ?)");
  for (const [position, item] of contextItems.entries()) {
    const metadata = { type: item.type, name: item.name, path: item.path, detail: item.detail, size: item.image?.sizeBytes ?? item.size };
    insertAttachment.run(turn.id, position, JSON.stringify(metadata), item.type === "image" ? item.image?.dataUrl || null : null);
  }
  db.prepare("UPDATE research_threads SET mode = ?, status = 'running', updated_at = ? WHERE id = ?")
    .run(mode, turn.created_at, threadId);
  appendResearchEvent({ threadId, turnId: turn.id, type: "user_message", payload: { text: prompt, mode } });
  return turn;
}

function appendResearchEvent({ threadId, turnId, type, payload }) {
  const db = requireDatabase();
  const sequence = db.prepare("SELECT COALESCE(MAX(sequence), 0) + 1 AS value FROM research_events WHERE turn_id = ?").get(turnId).value;
  const event = { id: randomUUID(), thread_id: threadId, turn_id: turnId, sequence, type, payload, created_at: timestamp() };
  db.prepare(`
    INSERT INTO research_events (id, thread_id, turn_id, sequence, type, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(event.id, event.thread_id, event.turn_id, event.sequence, event.type, JSON.stringify(payload), event.created_at);
  return event;
}

function finishResearchTurn(id, { response, status = "completed" }) {
  const db = requireDatabase();
  const completedAt = timestamp();
  const turn = db.prepare("SELECT thread_id FROM research_turns WHERE id = ?").get(id);
  if (!turn) throw new Error("Research turn not found.");
  db.prepare("UPDATE research_turns SET assistant_message = ?, status = ?, completed_at = ? WHERE id = ?")
    .run(response, status, completedAt, id);
  const threadStatus = ["failed", "incomplete"].includes(status) ? "error" : "idle";
  db.prepare("UPDATE research_threads SET status = ?, updated_at = ? WHERE id = ?")
    .run(threadStatus, completedAt, turn.thread_id);
  appendResearchEvent({ threadId: turn.thread_id, turnId: id, type: "assistant_message", payload: { text: response, status } });
  return db.prepare("SELECT * FROM research_turns WHERE id = ?").get(id);
}

function updateResearchThreadSummary(id, summary) {
  const db = requireDatabase();
  db.prepare("UPDATE research_threads SET context_summary = ?, updated_at = ? WHERE id = ?")
    .run(String(summary || "").slice(0, 32_000), timestamp(), id);
  return getResearchThread(id);
}

function startTask({ prompt }) {
  const db = requireDatabase();
  const task = { id: randomUUID(), prompt, response: "", status: "running", created_at: timestamp() };
  db.prepare("INSERT INTO task_runs (id, prompt, response, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(task.id, task.prompt, task.response, task.status, task.created_at);
  return task;
}

function finishTask(id, { response, status = "completed" }) {
  const db = requireDatabase();
  db.prepare("UPDATE task_runs SET response = ?, status = ? WHERE id = ?").run(response, status, id);
  return db.prepare("SELECT id, prompt, response, status, created_at FROM task_runs WHERE id = ?").get(id);
}

function saveTask({ prompt, response, status = "completed" }) {
  const db = requireDatabase();
  const task = { id: randomUUID(), prompt, response, status, created_at: timestamp() };
  db.prepare("INSERT INTO task_runs (id, prompt, response, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(task.id, task.prompt, task.response, task.status, task.created_at);
  return task;
}

function createAction({ taskId, kind, payload }) {
  const db = requireDatabase();
  const action = { id: randomUUID(), task_id: taskId, kind, payload, status: "pending", created_at: timestamp(), resolved_at: null };
  db.prepare("INSERT INTO agent_actions (id, task_id, kind, payload_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(action.id, action.task_id, action.kind, JSON.stringify(action.payload), action.status, action.created_at);
  return action;
}

// Native IDs stay local: never included in chat export/sync/fork payloads.
function nativeAgentBindings(threadId) {
  const db = requireDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS native_agent_bindings (
    thread_id TEXT PRIMARY KEY REFERENCES research_threads(id) ON DELETE CASCADE,
    native_thread_id TEXT NOT NULL, workspace TEXT NOT NULL, model TEXT NOT NULL,
    last_turn_id TEXT
  ) STRICT`);
  if (!db.prepare("PRAGMA table_info(native_agent_bindings)").all().some(column => column.name === "backend")) {
    db.exec("ALTER TABLE native_agent_bindings ADD COLUMN backend TEXT NOT NULL DEFAULT 'codex'");
  }
  return {
    get: () => db.prepare("SELECT * FROM native_agent_bindings WHERE thread_id = ?").get(threadId),
    save: (binding) => db.prepare(`INSERT INTO native_agent_bindings
      (thread_id, native_thread_id, workspace, model, last_turn_id, backend) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET native_thread_id=excluded.native_thread_id,
      workspace=excluded.workspace, model=excluded.model, last_turn_id=excluded.last_turn_id, backend=excluded.backend`)
      .run(threadId, binding.native_thread_id, binding.workspace, binding.model, binding.last_turn_id, binding.backend || "codex"),
  };
}

function getAction(id) {
  const db = requireDatabase();
  const row = db.prepare("SELECT id, task_id, kind, payload_json, status, created_at, resolved_at FROM agent_actions WHERE id = ?").get(id);
  if (!row) throw new Error("The requested Agent action does not exist.");
  return hydrateAction(row);
}

function resolveAction(id, status) {
  const db = requireDatabase();
  db.prepare("UPDATE agent_actions SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
    .run(status, timestamp(), id);
  return getAction(id);
}

function updateActionPayload(id, patch) {
  const db = requireDatabase();
  const action = getAction(id);
  const payload = { ...action.payload, ...patch };
  db.prepare("UPDATE agent_actions SET payload_json = ? WHERE id = ?").run(JSON.stringify(payload), id);
  return getAction(id);
}

function approveAction(id) {
  const action = getAction(id);
  if (action.status !== "pending") throw new Error("Only pending Agent actions can be approved.");

  if (action.kind === "write") {
    applyApprovedWrite(action.payload, activeWorkspace());
  }
  return resolveAction(id, "approved");
}

function startCommand({ command, cwd }) {
  const db = requireDatabase();
  const run = { id: randomUUID(), command, cwd, status: "running", created_at: timestamp() };
  db.prepare("INSERT INTO command_runs (id, command, cwd, status, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(run.id, run.command, run.cwd, run.status, run.created_at);
  return run;
}

function appendCommandOutput(id, output) {
  const db = requireDatabase();
  db.prepare("UPDATE command_runs SET output = substr(output || ?, -?) WHERE id = ?")
    .run(output, OUTPUT_LIMIT, id);
}

function finishCommand(id, exitCode, status = "completed") {
  const db = requireDatabase();
  db.prepare("UPDATE command_runs SET status = ?, exit_code = ?, completed_at = ? WHERE id = ?")
    .run(status, exitCode, timestamp(), id);
}

function hydrateArtifact(row) {
  return {
    id: row.id,
    project_id: row.project_id || null,
    thread_id: row.thread_id,
    turn_id: row.turn_id || null,
    path: row.path,
    title: row.title,
    kind: row.kind,
    storage: row.storage === "remote" ? "remote" : "local",
    sha256: row.sha256 || "",
    size_bytes: Number(row.size_bytes) || 0,
    modified_at: row.modified_at,
    version: Number(row.version) || 1,
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
    seen: Boolean(row.seen),
  };
}

function normalizeArtifactPath(value) {
  const normalized = String(value || "").replaceAll("\\", "/").replace(/^\/+/, "").trim();
  if (!normalized || normalized.split("/").includes("..")) throw new Error("Artifact path must stay inside the workspace.");
  return normalized;
}

function listArtifacts(threadId) {
  const db = requireDatabase();
  if (!threadId) return [];
  return db.prepare(`
    SELECT id, project_id, thread_id, turn_id, path, title, kind, storage, sha256, size_bytes, modified_at, version, source, created_at, updated_at, seen
    FROM research_artifacts WHERE thread_id = ? ORDER BY updated_at DESC, created_at DESC
  `).all(threadId).map(hydrateArtifact);
}

function getArtifact(id) {
  const db = requireDatabase();
  const row = db.prepare(`
    SELECT id, project_id, thread_id, turn_id, path, title, kind, storage, sha256, size_bytes, modified_at, version, source, created_at, updated_at, seen
    FROM research_artifacts WHERE id = ?
  `).get(id);
  return row ? hydrateArtifact(row) : null;
}

function artifactSha256(thread, normalizedPath) {
  const root = String(thread.workspace_path || "").trim();
  if (!root) return "";
  const target = path.resolve(root, normalizedPath);
  const resolvedRoot = path.resolve(root);
  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) return "";
  try {
    if (!fs.statSync(target).isFile()) return "";
    return createHash("sha256").update(fs.readFileSync(target)).digest("hex");
  } catch {
    return "";
  }
}

function upsertArtifact({ threadId, turnId = null, path: artifactPath, title = "", kind = "other", sizeBytes = 0, modifiedAt = timestamp(), source = "agent", storage = "local", sha256 = "" } = {}) {
  const db = requireDatabase();
  if (!threadId) throw new Error("An artifact needs a research thread.");
  const thread = db.prepare("SELECT id, project_id, workspace_path FROM research_threads WHERE id = ?").get(threadId);
  if (!thread) throw new Error("Research thread not found.");
  const normalizedPath = normalizeArtifactPath(artifactPath);
  const now = timestamp();
  const artifactHash = String(sha256 || "").trim() || artifactSha256(thread, normalizedPath);
  const artifactStorage = storage === "remote" ? "remote" : "local";
  const existing = db.prepare("SELECT * FROM research_artifacts WHERE thread_id = ? AND path = ?").get(threadId, normalizedPath);
  const artifactTitle = String(title || existing?.title || normalizedPath.split("/").at(-1) || normalizedPath).trim();
  if (existing) {
    const version = Number(existing.version || 1) + 1;
    db.prepare(`
      UPDATE research_artifacts
      SET project_id = ?, turn_id = ?, title = ?, kind = ?, storage = ?, sha256 = ?, size_bytes = ?, modified_at = ?, version = ?, source = ?, updated_at = ?, seen = 0
      WHERE id = ?
    `).run(thread.project_id, turnId, artifactTitle, kind, artifactStorage, artifactHash, Number(sizeBytes) || 0, modifiedAt, version, source, now, existing.id);
    return getArtifact(existing.id);
  }
  const id = randomUUID();
  db.prepare(`
    INSERT INTO research_artifacts (id, project_id, thread_id, turn_id, path, title, kind, storage, sha256, size_bytes, modified_at, version, source, created_at, updated_at, seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0)
  `).run(id, thread.project_id, threadId, turnId, normalizedPath, artifactTitle, kind, artifactStorage, artifactHash, Number(sizeBytes) || 0, modifiedAt, source, now, now);
  return getArtifact(id);
}

function markArtifactsSeen(threadId) {
  const db = requireDatabase();
  if (!threadId) return { marked: 0 };
  const result = db.prepare("UPDATE research_artifacts SET seen = 1 WHERE thread_id = ? AND seen = 0").run(threadId);
  return { marked: Number(result.changes) || 0 };
}

function countUnseenArtifacts(threadId) {
  const db = requireDatabase();
  if (!threadId) return 0;
  const row = db.prepare("SELECT COUNT(*) AS count FROM research_artifacts WHERE thread_id = ? AND seen = 0").get(threadId);
  return Number(row?.count) || 0;
}

function deleteArtifact(id) {
  const db = requireDatabase();
  return { deleted: Number(db.prepare("DELETE FROM research_artifacts WHERE id = ?").run(id).changes) > 0 };
}

const REPRODUCTION_STATUSES = new Set([
  "draft", "planned", "queued", "provisioning", "running",
  "diagnosing", "checks-passed", "verified", "diverged", "blocked", "cancelled",
]);

const DEFAULT_REPRODUCTION_BUDGET = Object.freeze({ wallClockMin: 45, gpuHours: 2, maxFixAttempts: 5 });

function normalizeReproductionBudget(value) {
  const input = value && typeof value === "object" ? value : {};
  const bound = (raw, fallback, min, max) => {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
  };
  return {
    wallClockMin: bound(input.wallClockMin, DEFAULT_REPRODUCTION_BUDGET.wallClockMin, 1, 24 * 60),
    gpuHours: bound(input.gpuHours, DEFAULT_REPRODUCTION_BUDGET.gpuHours, 0, 24 * 30),
    maxFixAttempts: bound(input.maxFixAttempts, DEFAULT_REPRODUCTION_BUDGET.maxFixAttempts, 0, 10),
  };
}

function reproductionRow(row) {
  if (!row) return null;
  const parse = (value, fallback) => {
    if (!value) return fallback;
    try { return JSON.parse(value); } catch { return fallback; }
  };
  return {
    id: row.id,
    paper_id: row.paper_id || null,
    repo_url: row.repo_url || "",
    title: row.title,
    status: REPRODUCTION_STATUSES.has(row.status) ? row.status : "draft",
    source: parse(row.source_json, {}) || {},
    contract: parse(row.contract_json, null),
    budget: normalizeReproductionBudget(parse(row.budget_json, {})),
    error: row.error || "",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function createReproduction(input = {}) {
  const db = requireDatabase();
  const now = timestamp();
  const id = randomUUID();
  const paperId = typeof input.paperId === "string" && input.paperId ? input.paperId : null;
  const source = input.source && typeof input.source === "object" ? input.source : {};
  const paper = paperId ? db.prepare("SELECT title FROM papers WHERE id = ?").get(paperId) : null;
  const title = String(input.title || paper?.title || source.repo_url || "Untitled reproduction").slice(0, 300);
  const status = REPRODUCTION_STATUSES.has(input.status) ? input.status : "draft";
  db.prepare(`INSERT INTO reproductions
      (id, paper_id, repo_url, title, status, source_json, contract_json, budget_json, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, '', ?, ?)`).run(
    id, paperId, String(input.repoUrl || "").slice(0, 2_000), title, status,
    JSON.stringify(source), JSON.stringify(normalizeReproductionBudget(input.budget)), now, now,
  );
  return getReproduction(id);
}

function getReproduction(id) {
  const db = requireDatabase();
  return reproductionRow(db.prepare("SELECT * FROM reproductions WHERE id = ?").get(String(id || "")));
}

function listReproductions(limit = 100) {
  const db = requireDatabase();
  const bound = Math.min(500, Math.max(1, Math.trunc(Number(limit) || 100)));
  return db.prepare("SELECT * FROM reproductions ORDER BY updated_at DESC LIMIT ?").all(bound).map(reproductionRow);
}

function updateReproduction(id, patch = {}) {
  const db = requireDatabase();
  const current = getReproduction(id);
  if (!current) throw new Error("That reproduction does not exist.");
  const next = {
    title: typeof patch.title === "string" && patch.title.trim() ? patch.title.trim().slice(0, 300) : current.title,
    status: REPRODUCTION_STATUSES.has(patch.status) ? patch.status : current.status,
    repoUrl: typeof patch.repoUrl === "string" ? patch.repoUrl.slice(0, 2_000) : current.repo_url,
    source: patch.source && typeof patch.source === "object" ? patch.source : current.source,
    contract: "contract" in patch ? patch.contract : current.contract,
    budget: "budget" in patch ? normalizeReproductionBudget(patch.budget) : current.budget,
    error: typeof patch.error === "string" ? patch.error.slice(0, 4_000) : current.error,
  };
  db.prepare(`UPDATE reproductions
      SET title = ?, status = ?, repo_url = ?, source_json = ?, contract_json = ?, budget_json = ?, error = ?, updated_at = ?
      WHERE id = ?`).run(
    next.title, next.status, next.repoUrl, JSON.stringify(next.source),
    next.contract ? JSON.stringify(next.contract) : null, JSON.stringify(next.budget), next.error, timestamp(), String(id),
  );
  return getReproduction(id);
}

function deleteReproduction(id) {
  const db = requireDatabase();
  db.prepare("DELETE FROM reproductions WHERE id = ?").run(String(id || ""));
  return true;
}

const REPRODUCTION_RUN_STATUSES = new Set([
  "running", "verified", "failed", "blocked", "manual", "stopped", "timeout", "interrupted",
]);

function reproductionRunRow(row) {
  if (!row) return null;
  let steps = [];
  try { steps = JSON.parse(row.steps_json || "[]"); } catch { steps = []; }
  return {
    id: row.id,
    reproduction_id: row.reproduction_id,
    status: REPRODUCTION_RUN_STATUSES.has(row.status) ? row.status : "running",
    backend: row.backend || "",
    image: row.image || "",
    steps: Array.isArray(steps) ? steps : [],
    log: row.log || "",
    error: row.error || "",
    started_at: row.started_at,
    finished_at: row.finished_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function createReproductionRun(input = {}) {
  const db = requireDatabase();
  if (!getReproduction(input.reproductionId)) throw new Error("That reproduction does not exist.");
  const now = timestamp();
  const id = randomUUID();
  db.prepare(`INSERT INTO reproduction_runs
      (id, reproduction_id, status, backend, image, steps_json, log, error, started_at, finished_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, '[]', '', '', ?, NULL, ?, ?)`).run(
    id,
    String(input.reproductionId),
    REPRODUCTION_RUN_STATUSES.has(input.status) ? input.status : "running",
    String(input.backend || "").slice(0, 80),
    String(input.image || "").slice(0, 200),
    input.startedAt || now,
    now,
    now,
  );
  return getReproductionRun(id);
}

function getReproductionRun(id) {
  const db = requireDatabase();
  return reproductionRunRow(db.prepare("SELECT * FROM reproduction_runs WHERE id = ?").get(String(id || "")));
}

function updateReproductionRun(id, patch = {}) {
  const db = requireDatabase();
  const current = getReproductionRun(id);
  if (!current) throw new Error("That run does not exist.");
  const steps = Array.isArray(patch.steps) ? patch.steps : current.steps;
  db.prepare(`UPDATE reproduction_runs
      SET status = ?, steps_json = ?, log = ?, error = ?, finished_at = ?, backend = ?, image = ?, updated_at = ?
      WHERE id = ?`).run(
    REPRODUCTION_RUN_STATUSES.has(patch.status) ? patch.status : current.status,
    JSON.stringify(steps),
    typeof patch.log === "string" ? patch.log : current.log,
    typeof patch.error === "string" ? patch.error.slice(0, 4_000) : current.error,
    patch.finishedAt === null ? null : patch.finishedAt || current.finished_at,
    typeof patch.backend === "string" && patch.backend ? patch.backend.slice(0, 80) : current.backend,
    typeof patch.image === "string" && patch.image ? patch.image.slice(0, 200) : current.image,
    timestamp(),
    String(id),
  );
  return getReproductionRun(id);
}

function getLatestReproductionRun(reproductionId) {
  const db = requireDatabase();
  return reproductionRunRow(db.prepare("SELECT * FROM reproduction_runs WHERE reproduction_id = ? ORDER BY created_at DESC LIMIT 1").get(String(reproductionId || "")));
}

function listReproductionRuns(reproductionId, limit = 20) {
  const db = requireDatabase();
  const bound = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 20)));
  return db.prepare("SELECT * FROM reproduction_runs WHERE reproduction_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(String(reproductionId || ""), bound)
    .map(reproductionRunRow);
}

function reproductionAttemptRow(row) {
  if (!row) return null;
  let fix = null;
  try { fix = row.fix_json ? JSON.parse(row.fix_json) : null; } catch { fix = null; }
  return {
    id: row.id,
    reproduction_id: row.reproduction_id,
    run_id: row.run_id,
    attempt_no: Number(row.attempt_no) || 1,
    step_id: row.step_id,
    class: row.class,
    confidence: row.confidence || "",
    evidence: row.evidence || "",
    cause: row.cause || "",
    fix,
    status: row.status,
    created_at: row.created_at,
  };
}

function createReproductionAttempt(input = {}) {
  const db = requireDatabase();
  const id = randomUUID();
  const now = timestamp();
  const next = db.prepare("SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next FROM reproduction_attempts WHERE run_id = ?")
    .get(String(input.runId || ""));
  db.prepare(`INSERT INTO reproduction_attempts
      (id, reproduction_id, run_id, attempt_no, step_id, class, confidence, evidence, cause, fix_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    String(input.reproductionId || ""),
    String(input.runId || ""),
    Math.trunc(Number(input.attemptNo) || Number(next?.next) || 1),
    String(input.stepId || "").slice(0, 80),
    String(input.class || "unknown").slice(0, 60),
    String(input.confidence || "").slice(0, 20),
    String(input.evidence || "").slice(0, 400),
    String(input.cause || "").slice(0, 600),
    input.fix ? JSON.stringify(input.fix) : null,
    String(input.status || "proposed").slice(0, 30),
    now,
  );
  return reproductionAttemptRow(db.prepare("SELECT * FROM reproduction_attempts WHERE id = ?").get(id));
}

function updateReproductionAttempt(id, patch = {}) {
  const db = requireDatabase();
  const current = reproductionAttemptRow(db.prepare("SELECT * FROM reproduction_attempts WHERE id = ?").get(String(id || "")));
  if (!current) throw new Error("That diagnosis does not exist.");
  db.prepare("UPDATE reproduction_attempts SET status = ?, cause = ? WHERE id = ?").run(
    typeof patch.status === "string" && patch.status ? patch.status.slice(0, 30) : current.status,
    typeof patch.cause === "string" && patch.cause ? patch.cause.slice(0, 600) : current.cause,
    String(id),
  );
  return reproductionAttemptRow(db.prepare("SELECT * FROM reproduction_attempts WHERE id = ?").get(String(id)));
}

function listReproductionAttempts(runId) {
  const db = requireDatabase();
  return db.prepare("SELECT * FROM reproduction_attempts WHERE run_id = ? ORDER BY attempt_no ASC")
    .all(String(runId || ""))
    .map(reproductionAttemptRow);
}

module.exports = {
  researchAppReadScope,
  searchResearchAppLibrary,
  readResearchAppLibrary,
  createWorkspaceStore,
  currentStore,
  captureStore,
  closeAllWorkspaces,
  runtimeThreadId,
  withResearchGraphTransaction,
  getPaperBibliography,
  setPaperBibliography,
  repairLibraryPaperMetadata,
  nativeAgentBindings,
  createResearchNode,
  getResearchNode,
  getResearchNodeBySourceRun,
  listResearchGraph,
  listResearchEdges,
  findResearchEdge,
  getResearchNodeHistory,
  reviseResearchNode,
  linkResearchNodes,
  archiveResearchNode,
  restoreResearchNode,
  setResearchNodeStatus,
  createExperimentRun,
  listExperimentActivities,
  recordExperimentActivity,
  addExperimentEvidence,
  getExperimentWorkspace,
  experimentWorkspaceBase,
  createExperimentWorkspace,
  getExperimentRun,
  listExperimentRuns,
  updateExperimentRun,
  bindResearchThreadHarness,
  compactResearchThread,
  forkResearchThread,
  undoResearchTurn,
  addPaper: addLibraryPaper,
  createComment,
  deleteComment,
  listComments,
  setCommentResolved,
  listAuditEvents,
  recordAuditEvent,
  addProjectMember,
  removeProjectMember,
  updateProjectMemberRole,
  canAccessProject,
  listProjectMembers,
  projectRoleForUser,
  setLocalIdentity,
  createReproduction,
  createReproductionAttempt,
  createReproductionRun,
  getLatestReproductionRun,
  getReproductionRun,
  listReproductionAttempts,
  listReproductionRuns,
  updateReproductionAttempt,
  updateReproductionRun,
  listLibraryProjects,
  deleteReproduction,
  getReproduction,
  listReproductions,
  updateReproduction,
  countUnseenArtifacts,
  deleteArtifact,
  getArtifact,
  listArtifacts,
  markArtifactsSeen,
  upsertArtifact,
  appendCommandOutput,
  appendResearchEvent,
  approveAction,
  createLibrary,
  createAction,
  createResearchProject,
  refreshProjectGitState,
  refreshWorkspaceGitStates,
  createProjectWorkspace,
  hasPendingWorkspaceMutations,
  defaultProjectWorkspace,
  deleteProjectWorkspace,
  getProjectWorkspace,
  listProjectWorkspaces,
  markResearchThreadViewed,
  pinResearchThread,
  renameProjectWorkspace,
  setWorkspaceLastSession,
  suggestProjectWorkspaceName,
  getResearchProject,
  linkResearchProjectToCloud,
  importCloudProject,
  syncProjectMembersFromCloud,
  linkLibraryToCloud,
  importCloudLibrary,
  linkPaperToCloud,
  syncPaperFromCloud,
  applyCloudPaperState,
  listPaperHighlights,
  getOwnPaperReview,
  getOwnPaperPresentation,
  upsertCloudHighlight,
  upsertCloudReview,
  upsertCloudPresentation,
  listProjectThreadsForSync,
  listResearchThreadEvents,
  listProjectComments,
  applyCloudThread,
  applyCloudComment,
  renameResearchProject,
  setResearchProjectWorkspace,
  createResearchThread,
  deleteLibrary,
  deleteInternalPaperReviewThreads,
  finishCommand,
  finishResearchTurn,
  finishTask,
  findPaperPassages,
  createPaperHighlight,
  deletePaperHighlight,
  getDailyFeedCache,
  getPaper,
  getPaperChatThread,
  getPaperReader,
  getPaperReview,
  getPaperPresentation,
  getAction,
  getResearchThread,
  getResearchThreadIdForTask,
  getResearchTurnImage,
  getResearchThreadContext,
  getSnapshot,
  archiveResearchProject,
  deleteResearchProject,
  archiveResearchThread,
  deleteResearchThread,
  listLibraries,
  listPapers,
  listResearchProjects,
  listResearchThreads,
  openWorkspace,
  removePaper,
  resolveAction,
  replacePaperReaderAsset,
  saveTask,
  savePaperReview,
  savePaperPresentation,
  setPaperReaderFailed,
  createThreadSnapshot,
  listThreadSnapshotTurns,
  getThreadSnapshot,
  listThreadSnapshots,
  setPaperChatThread,
  setResearchThreadVisibility,
  setDailyFeedCache,
  startCommand,
  startResearchTurn,
  startTask,
  updateLibrary,
  updatePaper,
  updateActionPayload,
  updateResearchThreadSummary,
};
