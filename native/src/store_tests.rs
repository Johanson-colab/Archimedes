use super::*;

#[test]
fn demo_shows_a_bilingual_conversation() {
    let store = Store::demo().unwrap();
    let spaces = store.workspaces().unwrap();
    assert_eq!(spaces.len(), 2);
    let sessions = store
        .sessions(&spaces[0].id, false, "RELIABILITY   evaluation", 0)
        .unwrap();
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].pinned);
    assert_eq!(sessions[0].turns, 2);
    let turns = store.turns(&sessions[0].id, 0).unwrap();
    assert!(turns[0].assistant.contains("\n\n"));
    assert!(turns[1].user.contains("评分器"));
}

fn fixture() -> (tempfile::TempDir, Connection) {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join(".archimedes");
    std::fs::create_dir(&dir).unwrap();
    let db = Connection::open(dir.join("archimedes.db")).unwrap();
    db.execute_batch(include_str!("demo.sql")).unwrap();
    (root, db)
}

#[test]
fn reads_a_closed_wal_database_without_writing_or_migrating_it() {
    let (root, db) = fixture();
    db.execute_batch("PRAGMA journal_mode=WAL;").unwrap();
    drop(db);
    let path = root.path().join(".archimedes/archimedes.db");
    let before = std::fs::read(&path).unwrap();
    let store = Store::open(root.path(), " local-user ").unwrap();
    assert!(store.db.is_readonly("main").unwrap());
    assert_eq!(store.workspaces().unwrap().len(), 2);
    assert!(
        store
            .db
            .execute("DELETE FROM research_threads", [])
            .is_err()
    );
    drop(store);
    assert_eq!(before, std::fs::read(&path).unwrap());
}

#[test]
fn membership_and_private_drafts_apply_to_listing_and_direct_reads() {
    let (root, db) = fixture();
    db.execute_batch("
        PRAGMA journal_mode=WAL;
        INSERT INTO project_members VALUES ('research', 'peer', 'viewer');
        INSERT INTO research_projects VALUES ('private', 'Another project');
        INSERT INTO project_workspaces VALUES ('other', 'private', 'Other', 'shared', '2026');
        INSERT INTO research_threads VALUES
            ('other-id','private','other','peer','private','research','Non-member',0,'2026',NULL),
            ('cross','research','other','peer','project','research','Wrong workspace',0,'2026',NULL),
            ('kind','research','main','peer','project','paper','Paper',0,'2026',NULL),
            ('linked','research','main','peer','project','research','Linked',0,'2026',NULL);
        INSERT INTO paper_chat_threads VALUES ('linked');
        INSERT INTO research_turns VALUES ('secret','other-id','hidden','hidden','2026');
    ").unwrap();

    let peer = Store::open(root.path(), "peer").unwrap();
    assert_eq!(peer.workspaces().unwrap().len(), 2);
    assert!(peer.sessions("other", false, "", 0).unwrap().is_empty());
    let sessions = peer.sessions("main", false, "", 0).unwrap();
    assert_eq!(
        sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        ["evaluation", "sampling"]
    );
    assert_eq!(peer.sessions("main", true, "", 0).unwrap()[0].id, "pilot");
    assert_eq!(peer.sessions("reading", false, "", 0).unwrap().len(), 2);
    for id in ["other-id", "cross", "kind", "linked", "metrics", "missing"] {
        assert_eq!(
            peer.turns(id, 0).unwrap_err(),
            "This session is unavailable."
        );
    }
    let owner = Store::open(root.path(), "local-user").unwrap();
    assert_eq!(owner.turns("metrics", 0).unwrap().len(), 1);
    assert_eq!(peer.turns("evaluation", 0).unwrap().len(), 2);
    db.execute("DELETE FROM project_members WHERE user_id = 'peer'", [])
        .unwrap();
    assert!(peer.workspaces().unwrap().is_empty());
    assert!(peer.turns("evaluation", 0).is_err());
}

#[test]
fn search_precedes_pagination_and_matches_literal_unicode_terms() {
    let (root, db) = fixture();
    db.execute_batch(
        "
        WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<150)
        INSERT INTO research_threads
        SELECT printf('thread-%03d',n),'research','main','local-user','project','research',
               printf('Nº %03d – Étude 100%%_结果',n),0,'2030',NULL FROM nums;
        INSERT INTO research_turns VALUES
            ('extra1','thread-051','first','','2026'),
            ('extra2','thread-150','first','','2026'),
            ('extra3','thread-150','second','','2026');
    ",
    )
    .unwrap();
    let store = Store::open(root.path(), "local-user").unwrap();
    assert_eq!(
        store.sessions("main", false, "", 0).unwrap()[0].id,
        "evaluation"
    );
    let page = |offset| {
        store
            .sessions("main", false, "étude 100%_", offset)
            .unwrap()
    };
    assert_eq!(page(0).len(), PAGE_SIZE + 1);
    assert_eq!(page(0)[PAGE_SIZE].id, page(50)[0].id);
    assert_eq!(page(0)[PAGE_SIZE].turns, 1);
    assert_eq!(page(50)[1].turns, 0);
    assert_eq!(page(50)[PAGE_SIZE].id, page(100)[0].id);
    assert_eq!(page(100).len(), PAGE_SIZE);
    assert!(page(150).is_empty());
    let last = store.sessions("main", false, "结果\t150 ÉTUDE", 0).unwrap();
    assert_eq!(last.len(), 1);
    assert_eq!(last[0].id, "thread-150");
    assert_eq!(last[0].turns, 2);
    assert!(store.sessions("main", false, "%_'", 0).unwrap().is_empty());
}

#[test]
fn chronological_turn_pages_are_stable_on_ties_and_ignore_internal_protocol() {
    let (root, db) = fixture();
    db.execute_batch(
        "
        WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<100)
        INSERT INTO research_turns
        SELECT printf('turn-%03d',101-n),'evaluation',printf('item-%03d',n),
               CASE WHEN n=1 THEN '  <｜｜DSML｜｜tool_calls>hidden' ELSE NULL END, '2025'
        FROM nums;
    ",
    )
    .unwrap();
    let store = Store::open(root.path(), "local-user").unwrap();
    let first = store.turns("evaluation", 0).unwrap();
    let second = store.turns("evaluation", PAGE_SIZE).unwrap();
    assert_eq!(first.len(), 51);
    assert_eq!(first[0].user, "item-001");
    assert!(!first[0].assistant.contains("hidden"));
    assert!(first[1].assistant.is_empty());
    assert_eq!(first[50].user, second[0].user);
    assert_eq!(second[49].user, "item-100");
    assert_eq!(store.turns("evaluation", 100).unwrap().len(), 2);
    assert!(store.turns("evaluation", 102).unwrap().is_empty());
}

#[test]
fn invalid_inputs_never_create_a_workspace_or_change_an_unrelated_database() {
    let dir = tempfile::tempdir().unwrap();
    assert!(Store::open(dir.path(), "local-user").is_err());
    assert!(!dir.path().join(".archimedes").exists());
    let (root, db) = fixture();
    assert!(Store::open(root.path(), "  ").is_err());
    db.execute_batch("DROP TABLE paper_chat_threads").unwrap();
    assert!(Store::open(root.path(), "local-user").is_err());
    assert!(db.prepare("SELECT * FROM paper_chat_threads").is_err());
}
