use crate::fonts;
use crate::reader::{Page, Reader, Source};
use archimedes_native::store::{PAGE_SIZE, Session};
use eframe::egui::{self, *};
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
struct Theme {
    canvas: Color32,
    bar: Color32,
    bubble: Color32,
    control: Color32,
    text: Color32,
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
                canvas: rgb(22, 22, 22),
                bar: rgb(22, 22, 22),
                rail: rgb(29, 29, 29),
                bubble: rgb(42, 42, 42),
                ink: rgb(237, 237, 237),
                muted: rgb(191, 188, 185),
                text: rgb(215, 215, 215),
                accent: rgb(233, 233, 233),
                tint: rgb(47, 47, 47),
                control: rgb(35, 35, 35),
                line: rgb(74, 74, 74),
            }
        } else {
            Self {
                canvas: rgb(251, 250, 248),
                bar: rgb(255, 253, 248),
                rail: rgb(244, 240, 233),
                bubble: rgb(240, 238, 234),
                ink: rgb(37, 36, 34),
                muted: rgb(100, 95, 89),
                text: rgb(55, 52, 47),
                accent: rgb(37, 36, 34),
                tint: rgb(226, 222, 216),
                control: rgb(255, 254, 253),
                line: rgb(225, 221, 214),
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
    wordmark: TextureHandle,
    theme: Theme,
    dark: bool,
    zh: bool,
    copied: Option<(usize, Instant)>,
    search_due: Option<Instant>,
    sessions_open: bool,
    focus_search: bool,
    collapsed: bool,
    help: bool,
    find: String,
    match_index: usize,
    matches: usize,
    scroll_match: bool,
}

impl App {
    pub fn new(ctx: Context, root: Source, dark: bool, zh: bool) -> Self {
        fonts::install(&ctx);
        let mark = eframe::icon_data::from_png_bytes(include_bytes!("../fonts/wordmark.png"))
            .expect("bundled wordmark");
        let image = ColorImage::from_rgba_unmultiplied(
            [mark.width as usize, mark.height as usize],
            &mark.rgba,
        );
        let wordmark = ctx.load_texture("Archimedes", image, TextureOptions::LINEAR);
        let theme = Theme::new(dark);
        theme.apply(&ctx, dark);
        Self {
            reader: Reader::new(ctx, root),
            wordmark,
            theme,
            dark,
            zh,
            copied: None,
            search_due: None,
            sessions_open: false,
            focus_search: false,
            collapsed: false,
            help: false,
            find: String::new(),
            match_index: 0,
            matches: 0,
            scroll_match: false,
        }
    }
    fn t(&self, en: &'static str, zh: &'static str) -> &'static str {
        if self.zh { zh } else { en }
    }
    fn connect(&mut self, root: Source) {
        self.search_due = None;
        self.copied = None;
        self.sessions_open = false;
        self.find.clear();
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
        self.find.clear();
        self.reader.list(offset);
    }
    fn keyboard(&self, ctx: &Context) -> Option<usize> {
        ctx.input_mut(|input| {
            let index = self.reader.selected;
            if input.consume_key(Modifiers::ALT, Key::ArrowDown) {
                (index + 1 < self.reader.sessions.items.len()).then_some(index + 1)
            } else if input.consume_key(Modifiers::ALT, Key::ArrowUp) {
                index.checked_sub(1)
            } else {
                None
            }
        })
    }
    fn switch_workspace(&mut self, index: usize) {
        self.reader.space = index;
        self.reader.filter.clear();
        self.reader.archived = false;
        self.sessions_open = false;
        self.refresh_list(0);
    }

    fn sidebar(&mut self, ui: &mut Ui) {
        let c = self.theme;
        let width = ui.available_width();
        ui.horizontal(|ui| {
            ui.add_space(9.);
            ui.add(
                Image::new(&self.wordmark)
                    .fit_to_exact_size(vec2(108., 16.2))
                    .tint(c.ink),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if small_button(ui, "←", self.t("Hide sidebar", "收起侧栏")).clicked() {
                    self.collapsed = true;
                }
                let find = ui
                    .add_sized([26., 26.], Button::new("").frame(false))
                    .on_hover_text(self.t("Search sessions", "搜索会话"));
                let center = find.rect.center() - vec2(1., 1.);
                let pen = Stroke::new(1.25_f32, c.muted);
                ui.painter().circle_stroke(center, 4.5, pen);
                ui.painter()
                    .line_segment([center + vec2(3., 3.), center + vec2(6., 6.)], pen);
                if find.clicked() {
                    self.sessions_open = true;
                    self.focus_search = true;
                }
            });
        });
        ui.add_space(10.);
        let open_label = self.t("Open workspace", "打开工作区");
        let open = ui.add_sized(
            [width, 38.],
            Button::new("")
                .fill(if self.dark {
                    c.control
                } else {
                    Color32::from_rgb(238, 236, 232)
                })
                .stroke(Stroke::new(1_f32, c.line))
                .corner_radius(6),
        );
        open.widget_info(|| WidgetInfo::labeled(WidgetType::Button, true, open_label));
        let plus = open.rect.left_center() + vec2(19., 0.);
        for v in [vec2(5., 0.), vec2(0., 5.)] {
            ui.painter()
                .line_segment([plus - v, plus + v], Stroke::new(1.3_f32, c.ink));
        }
        ui.painter().text(
            open.rect.left_center() + vec2(37., 0.),
            Align2::LEFT_CENTER,
            open_label,
            fonts::strong(14.),
            c.ink,
        );
        if open.clicked() {
            self.pick()
        }
        ui.add_space(13.);
        ScrollArea::vertical()
            .max_height((ui.available_height() - 58.).max(50.))
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.spacing_mut().item_spacing.y = 2.;
                side_label(ui, self.t("Research Apps", "科研应用"), c.muted);
                let apps = [
                    self.t("Library", "文献库"),
                    self.t("Literature Review", "文献综述"),
                    self.t("Daily papers", "每日论文"),
                    self.t("Data analysis", "数据分析"),
                    self.t("Paper writing", "论文写作"),
                ];
                for (index, name) in apps.into_iter().enumerate() {
                    let (r, response) =
                        ui.allocate_exact_size(vec2(ui.available_width(), 30.), Sense::hover());
                    let muted = c.muted.gamma_multiply(0.8);
                    app_symbol(ui, r.left_center() + vec2(15., 0.), index, muted);
                    ui.painter().text(
                        r.left_center() + vec2(31., 0.),
                        Align2::LEFT_CENTER,
                        name,
                        FontId::proportional(14.),
                        muted,
                    );
                    response.on_hover_text(self.t(
                        "Available in the full desktop app. This reader only opens sessions.",
                        "科研应用需在完整桌面版中使用，本阅读器仅支持查看会话。",
                    ));
                }
                ui.add_space(13.);
                side_label(ui, self.t("Projects", "项目"), c.muted);
                let mut choice = None;
                for (i, space) in self.reader.spaces.iter().enumerate() {
                    if i == 0 || self.reader.spaces[i - 1].project_id != space.project_id {
                        side_label(ui, &space.project, c.muted);
                    }
                    ui.horizontal(|ui| {
                        ui.add_space(14.);
                        let active = i == self.reader.space;
                        let (rect, r) =
                            ui.allocate_exact_size(vec2(ui.available_width(), 28.), Sense::click());
                        r.widget_info(|| {
                            WidgetInfo::selected(
                                WidgetType::SelectableLabel,
                                true,
                                active,
                                &space.name,
                            )
                        });
                        if active || r.hovered() || r.has_focus() {
                            ui.painter().rect_filled(
                                rect,
                                5.,
                                if active { c.tint } else { c.canvas },
                            );
                        }
                        paint_label(ui, rect, &space.name, c.ink);
                        if r.on_hover_text(&space.name).clicked() {
                            choice = Some(i);
                        }
                    });
                }
                if let Some(i) = choice {
                    self.switch_workspace(i);
                }
            });
        ui.separator();
        ui.horizontal(|ui| {
            ui.add_space(8.);
            ui.label(
                RichText::new(if self.reader.source.is_none() {
                    self.t("Sample data", "示例数据")
                } else {
                    self.t("Read only", "只读")
                })
                .font(fonts::strong(12.))
                .color(c.muted),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if small_button(ui, "◐", self.t("Switch appearance", "切换外观")).clicked() {
                    self.dark = !self.dark;
                    self.theme = Theme::new(self.dark);
                    self.theme.apply(ui.ctx(), self.dark);
                }
                if ui
                    .add(
                        Button::new(RichText::new(self.t("中文", "English")).size(12.))
                            .frame(false),
                    )
                    .clicked()
                {
                    self.zh = !self.zh
                }
            });
        });
    }

    fn toolbar(&mut self, ui: &mut Ui) {
        let c = self.theme;
        ui.spacing_mut().item_spacing.x = 6.;
        ui.spacing_mut().button_padding = vec2(6., 3.);
        ui.visuals_mut().widgets.inactive.bg_stroke = Stroke::NONE;
        ui.visuals_mut().widgets.inactive.weak_bg_fill = c.bar;
        if self.collapsed && small_button(ui, "→", self.t("Show sidebar", "展开侧栏")).clicked()
        {
            self.collapsed = false
        }
        if let Some(space) = self.reader.spaces.get(self.reader.space) {
            let bounded = (ui.available_width() * 0.2).min(185.);
            ui.add_sized(
                [bounded.min(72.), 25.],
                Label::new(
                    RichText::new(&space.project)
                        .font(fonts::strong(11.))
                        .color(c.muted),
                )
                .truncate()
                .sense(Sense::hover()),
            )
            .on_hover_text(&space.project);
            ui.label(RichText::new("/").color(c.muted));
            let mut choice = self.reader.space;
            ComboBox::from_id_salt("spaces")
                .width(bounded.min(90.))
                .icon(|ui, r, v, _| chevron(ui, r.center(), v.fg_stroke.color))
                .truncate()
                .selected_text(RichText::new(&space.name).size(11.).color(c.muted))
                .show_ui(ui, |ui| {
                    for (i, w) in self.reader.spaces.iter().enumerate() {
                        if w.project_id == space.project_id {
                            ui.selectable_value(&mut choice, i, &w.name);
                        }
                    }
                });
            if choice != self.reader.space {
                self.switch_workspace(choice);
            }
        }
        let title = self
            .reader
            .sessions
            .items
            .get(self.reader.selected)
            .map(|s| s.title.as_str())
            .unwrap_or(self.t("Sessions", "会话"));
        let width = (ui.available_width() - 94.).clamp(72., 280.);
        let chip = ui
            .scope_builder(
                UiBuilder::new().max_rect(Rect::from_min_size(ui.cursor().min, vec2(width, 27.))),
                |ui| {
                    ui.add(
                        Button::new(
                            RichText::new(format!("┃  {title}      "))
                                .font(fonts::strong(11.))
                                .color(c.muted),
                        )
                        .frame(false)
                        .truncate(),
                    )
                },
            )
            .inner
            .on_hover_text(title);
        chevron(ui, chip.rect.right_center() - vec2(9., 0.), c.muted);
        if chip.clicked() {
            self.sessions_open = !self.sessions_open;
            self.focus_search = self.sessions_open;
        }
        let mut open = self.sessions_open;
        Popup::from_response(&chip)
            .open_bool(&mut open)
            .close_behavior(PopupCloseBehavior::CloseOnClickOutside)
            .width(420.)
            .show(|ui| {
                ui.set_width(396.);
                self.switcher(ui);
            });
        self.sessions_open = open;
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if small_button(ui, "↻", self.t("Reload workspace", "重新加载工作区")).clicked()
            {
                self.connect(self.reader.source.clone())
            }
            if self.reader.source.is_some()
                && small_button(ui, "↩", self.t("Open sample", "查看示例")).clicked()
            {
                self.connect(None)
            }
            if small_button(ui, "?", self.t("Keyboard shortcuts", "键盘快捷键")).clicked() {
                self.help = !self.help
            }
        });
    }
    fn switcher(&mut self, ui: &mut Ui) {
        let c = self.theme;
        ui.label(RichText::new(self.t("Sessions", "会话")).font(fonts::strong(15.)));
        if let Some(w) = self.reader.spaces.get(self.reader.space) {
            ui.label(RichText::new(&w.name).size(12.).color(c.muted));
        }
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
        if self.focus_search {
            if ui.is_sizing_pass() {
                ui.ctx()
                    .request_discard("Measure session popup before focus");
            } else {
                self.focus_search = false;
                ui.memory_mut(|m| m.request_focus(search_id));
            }
        }
        let hint = self.t("Search sessions", "搜索会话");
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
        let keyboard = self.keyboard(ui.ctx());
        let mut chosen = None;
        let available = 260.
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
            self.find.clear();
            self.reader.select(i, 0);
            ui.close();
        }
        if let Some(offset) = pager(ui, &self.reader.sessions, self.zh) {
            self.refresh_list(offset)
        }
    }

    fn footer(&mut self, ui: &mut Ui) {
        let c = self.theme;
        let hint = self.t("Find text on this page…", "在本页对话中查找…");
        Frame::new()
            .fill(c.control)
            .stroke(Stroke::new(1_f32, c.line))
            .inner_margin(13)
            .corner_radius(8)
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                let input = ui.add(
                    TextEdit::singleline(&mut self.find)
                        .frame(false)
                        .desired_width(f32::INFINITY)
                        .font(FontId::proportional(14.))
                        .hint_text(RichText::new(hint).color(c.muted)),
                );
                if input.changed() {
                    self.match_index = 0;
                    self.scroll_match = true;
                }
                if input.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
                    self.match_index += 1;
                    self.scroll_match = true;
                    input.request_focus();
                }
                ui.add_space(43.);
                ui.horizontal(|ui| {
                    if small_button(ui, "＋", self.t("Open workspace", "打开工作区")).clicked()
                    {
                        self.pick()
                    }
                    let label = self
                        .reader
                        .source
                        .as_ref()
                        .and_then(|p| p.file_name())
                        .and_then(|s| s.to_str())
                        .unwrap_or(self.t("Sample workspace", "示例工作区"));
                    ui.add_sized(
                        [ui.available_width().min(170.), 24.],
                        Label::new(RichText::new(label).color(c.muted).size(11.)).truncate(),
                    );
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if !self.find.is_empty() {
                            if small_button(ui, "↓", self.t("Next match", "下一项")).clicked()
                            {
                                self.match_index += 1;
                                self.scroll_match = true;
                            }
                            if small_button(ui, "↑", self.t("Previous match", "上一项")).clicked()
                            {
                                self.match_index = (self.match_index + self.matches.max(1) - 1)
                                    % self.matches.max(1);
                                self.scroll_match = true;
                            }
                            ui.label(
                                RichText::new(format!(
                                    "{} / {}",
                                    if self.matches == 0 {
                                        0
                                    } else {
                                        self.match_index % self.matches + 1
                                    },
                                    self.matches
                                ))
                                .size(12.)
                                .color(c.muted),
                            );
                        }
                    });
                });
            });
        ui.vertical_centered(|ui| {
            ui.label(
                RichText::new(self.t(
                    "Read only. Search this page or open another workspace.",
                    "只读模式。可查找本页内容，或打开其他工作区。",
                ))
                .size(11.)
                .color(c.muted),
            );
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
        if self.reader.busy {
            ui.spinner();
            return;
        }
        let Some(s) = self.reader.sessions.items.get(self.reader.selected) else {
            ui.heading(if self.reader.spaces.is_empty() {
                self.t("No accessible workspaces", "没有可访问的工作区")
            } else if self.reader.filter.is_empty() {
                self.t("No sessions here", "暂无会话")
            } else {
                self.t("No matching sessions", "未找到匹配的会话")
            });
            if ui.button(self.t("Browse sessions", "浏览会话")).clicked() {
                self.sessions_open = true;
                self.focus_search = true;
            }
            return;
        };
        if let Some(page) = pager(ui, &self.reader.turns, self.zh) {
            self.reader.select(self.reader.selected, page);
            self.copied = None;
            self.match_index = 0;
            self.scroll_match = true;
            return;
        }
        if self.reader.turns.items.is_empty() {
            ui.label(self.t("This session has no messages yet.", "此会话暂无消息。"));
            return;
        }
        let needle = self.find.trim().to_lowercase();
        let mut copied = self.copied;
        let mut hits = Vec::new();
        ScrollArea::vertical()
            .id_salt(("turns", &s.id, self.reader.turns.offset))
            .auto_shrink([false, false])
            .show(ui, |ui| {
                ui.spacing_mut().item_spacing.y = 0.;
                for (i, turn) in self.reader.turns.items.iter().enumerate() {
                    ui.add_space(35.);
                    let question = ui
                        .with_layout(Layout::right_to_left(Align::TOP), |ui| {
                            Frame::new()
                                .fill(c.bubble)
                                .corner_radius(7)
                                .inner_margin(Margin::symmetric(14, 11))
                                .show(ui, |ui| {
                                    ui.set_max_width(ui.available_width() * 0.88);
                                    paragraph(ui, &turn.user, c.ink);
                                });
                        })
                        .response;
                    if !needle.is_empty() && turn.user.to_lowercase().contains(&needle) {
                        hits.push(question.rect)
                    }
                    ui.add_space(29.);
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("Archimedes")
                                .font(fonts::strong(11.))
                                .color(c.muted),
                        );
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let done = copied.is_some_and(|(idx, when)| {
                                idx == i && when.elapsed().as_secs() < 2
                            });
                            let label = if done {
                                self.t("Copied", "已复制")
                            } else {
                                self.t("Copy reply", "复制回复")
                            };
                            if !turn.assistant.is_empty()
                                && ui
                                    .add(
                                        Button::new(RichText::new(label).size(11.).color(c.muted))
                                            .frame(false),
                                    )
                                    .clicked()
                            {
                                ui.ctx().copy_text(turn.assistant.clone());
                                copied = Some((i, Instant::now()));
                                ui.ctx().request_repaint_after(Duration::from_secs(2));
                            }
                        });
                    });
                    ui.add_space(10.);
                    let answer = ui
                        .scope(|ui| {
                            ui.set_max_width(ui.available_width() * 0.86);
                            if turn.assistant.is_empty() {
                                ui.label(
                                    RichText::new(self.t("No reply recorded", "没有已保存的回复"))
                                        .color(c.muted),
                                );
                            } else {
                                for (n, part) in turn.assistant.split("\n\n").enumerate() {
                                    if n > 0 {
                                        ui.add_space(11.);
                                    }
                                    paragraph(ui, part, c.text);
                                }
                            }
                        })
                        .response;
                    if !needle.is_empty() && turn.assistant.to_lowercase().contains(&needle) {
                        hits.push(answer.rect)
                    }
                }
                ui.add_space(22.);
                self.matches = hits.len();
                if !hits.is_empty() {
                    self.match_index %= hits.len();
                    let r = hits[self.match_index];
                    ui.painter().rect_stroke(
                        r.expand(3.),
                        6.,
                        Stroke::new(1.5_f32, Color32::from_rgb(185, 136, 60)),
                        StrokeKind::Outside,
                    );
                    if self.scroll_match {
                        ui.scroll_to_rect(r, Some(Align::Center));
                    }
                }
                self.scroll_match = false;
            });
        self.copied = copied;
    }
}

