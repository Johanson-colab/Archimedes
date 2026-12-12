use eframe::egui;
use std::{path::PathBuf, sync::OnceLock};

#[cfg(target_os = "macos")]
const FILES: &[(&str, u32)] = &[
    ("Hiragino Sans GB.ttc", 0),
    ("Supplemental/AppleGothic.ttf", 0),
    ("STHeiti Light.ttc", 1),
    ("AppleSDGothicNeo.ttc", 0),
];

#[cfg(target_os = "windows")]
const FILES: &[(&str, u32)] = &[
    ("msyh.ttc", 0),
    ("malgun.ttf", 0),
    ("YuGothM.ttc", 0),
    ("meiryo.ttc", 0),
    ("msjh.ttc", 0),
    ("simsun.ttc", 0),
];

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const FILES: &[(&str, u32)] = &[
    // The Simplified Chinese face is at index 2 in the Noto Sans CJK collection.
    ("opentype/noto/NotoSansCJK-Regular.ttc", 2),
    ("google-noto-sans-cjk-fonts/NotoSansCJK-Regular.ttc", 2),
    ("google-noto-cjk/NotoSansCJK-Regular.ttc", 2),
    ("noto-cjk/NotoSansCJK-Regular.ttc", 2),
    ("noto/NotoSansCJK-Regular.ttc", 2),
    ("truetype/wqy/wqy-microhei.ttc", 0),
    ("truetype/wqy/wqy-zenhei.ttc", 0),
    ("truetype/nanum/NanumGothic.ttf", 0),
];

fn font_root() -> PathBuf {
    #[cfg(target_os = "macos")]
    let root = PathBuf::from("/System/Library/Fonts");
    #[cfg(target_os = "windows")]
    let root = PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(|| r"C:\Windows".into()))
        .join("Fonts");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let root = PathBuf::from("/usr/share/fonts");

    root
}

fn load() -> Vec<(Vec<u8>, u32)> {
    let root = font_root();
    let mut missing = vec!['汉', '語', 'あ', '한'];
    let mut fonts = Vec::new();
    for &(file, index) in FILES {
        let Ok(bytes) = std::fs::read(root.join(file)) else {
            continue;
        };
        let Ok(face) = ttf_parser::Face::parse(&bytes, index) else {
            continue;
        };
        let before = missing.len();
        missing.retain(|&ch| face.glyph_index(ch).is_none());
        if missing.len() < before {
            fonts.push((bytes, index));
        }
        if missing.is_empty() {
            break;
        }
    }
    fonts
}

fn named(name: &'static str) -> egui::FontFamily {
    egui::FontFamily::Name(name.into())
}

pub fn strong(size: f32) -> egui::FontId {
    egui::FontId::new(size, named("strong"))
}

pub fn install(ctx: &egui::Context) {
    // Borrow system font bytes so egui need not clone whole collections when it builds its atlas.
    static FONTS: OnceLock<Vec<(Vec<u8>, u32)>> = OnceLock::new();
    let mut defs = egui::FontDefinitions::default();
    for (i, (bytes, index)) in FONTS.get_or_init(load).iter().enumerate() {
        let mut face = egui::FontData::from_static(bytes);
        face.index = *index;
        let key = format!("cjk-{i}");
        defs.font_data.insert(key.clone(), face.into());
        for family in defs.families.values_mut() {
            family.insert((1 + i).min(family.len()), key.clone());
        }
    }
    for (name, bytes) in [
        (
            "Geist",
            include_bytes!("../fonts/Geist-Regular.ttf").as_slice(),
        ),
        (
            "Geist SemiBold",
            include_bytes!("../fonts/Geist-SemiBold.ttf").as_slice(),
        ),
    ] {
        defs.font_data
            .insert(name.into(), egui::FontData::from_static(bytes).into());
    }
    let regular = defs
        .families
        .entry(egui::FontFamily::Proportional)
        .or_default();
    regular.insert(0, "Geist".into());
    let mut heading = regular.clone();
    heading.insert(0, "Geist SemiBold".into());
    defs.families.insert(named("strong"), heading);
    ctx.set_fonts(defs);
}
