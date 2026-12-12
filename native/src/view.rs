use crate::reader::{Page, Reader, Source};
use archimedes_native::store::{PAGE_SIZE, Session};
use eframe::egui::{self, *};
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
struct Theme {
    canvas: Color32,
    rail: Color32,
    ink: Color32,
    muted: Color32,
    accent: Color32,
    tint: Color32,
    line: Color32,
}

impl Theme {
    fn new(dark: bool) -> Self {
        let rgb = Color32::from_rgb;
        if dark {
            Self {
                canvas: rgb(27, 29, 31),
                rail: rgb(33, 36, 38),
                ink: rgb(238, 240, 237),
                muted: rgb(174, 182, 183),
                accent: rgb(135, 218, 192),
                tint: rgb(40, 65, 60),
                line: rgb(60, 65, 67),
            }
        } else {
            Self {
                canvas: rgb(255, 254, 252),
                rail: rgb(247, 247, 244),
                ink: rgb(31, 41, 40),
                muted: rgb(94, 104, 103),
                accent: rgb(17, 102, 83),
                tint: rgb(225, 240, 232),
                line: rgb(222, 226, 221),
            }
        }
    }
    fn apply(self, ctx: &Context, dark: bool) {
        let mut style = if dark {
            Visuals::dark()
        } else {
            Visuals::light()
        };
        style.override_text_color = Some(self.ink);
        style.extreme_bg_color = self.canvas;
        style.widgets.inactive.bg_fill = self.canvas;
        style.widgets.inactive.weak_bg_fill = self.canvas;
        style.widgets.inactive.bg_stroke = Stroke::new(1_f32, self.line);
        style.widgets.hovered.weak_bg_fill = self.tint;
        style.widgets.hovered.bg_stroke = Stroke::new(1_f32, self.accent);
        style.widgets.active.bg_stroke = Stroke::new(1_f32, self.accent);
        style.selection.bg_fill = self.tint;
        style.selection.stroke = Stroke::new(1_f32, self.accent);
        style.widgets.noninteractive.bg_stroke = Stroke::new(1_f32, self.line);
        ctx.set_visuals(style);
        ctx.style_mut(|s| {
            s.spacing.button_padding = vec2(10., 6.);
            s.spacing.item_spacing = vec2(8., 6.);
            s.text_styles
                .insert(TextStyle::Body, FontId::proportional(15.));
            s.text_styles
                .insert(TextStyle::Button, FontId::proportional(14.));
        });
    }
}

pub struct App {
    reader: Reader,
    theme: Theme,
    dark: bool,
    zh: bool,
    copied: Option<(usize, Instant)>,
    search_due: Option<Instant>,
}

