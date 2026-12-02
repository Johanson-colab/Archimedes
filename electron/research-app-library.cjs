// Read projections only: no reader preparation, indexing, cleanup or chat mutation.
function libraryAccess(db, { projectId, userId }) {
  const membership = `EXISTS (SELECT 1 FROM library_papers lp JOIN libraries l ON l.id = lp.library_id WHERE lp.paper_id = p.id AND l.project_id = ?)`;
  const literal = value => `%${value.replace(/[\\%_]/g, c => '\\' + c)}%`;
  function search({ query = '', kind = 'all', offset = 0, limit = 10 }) {
    const pattern = literal(query);
    const resources = kind === 'conversation' ? [] : db.prepare(`SELECT p.id, p.title, p.abstract, p.updated_at
      FROM papers p WHERE ${membership} AND (? = '' OR p.title LIKE ? ESCAPE '\\' OR p.abstract LIKE ? ESCAPE '\\'
      OR p.notes LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM paper_user_state u WHERE u.paper_id = p.id AND u.user_id = ? AND u.notes LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM paper_reader_pages r WHERE r.paper_id = p.id AND r.text LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM paper_highlights h WHERE h.paper_id = p.id AND h.project_id = ? AND (h.visibility = 'project' OR h.author_id = ?) AND (h.quote LIKE ? ESCAPE '\\' OR h.note LIKE ? ESCAPE '\\')))
      ORDER BY p.updated_at DESC, p.id LIMIT ? OFFSET ?`).all(projectId, query, pattern, pattern, pattern, userId, pattern, pattern, projectId, userId, pattern, pattern, offset + limit + 1, 0)
      .map(p => ({ resource_id: `paper:${p.id}`, kind: 'resource', title: p.title.slice(0, 500), excerpt: p.abstract.slice(0, 300), updated_at: p.updated_at }));
    const conversations = kind === 'resource' ? [] : db.prepare(`SELECT p.id, p.title, t.updated_at FROM papers p
      JOIN paper_chat_threads c ON c.paper_id = p.id AND c.project_id = ?
      JOIN research_threads t ON t.id = c.thread_id AND t.project_id = c.project_id
      WHERE ${membership} AND (t.visibility != 'private' OR t.owner_id = ?)
      AND (? = '' OR p.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM research_turns r WHERE r.thread_id = t.id AND (r.user_message LIKE ? ESCAPE '\\' OR r.assistant_message LIKE ? ESCAPE '\\')))
      ORDER BY t.updated_at DESC, p.id LIMIT ?`).all(projectId, projectId, userId, query, pattern, pattern, pattern, offset + limit + 1)
      .map(p => ({ resource_id: `chat:${p.id}`, kind: 'conversation', title: `Paper discussion: ${p.title.slice(0, 500)}`, excerpt: 'Saved user/assistant conversation; read before quoting.', updated_at: p.updated_at }));
    const all = [...resources, ...conversations].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.resource_id.localeCompare(b.resource_id));
    return { items: all.slice(offset, offset + limit), next_offset: all.length > offset + limit ? offset + limit : null };
  }
  function read(resourceId, part = 0) {
    const match = /^(paper|chat):([^:]{1,200})$/.exec(resourceId);
    if (!match) throw new Error('Unknown Library resource.');
    const paper = db.prepare(`SELECT p.* FROM papers p WHERE p.id = ? AND ${membership}`).get(match[2], projectId);
    if (!paper) throw new Error('This paper is not in the current project Library.');
    const source = { app_id: 'library', resource_id: resourceId, paper_id: paper.id, title: paper.title.slice(0, 500), url: (paper.url || '').slice(0, 4000), updated_at: paper.updated_at };
    if (match[1] === 'chat') {
      const thread = db.prepare(`SELECT t.id FROM paper_chat_threads c JOIN research_threads t ON t.id = c.thread_id
        WHERE c.paper_id = ? AND c.project_id = ? AND t.project_id = ? AND (t.visibility != 'private' OR t.owner_id = ?)`).get(paper.id, projectId, projectId, userId);
      if (!thread) throw new Error('No accessible saved paper conversation.');
      const count = db.prepare('SELECT COUNT(*) AS n FROM research_turns WHERE thread_id = ?').get(thread.id).n;
      const index = Math.max(1, part);
      const row = db.prepare(`SELECT id, user_message, assistant_message, status, created_at FROM research_turns WHERE thread_id = ? ORDER BY created_at, rowid LIMIT 1 OFFSET ?`).get(thread.id, index - 1);
      if (!row) throw new Error('Conversation part is unavailable.');
      return { source: { ...source, thread_id: thread.id, turn_id: row.id }, kind: 'conversation', part: index, total_parts: count, next_part: index < count ? index + 1 : null, content: JSON.stringify(row), note: 'Conversation statements are reported claims, not verified experiment evidence.' };
    }
    const totalPages = db.prepare('SELECT MAX(page_number) AS n FROM paper_reader_pages WHERE paper_id = ?').get(paper.id).n || 0;
    if (part > 0) {
      const page = db.prepare('SELECT text FROM paper_reader_pages WHERE paper_id = ? AND page_number = ?').get(paper.id, part);
      if (!page) throw new Error('This page has no saved indexed text. Attach/read the original PDF instead.');
      return { source: { ...source, page: part }, kind: 'resource', part, total_parts: totalPages, next_part: part < totalPages ? part + 1 : null, content: page.text, note: 'Saved indexed PDF text; figures are not included.' };
    }
    const notes = db.prepare('SELECT notes FROM paper_user_state WHERE paper_id = ? AND user_id = ?').get(paper.id, userId)?.notes ?? paper.notes;
    const highlights = db.prepare(`SELECT page_number, quote, note FROM paper_highlights WHERE paper_id = ? AND project_id = ? AND (visibility = 'project' OR author_id = ?) ORDER BY page_number, created_at LIMIT 200`).all(paper.id, projectId, userId);
    return { source, kind: 'resource', part: 0, total_parts: totalPages, next_part: totalPages ? 1 : null,
      content: JSON.stringify({ title: paper.title, authors: paper.authors_json, abstract: paper.abstract, notes, highlights }),
      note: 'Metadata, notes and up to 200 visible highlights. Use part=1..total_parts for saved PDF pages; no full-text claim when no pages are indexed.' };
  }
  return { search, read };
}
module.exports = { libraryAccess };
