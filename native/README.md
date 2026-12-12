# Archimedes Reader

A separate, read-only desktop application written in Rust. It draws its own
controls with egui and eframe using a native window and OpenGL. It has no
JavaScript, browser engine, WebView or Node runtime. SQLite is linked into
the executable. The existing desktop app and its build remain unchanged.

## Run

Use a recent stable Rust toolchain and your platform's C compiler.
Run these commands in this directory, inside the repository. The app reuses
the existing Archimedes icon at compile time.

```sh
cargo run --locked --release
cargo run --locked --release -- --zh --dark "/path/to/workspace"
```

No argument opens an in-memory sample. Use **Open workspace** or drop a folder
on the window to open the parent of `.archimedes/archimedes.db`. Use
the sample button in the toolbar to return to the example. On Linux, use an X11 or Wayland desktop
with OpenGL and a desktop file portal. Install Noto Sans CJK for Chinese text
if your system has no supported fallback font.

| Control | Action |
| --- | --- |
| Cmd/Ctrl+O | Choose a workspace folder |
| Cmd/Ctrl+F or Cmd/Ctrl+Shift+K | Open and focus the title search |
| Alt+Up or Alt+Down | Select the previous or next session on the page |
| Cmd/Ctrl+R | Reopen the current folder from the first workspace |
| --zh | Start with Chinese controls |
| --light or --dark | Override the initial system appearance |

Select a workspace below its project in the sidebar or from the current project's dropdown. Open the session title in the top bar to switch sessions. Active and archived
sessions are separate. The search matches all title terms in any order
across the selected workspace before pagination, including sessions beyond
the 120 most recent entries. Each page holds 50 sessions or conversation
turns. Choose **Copy reply** to copy one stored answer as plain text.
The bottom field finds messages on the visible page, with previous and
next controls. The Research Apps labels retain their place in the sidebar
but are inactive in this reader. The question mark in the toolbar lists
keyboard shortcuts.

## Local data

The reader looks up the existing `userId` in `Archimedes/identity.json`
under the current user's Application Support folder on macOS, roaming
application data on Windows or XDG configuration folder on Linux.
It does not create an identity or guess a workspace owner. For an existing
workspace, first run the regular desktop app on this device. Only projects
with a membership and research sessions visible to that identity are shown.
Paper chats are excluded. This is local filtering, not an authentication
service or a replacement for operating system file permissions.

The reader opens the database read-only, checks the expected tables and
never runs schema migrations. SQLite can create WAL coordination files
when opening a WAL database. Keep its database files together. A search,
selection or page change requests fresh data on a background thread.
Reopen the folder to pick up changes to workspace membership or the list
of workspaces. The reader does not run models, interpret markdown, open
attachments, modify conversations, sync, or replace the full desktop app.

## Verify

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
cargo build --release --locked
```

The tests use temporary databases and the sample. They exercise membership,
private threads, a closed WAL database, mixed-language title matching,
pagination, stale responses, and keyboard input in an offscreen egui frame.
Run the sample on each target desktop to check fonts, window management,
OpenGL and file dialogs. The application bundles two Geist faces. Include [the font license](fonts/OFL.txt)
when distributing a build. A successful cross-build alone does not exercise
these features.
