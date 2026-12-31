import JSZip from "jszip";
import {
  inMemoryFiles,
  isTauri,
  listBookmarks,
  listCustomShelves,
  listEntries,
  listHighlights,
  loadStoredFile,
  mergeCustomShelves,
  mergeRemoteBookmarks,
  mergeRemoteEntries,
  mergeRemoteHighlights,
  type Bookmark,
  type Highlight,
  type LibraryEntry,
} from "./library";
import { loadSettings, saveSettings } from "./settings";

export type SyncProvider = "webdav" | "s3";

export interface SyncConfig {
  provider: SyncProvider;
  // WebDAV
  url: string; // base URL, e.g. https://webdav.yandex.ru or https://nextcloud.example/remote.php/dav/files/user
  username: string;
  password: string;
  // S3
  endpoint: string; // e.g. https://s3.amazonaws.com or http://localhost:9000
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  // common
  remotePath: string; // object/file path inside the storage, default book-reader/backup.zip
}

const LS_KEY = "sync:v1";

export const defaultSyncConfig: SyncConfig = {
  provider: "webdav",
  url: "",
  username: "",
  password: "",
  endpoint: "",
  bucket: "",
  region: "us-east-1",
  accessKey: "",
  secretKey: "",
  remotePath: "book-reader/backup.zip",
};

export function loadSyncConfig(): SyncConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { ...defaultSyncConfig, ...(JSON.parse(raw) as Partial<SyncConfig>) };
  } catch { /* ignore */ }
  return { ...defaultSyncConfig };
}

export function saveSyncConfig(cfg: SyncConfig) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch { /* ignore */ }
}

// ---------- HTTP (Tauri plugin-http bypasses CORS; web fallback uses fetch) ----------
async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isTauri()) {
    const mod: any = await import("@tauri-apps/plugin-http");
    return mod.fetch(url, init);
  }
  return fetch(url, init);
}

function basicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return `Basic ${btoa(bin)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

// ---------- WebDAV ----------
function webdavBase(cfg: SyncConfig): string {
  return cfg.url.replace(/\/+$/, "");
}

async function webdavMkcol(cfg: SyncConfig, relPath: string): Promise<void> {
  const base = webdavBase(cfg);
  const parts = relPath.split("/").filter(Boolean);
  let cur = "";
  // Create parent collections progressively (ignore 405 Method Not Allowed / 409)
  for (const part of parts.slice(0, -1)) {
    cur += `/${part}`;
    try {
      await httpFetch(`${base}${cur}`, { method: "MKCOL", headers: { Authorization: basicAuth(cfg.username, cfg.password) } });
    } catch { /* ignore */ }
  }
}

async function webdavPut(cfg: SyncConfig, relPath: string, data: Uint8Array): Promise<void> {
  await webdavMkcol(cfg, relPath);
  const res = await httpFetch(`${webdavBase(cfg)}/${relPath}`, {
    method: "PUT",
    headers: { Authorization: basicAuth(cfg.username, cfg.password), "Content-Type": "application/zip" },
    body: data as BodyInit,
  });
  if (!res.ok && res.status !== 201) throw new Error(`WebDAV PUT ${relPath}: HTTP ${res.status}`);
}

async function webdavGet(cfg: SyncConfig, relPath: string): Promise<ArrayBuffer | null> {
  const res = await httpFetch(`${webdavBase(cfg)}/${relPath}`, {
    method: "GET",
    headers: { Authorization: basicAuth(cfg.username, cfg.password) },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`WebDAV GET ${relPath}: HTTP ${res.status}`);
  return res.arrayBuffer();
}

// ---------- S3 (SigV4, path-style) ----------
async function sha256Hex(data: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
}

function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

async function s3Request(cfg: SyncConfig, method: string, key: string, body?: Uint8Array): Promise<Response> {
  const endpoint = cfg.endpoint.replace(/\/+$/, "");
  const url = `${endpoint}/${cfg.bucket}/${encodeKey(key)}`;
  const u = new URL(url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = "UNSIGNED-PAYLOAD";
  const headers: Record<string, string> = {
    host: u.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders = `host:${u.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const canonicalRequest = [method, u.pathname, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const kDate = await hmac(new TextEncoder().encode(`AWS4${cfg.secretKey}`), dateStamp);
  const kRegion = await hmac(kDate, cfg.region);
  const kService = await hmac(kRegion, "s3");
  const kSigning = await hmac(kService, "aws4_request");
  const sigBuf = await hmac(kSigning, stringToSign);
  const signature = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const auth = `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return httpFetch(url, {
    method,
    headers: { Authorization: auth, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate },
    body: body as BodyInit | undefined,
  });
}

// ---------- Backup archive ----------
export interface BackupManifest {
  version: number;
  exportedAt: number;
  entries: LibraryEntry[];
  bookmarks: Bookmark[];
  highlights?: Highlight[];
  shelves: string[];
  settings: ReturnType<typeof loadSettings>;
  positions: Record<string, string>;
  /** Titles of entries whose book file payload could not be included. */
  missingFiles?: string[];
  /** Updater signing key (minisign), so auto-update survives a machine move. */
  signingKey?: string;
}

export async function createBackupZip(
  onProgress?: (msg: string) => void
): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const entries = listEntries();
  const positions: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith("pdfpos:") || k.startsWith("progress:"))) {
        const v = localStorage.getItem(k);
        if (v) positions[k] = v;
      }
    }
  } catch { /* ignore */ }
  const zip = new JSZip();
  const missing: string[] = [];
  const withFiles = entries.filter((e) => e.filePath);
  for (let i = 0; i < withFiles.length; i++) {
    const e = withFiles[i];
    onProgress?.(`Упаковка книг: ${i + 1}/${withFiles.length} — ${e.title}`);
    const file = inMemoryFiles.get(e.id) ?? (await loadStoredFile(e));
    if (file) zip.file(`books/${e.filePath}`, file);
    else missing.push(e.title);
  }
  // Carry the updater signing key in the backup so auto-update keeps
  // working after restoring on a new machine (stored unencrypted in the
  // user's own WebDAV/S3 backup, same trust as the books themselves).
  let signingKey: string | undefined;
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      const k = await invoke<string | null>("read_signing_key");
      if (k) signingKey = k;
    }
  } catch { /* key backup is optional */ }
  const manifest: BackupManifest = {
    version: 1,
    exportedAt: Date.now(),
    entries,
    bookmarks: listBookmarks(),
    highlights: listHighlights(),
    shelves: listCustomShelves(),
    settings: loadSettings(),
    positions,
    missingFiles: missing,
    signingKey,
  };
  zip.file("manifest.json", JSON.stringify(manifest));
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
  return { bytes, missing };
}

export interface RestoreResult {
  entriesAdded: number;
  entriesUpdated: number;
  bookmarksAdded: number;
  booksRestored: number;
  /** Titles of entries skipped because their book file could not be restored. */
  skipped: string[];
}

export async function applyBackupZip(buf: ArrayBuffer, onProgress?: (msg: string) => void): Promise<RestoreResult> {
  const zip = await JSZip.loadAsync(buf);
  const manifestRaw = await zip.file("manifest.json")?.async("text");
  if (!manifestRaw) throw new Error("В архиве нет manifest.json — это не резервная копия book-reader");
  const manifest = JSON.parse(manifestRaw) as BackupManifest;

  // Restore book files first, so entries point at existing files.
  // Entries whose payload is absent AND not already stored locally are skipped (reported, not merged).
  let booksRestored = 0;
  const skipped: string[] = [];
  const kept: LibraryEntry[] = [];
  const invoke = isTauri() ? (await import("@tauri-apps/api/core")).invoke : null;
  for (const entry of manifest.entries) {
    if (!entry.filePath) { kept.push(entry); continue; }
    const zf = zip.file(`books/${entry.filePath}`);
    if (!zf) {
      const local = inMemoryFiles.get(entry.id) ?? (await loadStoredFile(entry));
      if (local) kept.push(entry);
      else skipped.push(entry.title);
      continue;
    }
    onProgress?.(`Восстановление книги: ${entry.title}`);
    const bytes = new Uint8Array(await zf.async("uint8array"));
    if (invoke) {
      const dot = entry.filePath.lastIndexOf(".");
      const bookId = dot > 0 ? entry.filePath.slice(0, dot) : entry.filePath;
      const ext = dot > 0 ? entry.filePath.slice(dot + 1) : "";
      try {
        const stored = await invoke("save_book_file", { bookId, ext, data: bytesToBase64(bytes) });
        if (typeof stored === "string" && stored) entry.filePath = stored;
        booksRestored++;
        kept.push(entry);
      } catch {
        skipped.push(entry.title);
      }
    } else {
      // Web: keep the file in memory so the book opens this session.
      inMemoryFiles.set(entry.id, new File([bytes as BlobPart], entry.fileName || entry.filePath));
      booksRestored++;
      kept.push(entry);
    }
  }

  const merged = mergeRemoteEntries(kept);
  const bm = mergeRemoteBookmarks(manifest.bookmarks ?? []);
  mergeRemoteHighlights(manifest.highlights ?? []);
  mergeCustomShelves(manifest.shelves ?? []);
  try {
    for (const [k, v] of Object.entries(manifest.positions ?? {})) localStorage.setItem(k, v);
  } catch { /* ignore */ }
  if (manifest.settings && typeof manifest.settings === "object") {
    saveSettings({ ...loadSettings(), ...manifest.settings });
  }
  if (manifest.signingKey && invoke) {
    try {
      await invoke("write_signing_key", { content: manifest.signingKey });
      onProgress?.("Ключ подписи обновлений восстановлен.");
    } catch { /* optional */ }
  }
  return {
    entriesAdded: merged.added,
    entriesUpdated: merged.updated,
    bookmarksAdded: bm.added,
    booksRestored,
    skipped,
  };
}

// ---------- Public operations ----------
export async function testConnection(cfg: SyncConfig): Promise<string> {
  if (cfg.provider === "webdav") {
    if (!cfg.url) throw new Error("Укажите URL WebDAV");
    const base = webdavBase(cfg);
    const res = await httpFetch(`${base}/`, {
      method: "PROPFIND",
      headers: { Authorization: basicAuth(cfg.username, cfg.password), Depth: "0" },
    });
    if (res.status === 401 || res.status === 403) throw new Error(`WebDAV: неверные учетные данные (HTTP ${res.status})`);
    if (res.status >= 500) throw new Error(`WebDAV: ошибка сервера HTTP ${res.status}`);
    return `WebDAV доступен (HTTP ${res.status})`;
  }
  // S3: HEAD on the object — 200 or 404 both mean reachable + authorized
  const res = await s3Request(cfg, "HEAD", cfg.remotePath);
  if (res.status === 403) throw new Error("S3: отказ в доступе (проверьте access key / secret key)");
  if (res.status >= 500) throw new Error(`S3: ошибка сервера HTTP ${res.status}`);
  return `S3 хранилище доступно (HTTP ${res.status})`;
}

export async function uploadBackup(cfg: SyncConfig, onProgress?: (msg: string) => void): Promise<string> {
  const { bytes: zipBytes, missing } = await createBackupZip(onProgress);
  onProgress?.("Загрузка резервной копии…");
  if (cfg.provider === "webdav") {
    await webdavPut(cfg, cfg.remotePath, zipBytes);
  } else {
    const res = await s3Request(cfg, "PUT", cfg.remotePath, zipBytes);
    if (!res.ok) throw new Error(`S3 PUT: HTTP ${res.status}`);
  }
  const warn = missing.length
    ? ` Внимание: файлы не найдены и не вошли в копию: ${missing.slice(0, 5).join("; ")}${missing.length > 5 ? ` и ещё ${missing.length - 5}` : ""}.`
    : "";
  return `Резервная копия загружена (${(zipBytes.length / 1024).toFixed(0)} КБ).${warn}`;
}

export async function downloadAndRestore(cfg: SyncConfig, onProgress?: (msg: string) => void): Promise<string> {
  onProgress?.("Скачивание резервной копии…");
  let buf: ArrayBuffer | null;
  if (cfg.provider === "webdav") {
    buf = await webdavGet(cfg, cfg.remotePath);
  } else {
    const res = await s3Request(cfg, "GET", cfg.remotePath);
    buf = res.status === 404 ? null : res.ok ? await res.arrayBuffer() : (() => { throw new Error(`S3 GET: HTTP ${res.status}`); })();
  }
  if (!buf) throw new Error("Резервная копия по указанному пути не найдена");
  const result = await applyBackupZip(buf, onProgress);
  const warn = result.skipped.length
    ? ` Пропущено без файлов: ${result.skipped.slice(0, 5).join("; ")}${result.skipped.length > 5 ? ` и ещё ${result.skipped.length - 5}` : ""}.`
    : "";
  return `Восстановлено: книг +${result.entriesAdded} (~${result.entriesUpdated} обновлено), закладок +${result.bookmarksAdded}, файлов книг ${result.booksRestored}.${warn}`;
}
