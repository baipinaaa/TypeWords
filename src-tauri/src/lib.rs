use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::http::{Request as HttpRequest, Response as HttpResponse, StatusCode};
use tauri::ipc::Response;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

const MAIN_LABEL: &str = "main";
const TOGGLE_SHORTCUT: &str = "ctrl+alt+w";

/// Windows：以「不创建控制台窗口」的方式启动子进程。
/// sherpa-onnx-offline-tts.exe 是控制台程序，不加这个标志每次发音都会闪一个 cmd 窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 桌面版离线发音：内置 Kokoro-82M（sherpa-onnx 的 kokoro-multi-lang-v1_0 模型），
/// 只保留英式英语音色（sid 20–27），默认 bf_emma（sid 21）。
const KOKORO_MODEL_ID: &str = "kokoro-multi-lang-v1_0";
const KOKORO_DEFAULT_SPEED: i32 = 165;
const KOKORO_MAX_CHARS: usize = 4000;
/// kokoro-multi-lang-v1_0 的英式音色 sid：20=bf_alice 21=bf_emma 22=bf_isabella 23=bf_lily
/// 24=bm_daniel 25=bm_fable 26=bm_george 27=bm_lewis
const KOKORO_MIN_SID: i32 = 20;
const KOKORO_MAX_SID: i32 = 27;
const KOKORO_DEFAULT_SID: i32 = 21;

fn kokoro_root(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("resources").join("kokoro"));
        candidates.push(dir.join("kokoro"));
    }
    #[cfg(debug_assertions)]
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("kokoro"),
    );
    for dir in candidates {
        if dir.join("sherpa-onnx-offline-tts.exe").exists() && dir.join("model.onnx").exists() {
            return Ok(dir);
        }
    }
    Err("未找到内置的 Kokoro 语音引擎（resources/kokoro）".to_string())
}

/// sherpa-onnx 内部的 espeak-ng 用单字节 fopen 打开 data 文件与输出文件，路径含非英文字符时
/// 可能报 `Illegal byte sequence`。这里不做任何复制，直接校验路径并要求安装到纯英文目录。
fn require_ascii(path: &Path, what: &str) -> Result<(), String> {
    if path.to_string_lossy().is_ascii() {
        Ok(())
    } else {
        Err(format!(
            "{what} 路径含非英文字符，离线发音要求把程序安装到纯英文路径：{}",
            path.display()
        ))
    }
}

/// 语音链路的诊断日志：写到 `<app_cache_dir>/tts.log`，一次性回答
/// 「前端到底有没有调用合成、失败在哪一步」。最多保留最近 200KB。
fn tts_log(app: &AppHandle, line: &str) {
    let Ok(dir) = app.path().app_cache_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("tts.log");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 200 * 1024 {
            let _ = std::fs::remove_file(&path);
        }
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "[{secs}] {line}");
    }
}

fn tts_preview(text: &str) -> String {
    let mut preview: String = text.chars().take(48).collect();
    if text.chars().count() > 48 {
        preview.push('…');
    }
    preview
}

/// 合成中间文件路径（唯一名，避免并发互相覆盖）
fn temp_wav_path(dir: &Path, tag: &str, key: u64) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    dir.join(format!("{tag}-{key:016x}-{nanos}.wav"))
}

fn kokoro_cache_key(text: &str, speed: i32, sid: i32) -> u64 {
    let mut hasher = DefaultHasher::new();
    KOKORO_MODEL_ID.hash(&mut hasher);
    sid.hash(&mut hasher);
    speed.hash(&mut hasher);
    text.hash(&mut hasher);
    hasher.finish()
}