impl App {
    pub fn new(ctx: Context, root: Source, dark: bool, zh: bool) -> Self {
        let theme = Theme::new(dark);
        theme.apply(&ctx, dark);
        Self {
            reader: Reader::new(ctx, root),
            theme,
            dark,
            zh,
            copied: None,
            search_due: None,
        }
    }
    fn t(&self, en: &'static str, zh: &'static str) -> &'static str {
        if self.zh { zh } else { en }
    }
    fn connect(&mut self, root: Source) {
        self.search_due = None;
        self.copied = None;
        self.reader.connect(root);
    }
    fn pick(&mut self) {
        if let Some(path) = rfd::FileDialog::new()
            .set_title(self.t("Open Archimedes workspace folder", "打开阿基米德工作区目录"))
            .pick_folder()
        {
            self.connect(Some(path));
        }
    }
    fn refresh_list(&mut self, offset: usize) {
        self.search_due = None;
        self.copied = None;
        self.reader.list(offset);
    }
    fn sidebar(&mut self, ui: &mut Ui) {
        let c = self.theme;
        ui.horizontal(|ui| {
            logo(ui, c);
            ui.label(RichText::new("Archimedes").size(21.).strong());
        });
        ui.add_space(14.);
        ui.label(
            RichText::new(self.t("WORKSPACE", "工作区"))
                .size(11.)
                .strong()
                .color(c.muted),
        );
        let mut space = self.reader.space;
        let label =
            |s: &archimedes_native::store::Workspace| format!("{}  /  {}", s.project, s.name);
        let selected = self
            .reader
            .spaces
            .get(space)
            .map(label)
            .unwrap_or_else(|| self.t("No workspace", "没有工作区").to_owned());
        ComboBox::from_id_salt("workspace")
            .width(ui.available_width())
            .truncate()
            .selected_text(selected)
            .show_ui(ui, |ui| {
                for (i, s) in self.reader.spaces.iter().enumerate() {
                    ui.selectable_value(&mut space, i, label(s));
                }
            });
        if space != self.reader.space {
            self.reader.space = space;
            self.reader.filter.clear();
            self.reader.archived = false;
            self.refresh_list(0);
        }
        ui.add_space(9.);
        ui.horizontal(|ui| {
            let w = (ui.available_width() - 8.) * 0.5;
            for (archived, title) in [
                (false, self.t("Sessions", "会话")),
                (true, self.t("Archived", "已归档")),
            ] {
                let active = self.reader.archived == archived;
                let text = RichText::new(title)
                    .color(if active { c.accent } else { c.muted })
                    .strong();
                if ui
                    .add_sized(
                        [w, 31.],
                        Button::new(text)
                            .fill(if active { c.tint } else { c.rail })
                            .stroke(Stroke::NONE)
                            .corner_radius(7),
                    )
                    .clicked()
                    && !active
                {
                    self.reader.archived = archived;
                    self.refresh_list(0);
                }
            }
        });
        ui.add_space(3.);
        let search_id = Id::new("session-search");
        if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::F)) {
            ui.memory_mut(|m| m.request_focus(search_id))
        }
        let hint = self.t("Search all session titles", "搜索全部会话标题");
        let mut reset = false;
        ui.horizontal(|ui| {
            let width = ui.available_width()
                - if self.reader.filter.is_empty() {
                    0.
                } else {
                    38.
                };
            let field = ui.add_sized(
                [width, 32.],
                TextEdit::singleline(&mut self.reader.filter)
                    .id(search_id)
                    .hint_text(hint)
                    .margin(Margin::symmetric(10, 7)),
            );
            if field.changed() {
                self.search_due = Some(Instant::now() + Duration::from_millis(130));
            }
            if !self.reader.filter.is_empty() {
                reset = ui
                    .add_sized([30., 30.], Button::new("×"))
                    .on_hover_text(self.t("Clear search", "清空搜索"))
                    .clicked()
                    || (field.lost_focus() && ui.input(|i| i.key_pressed(Key::Escape)));
                if reset {
                    field.request_focus();
                }
            }
        });
        if reset {
            self.reader.filter.clear();
        }
        if reset || self.search_due.is_some_and(|due| Instant::now() >= due) {
            self.refresh_list(0)
        } else if let Some(due) = self.search_due {
            // A platform repaint can arrive before the debounce deadline.
            ui.ctx()
                .request_repaint_after(due.saturating_duration_since(Instant::now()));
        }
        let keyboard = ui.input_mut(|input| {
            let index = self.reader.selected;
            if input.consume_key(Modifiers::ALT, Key::ArrowDown) {
                (index + 1 < self.reader.sessions.items.len()).then_some(index + 1)
            } else if input.consume_key(Modifiers::ALT, Key::ArrowUp) {
                index.checked_sub(1)
            } else {
                None
            }
        });
        ui.add_space(7.);
        let mut chosen = None;
        let available = ui.available_height()
            - if self.reader.sessions.more || self.reader.sessions.offset > 0 {
                42.
            } else {
                0.
            };
        ScrollArea::vertical()
            .id_salt("sessions")
            .max_height(available)
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for (i, s) in self.reader.sessions.items.iter().enumerate() {
                    let row = session_row(ui, s, i == self.reader.selected, c, self.zh);
                    if keyboard == Some(i) {
                        row.scroll_to_me(None);
                    }
                    if row.clicked() || keyboard == Some(i) {
                        chosen = Some(i)
                    }
                }
            });
        if let Some(i) = chosen {
            self.copied = None;
            self.reader.select(i, 0);
        }
        if let Some(offset) = pager(ui, &self.reader.sessions, self.zh) {
            self.refresh_list(offset)
        }
    }

    fn footer(&mut self, ui: &mut Ui) {
        let c = self.theme;
        ui.horizontal(|ui| {
            let demo = self.reader.source.is_none();
            let label = if demo {
                self.t("Sample data", "示例数据")
            } else {
                self.t("Read only", "只读")
            };
            ui.label(RichText::new(label).size(13.).strong().color(c.accent));
            if !demo && let Some(path) = &self.reader.source {
                ui.add_sized(
                    [ui.available_width() - 335., 24.],
                    Label::new(
                        RichText::new(path.display().to_string())
                            .size(13.)
                            .color(c.muted),
                    )
                    .truncate(),
                )
                .on_hover_text(path.display().to_string());
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui.button(self.t("Open folder…", "打开目录…")).clicked() {
                    self.pick()
                }
                if ui.button(self.t("中文", "English")).clicked() {
                    self.zh = !self.zh
                }
                if ui
                    .button(if self.dark {
                        self.t("Light", "浅色")
                    } else {
                        self.t("Dark", "深色")
                    })
                    .clicked()
                {
                    self.dark = !self.dark;
                    self.theme = Theme::new(self.dark);
                    self.theme.apply(ui.ctx(), self.dark);
                }
                if !demo && ui.button(self.t("Sample", "查看示例")).clicked() {
                    self.connect(None)
                }
            });
        });
    }

    fn messages(&mut self, ui: &mut Ui) {
        let c = self.theme;
        if let Some(error) = &self.reader.error {
            ui.heading(self.t("Unable to read workspace", "无法读取工作区"));
            ui.label(error);
            ui.label(self.t(
                "Select a folder containing .archimedes/archimedes.db.",
                "请选择包含 .archimedes/archimedes.db 的目录。",
            ));
            if ui.button(self.t("Try again", "重试")).clicked() {
                self.connect(self.reader.source.clone());
            }
            return;
        }
        let Some(session) = self.reader.sessions.items.get(self.reader.selected) else {
            if self.reader.busy {
                ui.spinner();
                return;
            }
            ui.add_space(48.);
            ui.heading(if self.reader.spaces.is_empty() {
                self.t("No accessible workspaces", "没有可访问的工作区")
            } else if self.reader.filter.is_empty() {
                self.t("No sessions here", "暂无会话")
            } else {
                self.t("No matching sessions", "未找到匹配的会话")
            });
            if !self.reader.filter.is_empty()
                && ui.button(self.t("Clear search", "清空搜索")).clicked()
            {
                self.reader.filter.clear();
                self.refresh_list(0);
            }
            return;
        };
        let heading = if self.reader.archived {
            self.t("ARCHIVED SESSION", "已归档会话")
        } else {
            self.t("RESEARCH SESSION", "研究会话")
        };
        ui.label(RichText::new(heading).size(11.).strong().color(c.accent));
        ui.add(Label::new(RichText::new(&session.title).size(26.).strong()).truncate())
            .on_hover_text(&session.title);
        ui.label(
            RichText::new(metadata(session, self.zh))
                .size(13.)
                .color(c.muted),
        );
        ui.add_space(6.);
        ui.separator();
        ui.add_space(6.);
        if self.reader.busy {
            ui.spinner();
            return;
        }
        if let Some(page) = pager(ui, &self.reader.turns, self.zh) {
            self.copied = None;
            self.reader.select(self.reader.selected, page);
            return;
        }
        if self.reader.turns.items.is_empty() {
            ui.label(self.t("This session has no messages yet.", "此会话暂无消息。"));
            return;
        }
        let mut copied_row = self.copied;
        ScrollArea::vertical()
            .id_salt(("turns", &session.id, self.reader.turns.offset))
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.spacing_mut().item_spacing.y = 9.;
                for (i, turn) in self.reader.turns.items.iter().enumerate() {
                    ui.add_space(3.);
                    Frame::new()
                        .fill(c.tint)
                        .corner_radius(12)
                        .inner_margin(Margin::symmetric(17, 14))
                        .show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            ui.label(
                                RichText::new(self.t("You", "你"))
                                    .strong()
                                    .size(13.)
                                    .color(c.accent),
                            );
                            ui.add(
                                Label::new(RichText::new(&turn.user).size(16.))
                                    .wrap()
                                    .selectable(true),
                            );
                        });
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("Archimedes")
                                .strong()
                                .color(c.accent)
                                .size(14.),
                        );
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let copied = self
                                .copied
                                .is_some_and(|(index, t)| index == i && t.elapsed().as_secs() < 2);
                            let title = if copied {
                                self.t("Copied", "已复制")
                            } else {
                                self.t("Copy reply", "复制回复")
                            };
                            if !turn.assistant.is_empty()
                                && ui
                                    .add(
                                        Button::new(RichText::new(title).color(c.muted).size(13.))
                                            .frame(false),
                                    )
                                    .clicked()
                            {
                                ui.ctx().copy_text(turn.assistant.clone());
                                copied_row = Some((i, Instant::now()));
                                ui.ctx().request_repaint_after(Duration::from_secs(2));
                            }
                        });
                    });
                    if turn.assistant.is_empty() {
                        ui.label(
                            RichText::new(self.t("No reply recorded", "没有已保存的回复"))
                                .color(c.muted),
                        );
                    } else {
                        ui.add(
                            Label::new(RichText::new(&turn.assistant).size(16.))
                                .wrap()
                                .selectable(true),
                        );
                    }
                    ui.add_space(13.);
                }
            });
        self.copied = copied_row;
    }
}

