use base64::Engine as _;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

fn sanitize(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn books_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("books");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn signing_key_path() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|v| !v.is_empty()))?;
    Some(PathBuf::from(home).join(".tauri").join("book-reader.key"))
}

/// Updater signing key, so sync backups can carry it to a new machine.
/// Returns None when no key exists yet (web build / fresh install).
#[tauri::command]
fn read_signing_key() -> Option<String> {
    let path = signing_key_path()?;
    std::fs::read_to_string(path).ok()
}

/// Restores the updater signing key from a sync backup.
#[tauri::command]
fn write_signing_key(content: String) -> Result<(), String> {
    // Tauri's signer writes the key file base64-encoded (minisign text
    // wrapped in base64), so accept both the raw and encoded forms.
    let trimmed = content.trim();
    if !trimmed.starts_with("untrusted comment:") && !trimmed.starts_with("dW50cnVzdGVk") {
        return Err("not a minisign private key".to_string());
    }
    let path = signing_key_path().ok_or_else(|| "no home directory".to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

fn safe_path(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    let clean = sanitize(name);
    if clean.is_empty() || clean == "." || clean == ".." {
        return Err("invalid book file name".to_string());
    }
    Ok(books_dir(app)?.join(clean))
}

/// Save a book file (base64-encoded) into <app_data>/books/<sanitized-id>_<content-hash>.<ext>.
/// The content hash suffix prevents distinct books whose sanitized ids
/// collide (same name+size) from overwriting each other.
/// Returns the stored file name to keep in the library entry.
#[tauri::command]
fn save_book_file(
    app: tauri::AppHandle,
    book_id: String,
    ext: String,
    data: String,
) -> Result<String, String> {
    let ext = sanitize(&ext);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| e.to_string())?;
    // FNV-1a 64 over the payload (dependency-free content fingerprint)
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in &bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let stored = format!("{}_{:016x}.{}", sanitize(&book_id), hash, ext).replace("..", "_");
    let path = safe_path(&app, &stored)?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(stored)
}

/// Read a previously saved book file, returned base64-encoded.
#[tauri::command]
fn read_book_file(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let path = safe_path(&app, &name)?;
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
fn delete_book_file(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let path = safe_path(&app, &name)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn clear_books(app: tauri::AppHandle) -> Result<(), String> {
    let dir = books_dir(&app)?;
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.is_file() {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

// ---------- OPDS server (share own library as an OPDS feed) ----------

struct OpdsServerHandle {
    shutdown: Arc<AtomicBool>,
    addr: String,
    port: u16,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[derive(Default)]
struct OpdsState {
    entries: Arc<Mutex<Vec<serde_json::Value>>>,
    server: Mutex<Option<OpdsServerHandle>>,
}

#[tauri::command]
fn set_opds_snapshot(state: tauri::State<OpdsState>, entries: Vec<serde_json::Value>) {
    *state.entries.lock().unwrap() = entries;
}

fn local_ip_string() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".to_string()
}

#[tauri::command]
fn start_opds_server(
    app: tauri::AppHandle,
    state: tauri::State<OpdsState>,
    port: u16,
) -> Result<String, String> {
    {
        let srv = state.server.lock().unwrap();
        if let Some(h) = srv.as_ref() {
            return Ok(h.addr.clone());
        }
    }
    let listener = TcpListener::bind(("0.0.0.0", port))
        .map_err(|e| format!("порт {port} недоступен: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let dir = books_dir(&app)?;
    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown2 = shutdown.clone();
    let snapshot = state.entries.clone();
    let thread = std::thread::spawn(move || {
        while !shutdown2.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let entries = snapshot.clone();
                    let dir2 = dir.clone();
                    std::thread::spawn(move || handle_opds_client(stream, entries, dir2));
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }
    });
    let addr = format!("http://{}:{}/opds", local_ip_string(), port);
    *state.server.lock().unwrap() = Some(OpdsServerHandle {
        shutdown,
        addr: addr.clone(),
        port,
        thread: Some(thread),
    });
    Ok(addr)
}

#[tauri::command]
fn stop_opds_server(state: tauri::State<OpdsState>) -> Result<(), String> {
    let mut handle = state.server.lock().unwrap().take();
    if let Some(h) = handle.as_mut() {
        h.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", h.port));
        if let Some(t) = h.thread.take() {
            let _ = t.join();
        }
    }
    Ok(())
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn percent_encode_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => { out.push(b' '); i += 1; }
            b => { out.push(b); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn rfc3339_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    rfc3339_from_unix(secs)
}

fn rfc3339_from_unix(secs: i64) -> String {
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", year, month, d, h, m, s)
}

fn mime_for_file(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "epub" => "application/epub+zip",
        "mobi" => "application/x-mobipocket-ebook",
        "azw" | "azw3" | "kf8" => "application/vnd.amazon.ebook",
        "pdf" => "application/pdf",
        "djvu" | "djv" => "image/vnd.djvu",
        "cbz" => "application/zip",
        "cbr" => "application/vnd.comicbook-rar",
        "cb7" => "application/x-cb7",
        "doc" => "application/msword",
        "cbt" => "application/x-tar",
        "txt" | "md" => "text/plain; charset=utf-8",
        "fb2" => "application/x-fictionbook+xml",
        "html" | "htm" | "xhtml" => "text/html; charset=utf-8",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "rtf" => "application/rtf",
        _ => "application/octet-stream",
    }
}

fn opds_root_feed() -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<feed xmlns=\"http://www.w3.org/2005/Atom\" xmlns:opds=\"http://opds-spec.org/2010/catalog\">\n<title>book-reader — библиотека</title>\n<id>urn:book-reader:root</id>\n<updated>{}</updated>\n<link rel=\"self\" href=\"/opds\" type=\"application/atom+xml;profile=opds-catalog\"/>\n<link rel=\"start\" href=\"/opds/books\" type=\"application/atom+xml;profile=opds-catalog\" title=\"Все книги\"/>\n<link rel=\"search\" href=\"/opds/search?q={{searchTerms}}\" type=\"application/atom+xml;profile=opds-catalog\" title=\"Поиск\"/>\n</feed>",
        rfc3339_now()
    )
}

fn opds_books_feed(entries: &[serde_json::Value], query: Option<&str>) -> String {
    let now = rfc3339_now();
    let mut xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<feed xmlns=\"http://www.w3.org/2005/Atom\" xmlns:opds=\"http://opds-spec.org/2010/catalog\" xmlns:dcterms=\"http://purl.org/dc/terms/\">\n<title>book-reader — книги</title>\n<id>urn:book-reader:books</id>\n<updated>{now}</updated>\n<link rel=\"self\" href=\"/opds/books\" type=\"application/atom+xml;profile=opds-catalog\"/>\n<link rel=\"search\" href=\"/opds/search?q={{searchTerms}}\" type=\"application/atom+xml;profile=opds-catalog\" title=\"Поиск\"/>\n"
    );
    let q = query.map(|s| s.to_lowercase());
    for e in entries {
        let title = e.get("title").and_then(|v| v.as_str()).unwrap_or("Без названия");
        let author = e.get("author").and_then(|v| v.as_str()).unwrap_or("");
        let file_name = e.get("fileName").and_then(|v| v.as_str()).unwrap_or("");
        if let Some(q) = &q {
            let hay = format!("{title} {author} {file_name}").to_lowercase();
            if !hay.contains(q.as_str()) {
                continue;
            }
        }
        let id = e.get("id").and_then(|v| v.as_str()).unwrap_or(title);
        let updated_ms = e.get("updatedAt").and_then(|v| v.as_i64())
            .or_else(|| e.get("addedAt").and_then(|v| v.as_i64())).unwrap_or(0);
        let updated = if updated_ms > 0 { rfc3339_from_unix(updated_ms / 1000) } else { now.clone() };
        xml.push_str("<entry>\n");
        xml.push_str(&format!("<id>{}</id>\n", xml_escape(id)));
        xml.push_str(&format!("<title>{}</title>\n", xml_escape(title)));
        if !author.is_empty() {
            xml.push_str(&format!("<author><name>{}</name></author>\n", xml_escape(author)));
        }
        xml.push_str(&format!("<updated>{}</updated>\n", updated));
        xml.push_str(&format!("<dcterms:issued>{}</dcterms:issued>\n", updated));
        if let Some(fp) = e.get("filePath").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            let href = format!("/opds/files/{}", percent_encode_segment(fp));
            xml.push_str(&format!(
                "<link rel=\"http://opds-spec.org/acquisition\" href=\"{}\" type=\"{}\" title=\"Скачать\"/>\n",
                xml_escape(&href),
                mime_for_file(fp)
            ));
        }
        xml.push_str("</entry>\n");
    }
    xml.push_str("</feed>");
    xml
}

fn opds_respond(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_opds_client(
    mut stream: TcpStream,
    entries_arc: Arc<Mutex<Vec<serde_json::Value>>>,
    books_dir: PathBuf,
) {
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return;
    }
    let req = String::from_utf8_lossy(&buf[..n]).to_string();
    let first = req.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let _method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("/");
    let (path, query) = match raw_path.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (raw_path.to_string(), String::new()),
    };

    if path == "/opds" || path == "/opds/" {
        let body = opds_root_feed();
        opds_respond(&mut stream, "200 OK", "application/atom+xml; charset=utf-8", body.as_bytes());
        return;
    }
    if path == "/opds/books" || path.starts_with("/opds/search") {
        let q = query
            .split('&')
            .find_map(|kv| kv.strip_prefix("q="))
            .map(|v| percent_decode(v));
        let entries = entries_arc.lock().unwrap().clone();
        let body = opds_books_feed(&entries, q.as_deref());
        opds_respond(&mut stream, "200 OK", "application/atom+xml; charset=utf-8", body.as_bytes());
        return;
    }
    if let Some(name) = path.strip_prefix("/opds/files/") {
        let clean = sanitize(&percent_decode(name));
        let file_path = books_dir.join(&clean);
        match std::fs::read(&file_path) {
            Ok(bytes) => {
                let mime = mime_for_file(&clean);
                opds_respond(&mut stream, "200 OK", mime, &bytes);
            }
            Err(_) => opds_respond(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"not found"),
        }
        return;
    }
    opds_respond(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"not found");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
      }
    }))
    .manage(OpdsState::default())
    .plugin(tauri_plugin_window_state::Builder::default().build())
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .invoke_handler(tauri::generate_handler![
      save_book_file,
      read_book_file,
      delete_book_file,
      clear_books,
      set_opds_snapshot,
      start_opds_server,
      stop_opds_server,
      read_signing_key,
      write_signing_key
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