fn synthesize_kokoro_wav(
    root: &Path,
    text: &str,
    speed: i32,
    sid: i32,
    out_wav: &Path,
) -> Result<(), String> {
    // 语速基准：165 wpm ≈ speed 1.0（与网页版 TTS 的 rate=1 对齐）
    let rate = (speed as f32 / KOKORO_DEFAULT_SPEED as f32).clamp(0.5, 2.0);
    // 文本以 '-' 开头时会被当成命令行选项，前置一个空格规避
    let payload = if text.starts_with('-') {
        format!(" {text}")
    } else {
        text.to_string()
    };
    let mut command = Command::new(root.join("sherpa-onnx-offline-tts.exe"));
    command
        .arg("--debug=0")
        .arg(format!("--kokoro-model={}", root.join("model.onnx").display()))
        .arg(format!("--kokoro-voices={}", root.join("voices.bin").display()))
        .arg(format!("--kokoro-tokens={}", root.join("tokens.txt").display()))
        .arg(format!(
            "--kokoro-data-dir={}",
            root.join("espeak-ng-data").display()
        ))
        .arg(format!(
            "--kokoro-lexicon={}",
            root.join("lexicon-gb-en.txt").display()
        ))
        .arg("--num-threads=2")
        .arg(format!("--sid={sid}"))
        .arg(format!("--speed={rate:.3}"))
        .arg(format!("--output-filename={}", out_wav.display()))
        .arg(&payload)
        .current_dir(root);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = command
        .output()
        .map_err(|err| format!("启动 sherpa-onnx-offline-tts 失败: {err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!(
            "sherpa-onnx-offline-tts 退出码 {:?}: {stderr}",
            output.status.code()
        ));
    }
    if !out_wav.exists() {
        return Err("sherpa-onnx-offline-tts 未生成音频文件".to_string());
    }
    Ok(())
}

/// 用内置 Kokoro-82M 合成语音并返回 WAV 字节（前端用 Blob 播放，不落盘到用户可见目录）
#[tauri::command]
async fn kokoro_speak(
    app: AppHandle,
    text: String,
    speed: Option<i32>,
    sid: Option<i32>,
) -> Result<Response, String> {
    let mut text = text.trim().to_string();
    if text.is_empty() {
        return Err("文本为空".to_string());
    }
    if text.chars().count() > KOKORO_MAX_CHARS {
        text = text.chars().take(KOKORO_MAX_CHARS).collect();
    }
    let speed = speed.unwrap_or(KOKORO_DEFAULT_SPEED).clamp(80, 450);
    let sid = sid
        .unwrap_or(KOKORO_DEFAULT_SID)
        .clamp(KOKORO_MIN_SID, KOKORO_MAX_SID);
    tts_log(
        &app,
        &format!(
            "kokoro call speed={speed} sid={sid} text={}",
            tts_preview(&text)
        ),
    );

    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|err| format!("无法定位缓存目录: {err}"))?
        .join("kokoro-wav");
    std::fs::create_dir_all(&cache_dir).map_err(|err| format!("创建缓存目录失败: {err}"))?;

    let cache_key = kokoro_cache_key(&text, speed, sid);
    let wav_path = cache_dir.join(format!("{cache_key:016x}.wav"));
    if wav_path.exists() {
        if let Ok(bytes) = std::fs::read(&wav_path) {
            if !bytes.is_empty() {
                return Ok(Response::new(bytes));
            }
        }
    }

    let root = kokoro_root(&app)?;
    require_ascii(&root, "Kokoro 语音资源")?;
    require_ascii(&cache_dir, "发音缓存目录")?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let tmp_wav = temp_wav_path(&cache_dir, "kokoro", cache_key);
        synthesize_kokoro_wav(&root, &text, speed, sid, &tmp_wav)?;
        let bytes = std::fs::read(&tmp_wav).map_err(|err| format!("读取音频失败: {err}"))?;
        if bytes.is_empty() {
            let _ = std::fs::remove_file(&tmp_wav);
            return Err("Kokoro 输出为空".to_string());
        }
        if std::fs::rename(&tmp_wav, &wav_path).is_err() {
            let _ = std::fs::copy(&tmp_wav, &wav_path);
            let _ = std::fs::remove_file(&tmp_wav);
        }
        Ok::<Vec<u8>, String>(bytes)
    })
    .await;
    let bytes = match bytes {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(err)) => {
            tts_log(&app, &format!("kokoro fail: {err}"));
            return Err(err);
        }
        Err(err) => {
            let message = format!("语音合成任务异常: {err}");
            tts_log(&app, &format!("kokoro fail: {message}"));
            return Err(message);
        }
    };
    tts_log(&app, &format!("kokoro ok bytes={}", bytes.len()));

    Ok(Response::new(bytes))
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("TypeWords")
        .menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

