use archimedes_native::store::{PAGE_SIZE, Session, Store, Turn, Workspace};
use eframe::egui;
use std::{
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, Sender},
};

pub type Source = Option<PathBuf>;

fn identity(profile: &Path) -> Result<String, String> {
    let path = profile.join("Archimedes/identity.json");
    let bytes = std::fs::read(&path).map_err(|_| {
        format!(
            "Open Archimedes on this device first. No local identity at {}",
            path.display()
        )
    })?;
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|data| data["userId"].as_str().map(|s| s.trim().to_owned()))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "The local Archimedes identity is invalid.".into())
}

fn open(root: Option<&Path>) -> Result<Store, String> {
    let Some(root) = root else {
        return Store::demo();
    };
    let profile = dirs::config_dir().ok_or("Cannot locate the local application profile.")?;
    Store::open(root, &identity(&profile)?)
}

enum Request {
    Open(Source),
    List {
        workspace: String,
        archived: bool,
        filter: String,
        offset: usize,
    },
    Read {
        session: String,
        offset: usize,
    },
}

enum Reply {
    Workspaces(Vec<Workspace>),
    Sessions(Vec<Session>),
    Turns(Vec<Turn>),
}

fn query(store: &mut Option<Store>, request: Request) -> Result<Reply, String> {
    match request {
        Request::Open(root) => {
            *store = None;
            let db = open(root.as_deref())?;
            let spaces = db.workspaces()?;
            *store = Some(db);
            Ok(Reply::Workspaces(spaces))
        }
        Request::List {
            workspace,
            archived,
            filter,
            offset,
        } => store
            .as_ref()
            .ok_or("No open workspace")?
            .sessions(&workspace, archived, &filter, offset)
            .map(Reply::Sessions),
        Request::Read { session, offset } => store
            .as_ref()
            .ok_or("No open workspace")?
            .turns(&session, offset)
            .map(Reply::Turns),
    }
}

#[derive(Default)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub offset: usize,
    pub more: bool,
}

impl<T> Page<T> {
    fn empty(offset: usize) -> Self {
        Self {
            items: vec![],
            offset,
            more: false,
        }
    }
    fn fill(&mut self, mut items: Vec<T>) {
        self.more = items.len() > PAGE_SIZE;
        items.truncate(PAGE_SIZE);
        self.items = items;
    }
}

pub struct Reader {
    tx: Sender<(u64, Request)>,
    rx: Receiver<(u64, Result<Reply, String>)>,
    generation: u64,
    pub source: Source,
    pub spaces: Vec<Workspace>,
    pub space: usize,
    pub archived: bool,
    pub filter: String,
    pub sessions: Page<Session>,
    pub selected: usize,
    pub turns: Page<Turn>,
    pub busy: bool,
    pub error: Option<String>,
}

impl Reader {
    pub fn new(ctx: egui::Context, source: Source) -> Self {
        let (tx, tasks) = mpsc::channel();
        let (results, rx) = mpsc::channel();
        // The worker owns the connection. No query or file read blocks a frame.
        std::thread::spawn(move || {
            let mut store = None;
            while let Ok((generation, request)) = tasks.recv() {
                if results
                    .send((generation, query(&mut store, request)))
                    .is_err()
                {
                    break;
                }
                ctx.request_repaint();
            }
        });
        let mut reader = Self {
            tx,
            rx,
            generation: 0,
            source: None,
            spaces: vec![],
            space: 0,
            archived: false,
            filter: String::new(),
            sessions: Page::empty(0),
            selected: 0,
            turns: Page::empty(0),
            busy: false,
            error: None,
        };
        reader.connect(source);
        reader
    }

    fn send(&mut self, request: Request) {
        self.generation += 1;
        self.error = None;
        self.busy = self.tx.send((self.generation, request)).is_ok();
        if !self.busy {
            self.error = Some("Workspace reader stopped.".into());
        }
    }

    pub fn connect(&mut self, source: Source) {
        self.source = source;
        self.spaces.clear();
        self.space = 0;
        self.archived = false;
        self.filter.clear();
        self.clear_list(0);
        self.send(Request::Open(self.source.clone()));
    }

    fn clear_list(&mut self, offset: usize) {
        self.sessions = Page::empty(offset);
        self.selected = 0;
        self.turns = Page::empty(0);
    }

    pub fn list(&mut self, offset: usize) {
        self.clear_list(offset);
        let Some(space) = self.spaces.get(self.space) else {
            return;
        };
        self.send(Request::List {
            workspace: space.id.clone(),
            archived: self.archived,
            filter: self.filter.clone(),
            offset,
        });
    }

    pub fn select(&mut self, index: usize, offset: usize) {
        let Some(s) = self.sessions.items.get(index) else {
            return;
        };
        self.selected = index;
        self.turns = Page::empty(offset);
        self.send(Request::Read {
            session: s.id.clone(),
            offset,
        });
    }

    pub fn poll(&mut self) {
        while let Ok((generation, reply)) = self.rx.try_recv() {
            self.accept(generation, reply);
        }
    }

    fn accept(&mut self, generation: u64, reply: Result<Reply, String>) {
        // A newer filter, selection or database always wins.
        if generation != self.generation {
            return;
        }
        self.busy = false;
        match reply {
            Ok(Reply::Workspaces(spaces)) => {
                self.spaces = spaces;
                self.list(0);
            }
            Ok(Reply::Sessions(rows)) => {
                self.sessions.fill(rows);
                if !self.sessions.items.is_empty() {
                    self.select(0, 0)
                }
            }
            Ok(Reply::Turns(rows)) => self.turns.fill(rows),
            Err(error) => self.error = Some(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn finish(r: &mut Reader) {
        while r.busy {
            let (seq, reply) =
                r.rx.recv_timeout(std::time::Duration::from_secs(5))
                    .unwrap();
            r.accept(seq, reply);
        }
        assert_eq!(r.error, None);
    }
    #[test]
    fn switching_filters_and_workspaces_drops_previous_responses() {
        let mut r = Reader::new(egui::Context::default(), None);
        finish(&mut r);
        assert_eq!(r.turns.items.len(), 2);
        r.archived = true;
        r.list(0);
        r.archived = false;
        r.filter = "偏差".into();
        r.list(0);
        finish(&mut r);
        assert_eq!(r.sessions.items.len(), 1);
        assert!(r.sessions.items[0].title.contains("偏差"));
        r.select(0, 0);
        r.space = 1;
        r.filter.clear();
        r.list(0);
        finish(&mut r);
        assert!(!r.sessions.items.iter().any(|s| s.title.contains("偏差")));
        assert_eq!(r.turns.items.len(), 1);
    }
    #[test]
    fn missing_and_invalid_identity_never_fall_back_to_demo() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("Archimedes");
        assert!(identity(dir.path()).is_err());
        assert!(!profile.exists());
        std::fs::create_dir(&profile).unwrap();
        for json in ["{}", "invalid", r#"{"userId":"  "}"#] {
            std::fs::write(profile.join("identity.json"), json).unwrap();
            assert!(identity(dir.path()).is_err());
        }
        std::fs::write(profile.join("identity.json"), r#"{"userId":"usr_demo"}"#).unwrap();
        assert_eq!(identity(dir.path()).unwrap(), "usr_demo");
    }
}