fn metadata(session: &Session, zh: bool) -> String {
    let date = session.updated_at.split('T').next().unwrap_or_default();
    let n = session.turns;
    if zh {
        format!("{date}    ·    {n} 轮对话")
    } else {
        format!(
            "{date}    ·    {n} {}",
            if n == 1 { "turn" } else { "turns" }
        )
    }
}

fn session_row(ui: &mut Ui, s: &Session, selected: bool, c: Theme, zh: bool) -> Response {
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(vec2(width, 61.), Sense::click());
    let bg = if selected {
        c.tint
    } else if response.hovered() || response.has_focus() {
        c.canvas
    } else {
        c.rail
    };
    ui.painter().rect_filled(rect, 9., bg);
    let ink = if selected { c.accent } else { c.ink };
    let name = if s.pinned {
        format!("★  {}", s.title)
    } else {
        s.title.clone()
    };
    let mut job = egui::text::LayoutJob::simple_singleline(name, FontId::proportional(15.), ink);
    job.wrap.max_width = width - 26.;
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let title = ui.painter().layout_job(job);
    ui.painter().galley(rect.min + vec2(13., 10.), title, ink);
    ui.painter().text(
        rect.min + vec2(13., 34.),
        Align2::LEFT_TOP,
        metadata(s, zh),
        FontId::proportional(12.),
        c.muted,
    );
    response.widget_info(|| {
        WidgetInfo::selected(WidgetType::SelectableLabel, true, selected, &s.title)
    });
    response.on_hover_text(&s.title)
}

