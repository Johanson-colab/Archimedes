use rusqlite::{Connection, OpenFlags, params};
use std::path::Path;

/// Both page methods return up to one extra item to indicate a following page.
pub const PAGE_SIZE: usize = 50;

pub struct Store {
    db: Connection,
    user_id: String,
}

#[derive(Debug, Clone)]
pub struct Workspace {
    pub id: String,
    pub project: String,
    pub project_id: String,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub pinned: bool,
    pub updated_at: String,
    pub turns: i64,
}

#[derive(Debug, Clone)]
pub struct Turn {
    pub user: String,
    pub assistant: String,
}

const WORKSPACES: &str = "
    SELECT w.id, coalesce(p.name, ''), coalesce(w.name, ''), p.id
    FROM project_workspaces w
    JOIN research_projects p ON p.id = w.project_id
    JOIN project_members m ON m.project_id = p.id
    WHERE m.user_id = ?1
    ORDER BY p.name COLLATE NOCASE, p.id,
             CASE w.kind WHEN 'shared' THEN 0 WHEN 'sandbox' THEN 1 ELSE 2 END,
             w.created_at, w.id";

// A thread ID alone is never sufficient to read its messages. A workspace
// reference must also belong to the thread's project.
const VISIBLE_THREADS: &str = "
    FROM research_threads t
    JOIN project_workspaces w ON w.id = t.workspace_id AND w.project_id = t.project_id
    JOIN project_members m ON m.project_id = t.project_id
    WHERE m.user_id = ?1
      AND (t.visibility = 'project' OR (t.visibility = 'private' AND t.owner_id = ?1))
      AND coalesce(t.kind, 'research') = 'research'
      AND NOT EXISTS (SELECT 1 FROM paper_chat_threads WHERE thread_id = t.id)";

const TURNS: &str = "
    SELECT coalesce(user_message, ''), coalesce(assistant_message, '')
    FROM research_turns WHERE thread_id = ?1
    ORDER BY created_at, rowid LIMIT ?2 OFFSET ?3";

// Keep turn aggregation off the sort/search path. Each lookup uses the
// existing research_turns(thread_id, created_at) index for one displayed session.
const PAGE_COUNTS: &str = "
    SELECT (SELECT count(*) FROM research_turns WHERE thread_id = page.value)
    FROM json_each(?1) page ORDER BY page.key";

fn session_query() -> String {
    format!(
        "SELECT t.id, coalesce(t.title, ''), coalesce(t.pinned, 0), coalesce(t.updated_at, '')
         {VISIBLE_THREADS}
           AND t.workspace_id = ?2 AND (t.archived_at IS NOT NULL) = ?3
         ORDER BY t.pinned DESC, t.updated_at DESC, t.id"
    )
}

fn db_error(error: rusqlite::Error) -> String {
    format!("Cannot read the Archimedes workspace. {error}")
}

impl Store {
    pub fn open(root: &Path, user_id: &str) -> Result<Self, String> {
        let user_id = user_id.trim();
        if user_id.is_empty() {
            return Err("Choose a local identity before opening a workspace.".into());
        }
        let path = root.join(".archimedes").join("archimedes.db");
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(db_error)?;
        if !db.is_readonly("main").map_err(db_error)? {
            return Err("The workspace must be opened read-only.".into());
        }
        Self::reader(db, user_id)
    }

    pub fn demo() -> Result<Self, String> {
        let db = Connection::open_in_memory().map_err(db_error)?;
        db.execute_batch(include_str!("demo.sql"))
            .map_err(db_error)?;
        Self::reader(db, "local-user")
    }

    fn reader(db: Connection, user_id: &str) -> Result<Self, String> {
        db.pragma_update(None, "query_only", true)
            .map_err(db_error)?;
        // Reject incompatible databases up front. Opening a reader never migrates a workspace.
        for sql in [WORKSPACES, &session_query(), TURNS, PAGE_COUNTS] {
            db.prepare(sql).map_err(db_error)?;
        }
        Ok(Self {
            db,
            user_id: user_id.to_owned(),
        })
    }