fn paragraph(ui: &mut Ui, text: &str, color: Color32) {
    let mut job = egui::text::LayoutJob::simple(
        text.into(),
        FontId::proportional(15.),
        color,
        ui.available_width(),
    );
    if let Some(section) = job.sections.first_mut() {
        section.format.line_height = Some(25.5);
    }
    ui.add(Label::new(job).wrap().selectable(true));
}

fn chevron(ui: &Ui, pt: Pos2, color: Color32) {
    ui.painter().add(Shape::line(
        vec![
            pt + vec2(-3., -1.5),
            pt + vec2(0., 1.5),
            pt + vec2(3., -1.5),
        ],
        Stroke::new(1_f32, color),
    ));
}
fn small_button(ui: &mut Ui, s: &str, hint: &str) -> Response {
    ui.add_sized(
        [26., 26.],
        Button::new(RichText::new(s).size(15.)).frame(false),
    )
    .on_hover_text(hint)
}

fn side_label(ui: &mut Ui, text: &str, color: Color32) {
    let (r, res) = ui.allocate_exact_size(vec2(ui.available_width(), 28.), Sense::hover());
    paint_label(ui, r, text, color);
    res.on_hover_text(text);
}
fn paint_label(ui: &Ui, r: Rect, text: &str, color: Color32) {
    let mut job =
        egui::text::LayoutJob::simple_singleline(text.into(), FontId::proportional(14.), color);
    job.wrap.max_width = r.width() - 16.;
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let galley = ui.painter().layout_job(job);
    ui.painter().galley(
        r.left_center() + vec2(8., -galley.size().y * 0.5),
        galley,
        color,
    );
}
fn app_symbol(ui: &Ui, p: Pos2, i: usize, color: Color32) {
    let pen = Stroke::new(1_f32, color);
    let line = |a: f32, b: f32, x: f32, y: f32| {
        ui.painter()
            .line_segment([p + vec2(a, b), p + vec2(x, y)], pen);
    };
    ui.painter().rect_stroke(
        Rect::from_center_size(p, vec2(12., 11.)),
        1.,
        pen,
        StrokeKind::Inside,
    );
    match i {
        0 | 1 => {
            line(0., -5., 0., 5.);
            if i == 1 {
                line(2., -2., 4., -2.);
                line(2., 1., 4., 1.);
            }
        }
        2 => {
            line(-5., -2., 5., -2.);
            line(-3., -7., -3., -4.);
            line(3., -7., 3., -4.);
        }
        3 => {
            line(-5., -1., 5., -1.);
            line(-5., 2., 5., 2.);
            line(0., -1., 0., 5.);
        }
        _ => {
            line(-3., 3., 3., -3.);
            line(-3., 3., -1., 3.);
        }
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

impl eframe::App for App {
    fn update(&mut self, ctx: &Context, _frame: &mut eframe::Frame) {
        self.draw(ctx);
    }
}

impl App {
    fn draw(&mut self, ctx: &Context) {
        self.reader.poll();
        if !self.sessions_open
            && let Some(i) = self.keyboard(ctx)
        {
            self.find.clear();
            self.copied = None;
            self.reader.select(i, 0);
        }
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
        if ctx.input_mut(|i| {
            i.consume_key(Modifiers::COMMAND, Key::F)
                || i.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::K)
        }) {
            self.sessions_open = true;
            self.focus_search = true;
        }
        let c = self.theme;
        if !self.collapsed {
            SidePanel::left("browser")
                .exact_width(if ctx.content_rect().width() < 900. {
                    224.
                } else {
                    280.
                })
                .resizable(false)
                .frame(Frame::new().fill(c.rail).inner_margin(Margin {
                    left: 11,
                    right: 10,
                    top: 24,
                    bottom: 5,
                }))
                .show(ctx, |ui| self.sidebar(ui));
        }
        TopBottomPanel::top("toolbar")
            .show_separator_line(false)
            .exact_height(44.)
            .frame(
                Frame::new()
                    .fill(c.bar)
                    .inner_margin(Margin::symmetric(18, 8)),
            )
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| self.toolbar(ui));
            });
        TopBottomPanel::bottom("tools")
            .show_separator_line(false)
            .frame(Frame::new().fill(c.canvas).inner_margin(Margin {
                left: 30,
                right: 30,
                top: 8,
                bottom: 16,
            }))
            .show(ctx, |ui| self.footer(ui));
        CentralPanel::default()
            .frame(
                Frame::new()
                    .fill(c.canvas)
                    .inner_margin(Margin::symmetric(30, 0)),
            )
            .show(ctx, |ui| {
                if self.reader.sessions.items.is_empty() || self.reader.error.is_some() {
                    ui.add_space(32.);
                }
                self.messages(ui)
            });
        if self.help {
            let mut open = true;
            Window::new(self.t("Archimedes Reader", "Archimedes 阅读器"))
                .collapsible(false)
                .resizable(false)
                .open(&mut open)
                .show(ctx, |ui| {
                    ui.label(self.t(
                        "This build opens research conversations in read-only mode.",
                        "此版本以只读模式打开研究会话。",
                    ));
                    ui.label(self.t(
                        "Use the full desktop app for Research Apps and new messages.",
                        "科研应用和发送消息请使用完整版。",
                    ));
                    ui.separator();
                    ui.label(self.t(
                        "Ctrl / Cmd + O    Open workspace",
                        "Ctrl / Cmd + O    打开工作区",
                    ));
                    ui.label(self.t(
                        "Ctrl / Cmd + F    Search sessions",
                        "Ctrl / Cmd + F    搜索会话",
                    ));
                    ui.label(self.t("Alt + ↑ / ↓    Switch sessions", "Alt + ↑ / ↓    切换会话"));
                    ui.label(self.t("Ctrl / Cmd + R    Reload", "Ctrl / Cmd + R    重新加载"));
                });
            self.help = open;
        }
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
        assert!(app.sessions_open);
        assert_eq!(app.reader.filter, "runs paired");
        app.search_due = Some(Instant::now());
        frame(&mut app, &ctx, vec![]);
        settle(&mut app, &ctx);
        assert_eq!(app.reader.sessions.items.len(), 1);
        assert_eq!(app.reader.sessions.items[0].id, "metrics");
        assert_eq!(app.reader.selected, 0);
    }
}