fn pager<T>(ui: &mut Ui, page: &Page<T>, zh: bool) -> Option<usize> {
    if page.offset == 0 && !page.more {
        return None;
    }
    let mut jump = None;
    ui.horizontal(|ui| {
        if ui
            .add_enabled(
                page.offset > 0,
                Button::new(if zh { "上一页" } else { "Previous" }),
            )
            .clicked()
        {
            jump = Some(page.offset.saturating_sub(PAGE_SIZE))
        }
        ui.label(format!(
            "{} – {}",
            page.offset + 1,
            page.offset + page.items.len()
        ));
        if ui
            .add_enabled(page.more, Button::new(if zh { "下一页" } else { "Next" }))
            .clicked()
        {
            jump = Some(page.offset + PAGE_SIZE)
        }
    });
    jump
}

fn logo(ui: &mut Ui, c: Theme) {
    let (rect, _) = ui.allocate_exact_size(vec2(28., 28.), Sense::hover());
    for (x, y, w, h) in [
        (0., 2., 17., 6.),
        (19., 2., 9., 6.),
        (0., 10., 9., 9.),
        (11., 10., 6., 6.),
        (0., 21., 9., 6.),
        (11., 18., 9., 6.),
        (22., 18., 6., 6.),
    ] {
        ui.painter().rect_filled(
            Rect::from_min_size(rect.min + vec2(x, y), vec2(w, h)),
            1.,
            c.accent,
        );
    }
}

