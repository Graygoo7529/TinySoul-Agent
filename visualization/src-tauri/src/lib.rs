mod local_store;

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, WindowEvent};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

struct DesktopShellState {
    close_to_tray: AtomicBool,
    quitting: AtomicBool,
}

impl Default for DesktopShellState {
    fn default() -> Self {
        Self {
            close_to_tray: AtomicBool::new(true),
            quitting: AtomicBool::new(false),
        }
    }
}

impl DesktopShellState {
    fn should_hide_on_close(&self) -> bool {
        !self.quitting.load(Ordering::SeqCst) && self.close_to_tray.load(Ordering::SeqCst)
    }
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, DesktopShellState>, enabled: bool) {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
fn get_close_to_tray(state: State<'_, DesktopShellState>) -> bool {
    state.close_to_tray.load(Ordering::SeqCst)
}

fn restore_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[derive(Deserialize, Debug)]
struct ExportFileInput {
    path: String,
    contents: String,
}

#[tauri::command]
fn write_export_archive(
    archive_path: String,
    files: Vec<ExportFileInput>,
) -> Result<String, String> {
    let archive = PathBuf::from(&archive_path);
    if archive.as_os_str().is_empty() {
        return Err("The export archive path is empty".to_string());
    }
    let parent = archive
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        return Err("The chosen export location does not exist".to_string());
    }
    if files.is_empty() {
        return Err("The trace export has no files".to_string());
    }
    let mut paths = HashSet::new();
    for file in &files {
        let relative = Path::new(&file.path);
        if relative.as_os_str().is_empty()
            || relative.is_absolute()
            || relative
                .components()
                .any(|component| matches!(component, std::path::Component::ParentDir))
            || !paths.insert(file.path.replace('\\', "/"))
        {
            return Err(format!("Invalid or duplicate export path: {}", file.path));
        }
    }
    let file_name = archive
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("turn-trace.zip");
    let temporary = parent.join(format!(".{file_name}.tinysoul.tmp"));
    let result = (|| -> Result<(), String> {
        let handle = fs::File::create(&temporary)
            .map_err(|error| format!("Cannot create temporary export archive: {error}"))?;
        let mut writer = ZipWriter::new(handle);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for file in &files {
            let path = file.path.replace('\\', "/");
            writer
                .start_file(path, options)
                .map_err(|error| format!("Cannot add export file: {error}"))?;
            writer
                .write_all(file.contents.as_bytes())
                .map_err(|error| format!("Cannot write export file: {error}"))?;
        }
        writer
            .finish()
            .map_err(|error| format!("Cannot finish export archive: {error}"))?;
        if archive.exists() {
            fs::remove_file(&archive)
                .map_err(|error| format!("Cannot replace existing export archive: {error}"))?;
        }
        fs::rename(&temporary, &archive)
            .map_err(|error| format!("Cannot finalize export archive: {error}"))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result?;
    Ok(archive.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(DesktopShellState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let show_item =
                MenuItem::with_id(app, "tray_show", "显示主窗口", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "tray_quit", "退出 TinySoul", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &separator, &quit_item])?;

            let mut builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("TinySoul")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "tray_show" => restore_main_window(app),
                    "tray_quit" => {
                        if let Some(state) = app.try_state::<DesktopShellState>() {
                            state.quitting.store(true, Ordering::SeqCst);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        restore_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }
            let _ = builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let state = window.state::<DesktopShellState>();
                    if state.should_hide_on_close() {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            write_export_archive,
            set_close_to_tray,
            get_close_to_tray,
            local_store::local_store_state,
            local_store::local_store_set_dir,
            local_store::local_store_read,
            local_store::local_store_write,
            local_store::local_store_list,
            local_store::local_store_remove,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TinySoul visualization");
}

#[cfg(test)]
mod tests {
    use super::{write_export_archive, DesktopShellState, ExportFileInput};
    use std::fs;
    use std::io::Read;
    use std::sync::atomic::Ordering;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::ZipArchive;

    #[test]
    fn close_to_tray_state_respects_toggle_and_explicit_quit() {
        let state = DesktopShellState::default();
        assert!(state.should_hide_on_close());
        state.close_to_tray.store(false, Ordering::SeqCst);
        assert!(!state.should_hide_on_close());
        state.close_to_tray.store(true, Ordering::SeqCst);
        state.quitting.store(true, Ordering::SeqCst);
        assert!(!state.should_hide_on_close());
    }

    #[test]
    fn writes_a_valid_archive_and_rejects_escape_paths() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("tinysoul-trace-export-{stamp}"));
        fs::create_dir_all(&directory).expect("create test directory");
        let archive = directory.join("trace.zip");
        let files = vec![ExportFileInput {
            path: "trace/manifest.json".to_string(),
            contents: "{\"ok\":true}".to_string(),
        }];
        let result = write_export_archive(archive.to_string_lossy().to_string(), files);
        assert!(result.is_ok());

        let bytes = fs::read(&archive).expect("read test archive");
        let mut reader = ZipArchive::new(std::io::Cursor::new(bytes)).expect("open test archive");
        let mut manifest = String::new();
        reader
            .by_name("trace/manifest.json")
            .expect("manifest entry")
            .read_to_string(&mut manifest)
            .expect("read manifest entry");
        assert_eq!(manifest, "{\"ok\":true}");

        let rejected = write_export_archive(
            directory.join("rejected.zip").to_string_lossy().to_string(),
            vec![ExportFileInput {
                path: "../outside.json".to_string(),
                contents: "no".to_string(),
            }],
        );
        assert!(rejected.is_err());
        fs::remove_dir_all(directory).expect("remove test directory");
    }
}