    pub fn workspaces(&self) -> Result<Vec<Workspace>, String> {
        let mut stmt = self.db.prepare(WORKSPACES).map_err(db_error)?;
        stmt.query_map([&self.user_id], |row| {
            Ok(Workspace {
                id: row.get(0)?,
                project: row.get(1)?,
                project_id: row.get(3)?,
                name: row.get(2)?,
            })
        })
        .map_err(db_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_error)
    }

    pub fn sessions(
        &self,
        workspace_id: &str,
        archived: bool,
        query: &str,
        offset: usize,
    ) -> Result<Vec<Session>, String> {
        let tx = self.db.unchecked_transaction().map_err(db_error)?;
        let mut page = self.matching_page(&tx, workspace_id, archived, query, offset)?;
        if !page.is_empty() {
            let ids = page.iter().map(|session| &session.id).collect::<Vec<_>>();
            let ids = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
            let mut stmt = tx.prepare(PAGE_COUNTS).map_err(db_error)?;
            let counts = stmt.query_map([ids], |r| r.get(0)).map_err(db_error)?;
            for (session, count) in page.iter_mut().zip(counts) {
                session.turns = count.map_err(db_error)?;
            }
        }
        tx.commit().map_err(db_error)?;
        Ok(page)
    }

    fn matching_page(
        &self,
        db: &Connection,
        workspace_id: &str,
        archived: bool,
        query: &str,
        offset: usize,
    ) -> Result<Vec<Session>, String> {
        // SQLite's built-in lower() only handles ASCII. Match Unicode titles literally
        // before paginating, including titles older than the desktop's recent-session list.
        let terms: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
        let mut stmt = db.prepare(&session_query()).map_err(db_error)?;
        let mut rows = stmt
            .query(params![self.user_id, workspace_id, archived])
            .map_err(db_error)?;
        let mut page = Vec::new();
        let mut skip = offset;
        while let Some(row) = rows.next().map_err(db_error)? {
            let title: String = row.get(1).map_err(db_error)?;
            if !terms.is_empty() {
                let normalized = title.to_lowercase();
                if !terms.iter().all(|word| normalized.contains(word)) {
                    continue;
                }
            }
            if skip > 0 {
                skip -= 1;
                continue;
            }
            page.push(Session {
                id: row.get(0).map_err(db_error)?,
                title,
                pinned: row.get(2).map_err(db_error)?,
                updated_at: row.get(3).map_err(db_error)?,
                turns: 0,
            });
            if page.len() > PAGE_SIZE {
                break;
            }
        }
        Ok(page)
    }

    pub fn turns(&self, thread_id: &str, offset: usize) -> Result<Vec<Turn>, String> {
        // Read authorization and messages from one snapshot, even during a membership change.
        let tx = self.db.unchecked_transaction().map_err(db_error)?;
        let visible: bool = tx
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 {VISIBLE_THREADS} AND t.id = ?2)"),
                params![self.user_id, thread_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !visible {
            return Err("This session is unavailable.".into());
        }
        let offset = i64::try_from(offset).map_err(|_| "Invalid conversation offset.")?;
        let result = tx.prepare(TURNS).map_err(db_error)?
            .query_map(params![thread_id, (PAGE_SIZE + 1) as i64, offset], |row| {
                let mut assistant: String = row.get(1)?;
                // Match the desktop's handling of historical unexecuted tool protocols.
                if assistant.trim_start().starts_with("<｜｜DSML｜｜") {
                    assistant = "This earlier turn returned an internal tool-call protocol before its tools could run. Retry the request or continue in this chat.".into();
                }
                Ok(Turn { user: row.get(0)?, assistant })
            })
            .map_err(db_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(result)
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