impl eframe::App for App {
    fn update(&mut self, ctx: &Context, _frame: &mut eframe::Frame) {
        self.draw(ctx);
    }
}

impl App {
    fn draw(&mut self, ctx: &Context) {
        self.reader.poll();
        if ctx.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::O)) {
            self.pick()
        }
        if ctx.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::R)) {
            self.connect(self.reader.source.clone())
        }
        if let Some(path) = ctx.input(|i| i.raw.dropped_files.first().and_then(|f| f.path.clone()))
        {
            self.connect(Some(path))
        }
        let c = self.theme;
        TopBottomPanel::bottom("status")
            .frame(
                Frame::new()
                    .fill(c.rail)
                    .inner_margin(Margin::symmetric(18, 10)),
            )
            .show(ctx, |ui| self.footer(ui));
        let w = (ctx.content_rect().width() * 0.285).clamp(268., 340.);
        SidePanel::left("browser")
            .exact_width(w)
            .resizable(false)
            .frame(
                Frame::new()
                    .fill(c.rail)
                    .inner_margin(Margin::symmetric(17, 22)),
            )
            .show(ctx, |ui| self.sidebar(ui));
        let gutter = ((ctx.content_rect().width() - w - 760.) / 2.).clamp(22., 120.) as i8;
        CentralPanel::default()
            .frame(
                Frame::new()
                    .fill(c.canvas)
                    .inner_margin(Margin::symmetric(gutter, 26)),
            )
            .show(ctx, |ui| self.messages(ui));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(app: &mut App, ctx: &Context, events: Vec<Event>) {
        let input = RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(720., 490.))),
            events,
            ..Default::default()
        };
        let _ = ctx.run(input, |ctx| app.draw(ctx));
    }

    fn settle(app: &mut App, ctx: &Context) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while app.reader.busy {
            assert!(Instant::now() < deadline);
            frame(app, ctx, vec![]);
            std::thread::yield_now();
        }
        assert!(app.reader.error.is_none());
    }

    fn key(key: Key, modifiers: Modifiers) -> Event {
        Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers,
        }
    }

    #[test]
    fn keyboard_navigation_and_search_reach_the_real_reader() {
        let ctx = Context::default();
        let mut app = App::new(ctx.clone(), None, false, true);
        settle(&mut app, &ctx);
        frame(&mut app, &ctx, vec![key(Key::ArrowDown, Modifiers::ALT)]);
        settle(&mut app, &ctx);
        assert_eq!(app.reader.selected, 1);
        assert!(app.reader.turns.items[0].user.contains("抽到"));
        frame(&mut app, &ctx, vec![key(Key::F, Modifiers::COMMAND)]);
        frame(&mut app, &ctx, vec![Event::Text("runs paired".to_owned())]);
        assert_eq!(app.reader.filter, "runs paired");
        app.search_due = Some(Instant::now());
        frame(&mut app, &ctx, vec![]);
        settle(&mut app, &ctx);
        assert_eq!(app.reader.sessions.items.len(), 1);
        assert_eq!(app.reader.sessions.items[0].id, "metrics");
        assert_eq!(app.reader.selected, 0);
    }
}
