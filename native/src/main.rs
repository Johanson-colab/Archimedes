#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod fonts;
mod reader;
mod view;

use eframe::egui;
use std::path::PathBuf;

fn main() -> eframe::Result {
    let mut root = None;
    let mut dark = None;
    let mut zh = false;
    for arg in std::env::args_os().skip(1) {
        match arg.to_str() {
            Some("--dark") => dark = Some(true),
            Some("--light") => dark = Some(false),
            Some("--zh") => zh = true,
            Some("--help" | "-h") => {
                println!("archimedes-native [--zh] [--light|--dark] [workspace-folder]");
                return Ok(());
            }
            _ => root = Some(PathBuf::from(arg)),
        }
    }
    let icon =
        eframe::icon_data::from_png_bytes(include_bytes!("../../electron/assets/app-icon-256.png"))
            .expect("bundled Archimedes icon");
    let viewport = egui::ViewportBuilder::default()
        .with_icon(icon)
        .with_inner_size([1080., 728.])
        .with_min_inner_size([720., 490.]);
    eframe::run_native(
        "Archimedes Reader",
        eframe::NativeOptions {
            viewport,
            ..Default::default()
        },
        Box::new(move |cc| {
            fonts::install(&cc.egui_ctx);
            let dark = dark.unwrap_or_else(|| cc.egui_ctx.style().visuals.dark_mode);
            Ok(Box::new(view::App::new(
                cc.egui_ctx.clone(),
                root,
                dark,
                zh,
            )))
        }),
    )
}