/// 独立数据包（<exe 目录>/resources/dicts 或 <exe 目录>/dicts）的根目录。
/// 词典与文章不再打进程序主体，而是由用户把 `dicts` 数据包解压到程序目录。
fn dicts_root(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("resources").join("dicts"));
        candidates.push(dir.join("dicts"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("resources").join("dicts"));
            candidates.push(parent.join("dicts"));
        }
    }
    #[cfg(debug_assertions)]
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("public")
            .join("dicts"),
    );
    candidates.into_iter().find(|dir| dir.is_dir())
}

/// 轻量 percent-decode（官方词典/文章文件名均为 ASCII）。
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn dict_http_response(status: StatusCode, content_type: &str, body: Vec<u8>) -> HttpResponse<Vec<u8>> {
    HttpResponse::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        .header("Access-Control-Allow-Headers", "*")
        .header("Cache-Control", "public, max-age=86400")
        .body(body)
        .unwrap_or_else(|_| HttpResponse::new(Vec::new()))
}

/// 自定义协议 `dict://`（Windows 上即 `http://dict.localhost/`）：只读提供独立数据包里的
/// `/dicts/en/word/*.json` 与 `/dicts/en/article/*.json`，不暴露目录以外的文件。
fn handle_dict_protocol(app: &AppHandle, request: &HttpRequest<Vec<u8>>) -> HttpResponse<Vec<u8>> {
    let method = request.method().as_str();
    if method == "OPTIONS" {
        return dict_http_response(StatusCode::NO_CONTENT, "text/plain", Vec::new());
    }
    if method != "GET" && method != "HEAD" {
        return dict_http_response(
            StatusCode::METHOD_NOT_ALLOWED,
            "text/plain; charset=utf-8",
            b"method not allowed".to_vec(),
        );
    }
    let decoded = percent_decode(request.uri().path());
    let rel = match decoded.strip_prefix("/dicts/") {
        Some(rest) if !rest.is_empty() => rest.to_string(),
        _ => {
            return dict_http_response(
                StatusCode::NOT_FOUND,
                "text/plain; charset=utf-8",
                b"not found".to_vec(),
            )
        }
    };
    let safe = rel.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/')
    }) && !rel
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..");
    if !safe {
        return dict_http_response(
            StatusCode::BAD_REQUEST,
            "text/plain; charset=utf-8",
            b"bad path".to_vec(),
        );
    }
    let Some(root) = dicts_root(app) else {
        return dict_http_response(
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            format!("未找到词典数据目录 resources/dicts（请把 dicts 数据包解压到程序所在目录: {rel}").into_bytes(),
        );
    };
    let full = root.join(&rel);
    match std::fs::read(&full) {
        Ok(bytes) => {
            let body = if method == "HEAD" { Vec::new() } else { bytes };
            dict_http_response(StatusCode::OK, "application/json; charset=utf-8", body)
        }
        Err(_) => dict_http_response(
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            format!("未找到词典数据文件: {rel}").into_bytes(),
        ),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![kokoro_speak])
        .register_uri_scheme_protocol("dict", |ctx, request| {
            handle_dict_protocol(ctx.app_handle(), &request)
        })
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            setup_tray(app)?;
            app.handle().global_shortcut().register(TOGGLE_SHORTCUT)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_LABEL {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
