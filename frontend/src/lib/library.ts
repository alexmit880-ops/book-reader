import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import JSZip from "jszip";
import { DEMO_BOOKS } from "./demoBooks";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export type ShelfKey = "reading" | "toRead" | "read" | string;

export interface LibraryEntry {
  id: string;
  title: string;
  fileName: string;
  author?: string;
  shelf: ShelfKey;
  progress: number; // 0..100
  coverDataUrl?: string;
  favorite?: boolean;
  /** Stored book file name inside the Tauri app-data books dir (Tauri only). */
  filePath?: string;
  demoId?: string;
  addedAt: number;
  updatedAt?: number;
}

const LS_KEY = "library:v1";
const LS_SHELVES_KEY = "library:customShelves:v1";

/** Files are kept in-memory only (not persistable to localStorage).
 *  After an app restart, clicking such a book prompts to pick the file again. */
export const inMemoryFiles = new Map<string, File>();

export function isTauri(): boolean {
  return typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode(...bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** Persist the book file into the app-data books dir (Tauri desktop only).
 *  In Tauri, failures throw so callers can surface the error instead of
 *  registering a shelf entry whose file was never saved. */
export async function persistBookFile(entryId: string, file: File): Promise<string | undefined> {
  if (!isTauri()) return undefined;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const ext = file.name.split(".").pop() ?? "";
    const data = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
    return await invoke<string>("save_book_file", { bookId: entryId, ext, data });
  } catch (e) {
    throw new Error(`Не удалось сохранить файл книги: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Load a previously persisted book file from the app-data books dir. */
export async function loadStoredFile(entry: LibraryEntry): Promise<File | null> {
  if (!entry.filePath || !isTauri()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const data = await invoke<string>("read_book_file", { name: entry.filePath });
    const file = new File([base64ToBytes(data) as BlobPart], entry.fileName);
    inMemoryFiles.set(entry.id, file);
    return file;
  } catch {
    return null;
  }
}

export async function deleteStoredFile(entry: LibraryEntry) {
  if (!entry.filePath || !isTauri()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("delete_book_file", { name: entry.filePath });
  } catch { /* ignore */ }
}

export function entryIdForFile(file: File): string {
  return `${file.name}:${file.size}`;
}

function loadEntries(): LibraryEntry[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw) as LibraryEntry[];
  } catch { /* ignore */ }
  return [];
}

function saveEntries(entries: LibraryEntry[]) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(entries)); } catch { /* quota/unavailable */ }
}

export function listEntries(): LibraryEntry[] {
  let entries = loadEntries();
  if (!localStorage.getItem("library:seeded:v1")) {
    const seed: LibraryEntry[] = DEMO_BOOKS.map((b, i) => ({
      id: b.id,
      title: b.title,
      fileName: b.title,
      author: b.author,
      shelf: i === 2 ? "read" : "reading",
      progress: i === 1 ? 40 : i === 2 ? 100 : 0,
      demoId: b.id,
      addedAt: Date.now() - i * 1000,
    }));
    entries = [...seed, ...entries];
    saveEntries(entries);
    try { localStorage.setItem("library:seeded:v1", "1"); } catch { /* ignore */ }
  }
  // Migrate the removed "toRead" shelf into "reading"
  let migrated = false;
  entries = entries.map((e) => {
    if (e.shelf === "toRead") { migrated = true; return { ...e, shelf: "reading" }; }
    return e;
  });
  if (migrated) saveEntries(entries);
  return entries.sort((a, b) => b.addedAt - a.addedAt);
}

export function listCustomShelves(): string[] {
  try {
    const raw = localStorage.getItem(LS_SHELVES_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export function addCustomShelf(name: string): string[] {
  const shelves = listCustomShelves();
  const trimmed = name.trim();
  if (trimmed && !shelves.includes(trimmed)) shelves.push(trimmed);
  try { localStorage.setItem(LS_SHELVES_KEY, JSON.stringify(shelves)); } catch { /* ignore */ }
  return shelves;
}

export function setEntryShelf(id: string, shelf: ShelfKey) {
  const now = Date.now();
  const entries = loadEntries().map((e) => (e.id === id ? { ...e, shelf, updatedAt: now } : e));
  saveEntries(entries);
}

export function toggleFavorite(id: string): boolean {
  const entries = loadEntries();
  let fav = false;
  const now = Date.now();
  const updated = entries.map((e) => {
    if (e.id === id) { fav = !e.favorite; return { ...e, favorite: fav, updatedAt: now }; }
    return e;
  });
  saveEntries(updated);
  return fav;
}

/** Replace the whole entry list (used by sync restore). */
export function replaceEntries(list: LibraryEntry[]) {
  saveEntries(list);
}

/** Merge remote entries into local: newer updatedAt wins, local-only kept. Returns counts. */
export function mergeRemoteEntries(remote: LibraryEntry[]): { added: number; updated: number } {
  const local = loadEntries();
  const byId = new Map(local.map((e) => [e.id, e]));
  let added = 0, updated = 0;
  for (const r of remote) {
    const cur = byId.get(r.id);
    const rTs = r.updatedAt ?? r.addedAt ?? 0;
    if (!cur) { byId.set(r.id, r); added++; continue; }
    const cTs = cur.updatedAt ?? cur.addedAt ?? 0;
    if (rTs > cTs) { byId.set(r.id, { ...r, coverDataUrl: r.coverDataUrl ?? cur.coverDataUrl, filePath: r.filePath ?? cur.filePath }); updated++; }
  }
  saveEntries([...byId.values()]);
  return { added, updated };
}

export function mergeRemoteBookmarks(remote: Bookmark[]): { added: number } {
  const local = listBookmarks();
  const ids = new Set(local.map((b) => b.id));
  let added = 0;
  for (const b of remote) {
    if (!ids.has(b.id)) { local.unshift(b); added++; }
  }
  saveBookmarks(local);
  return { added };
}

export function removeEntry(id: string) {
  const entry = loadEntries().find((e) => e.id === id);
  if (entry) void deleteStoredFile(entry);
  saveEntries(loadEntries().filter((e) => e.id !== id));
  inMemoryFiles.delete(id);
}

export function updateProgressByFileName(fileName: string, percent: number) {
  if (!fileName || !percent) return;
  const entries = loadEntries();
  const idx = entries.findIndex((e) => e.fileName === fileName);
  if (idx < 0) return;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  if (entries[idx].progress === clamped && clamped < 100) return;
  entries[idx] = { ...entries[idx], progress: clamped, updatedAt: Date.now(), shelf: entries[idx].shelf === "toRead" && clamped > 0 ? "reading" : entries[idx].shelf };
  saveEntries(entries);
}

/** Like updateProgressByFileName, but prefer an exact entry-id match (name:size)
 *  so different books sharing a file name do not overwrite each other's progress. */
export function updateProgressByKey(key: string, fileName: string, percent: number) {
  if (!percent) return;
  const entries = loadEntries();
  let idx = key ? entries.findIndex((e) => e.id === key) : -1;
  if (idx < 0) idx = entries.findIndex((e) => e.fileName === fileName);
  if (idx < 0) return;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  if (entries[idx].progress === clamped && clamped < 100) return;
  entries[idx] = { ...entries[idx], progress: clamped, updatedAt: Date.now(), shelf: entries[idx].shelf === "toRead" && clamped > 0 ? "reading" : entries[idx].shelf };
  saveEntries(entries);
}

// ---------- Bookmarks ----------
export interface Bookmark {
  id: string;
  bookKey: string; // fileName or demoId
  title: string;
  kind: "page" | "cfi";
  page?: number;
  ratio?: number;
  cfi?: string;
  createdAt: number;
}

const LS_BOOKMARKS_KEY = "bookmarks:v1";

export function listBookmarks(): Bookmark[] {
  try {
    const raw = localStorage.getItem(LS_BOOKMARKS_KEY);
    return raw ? (JSON.parse(raw) as Bookmark[]) : [];
  } catch {
    return [];
  }
}

function saveBookmarks(list: Bookmark[]) {
  try { localStorage.setItem(LS_BOOKMARKS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export function findBookmark(bookKey: string, page?: number, cfi?: string): Bookmark | undefined {
  return listBookmarks().find(
    (b) => b.bookKey === bookKey && (cfi ? b.cfi === cfi : b.page === page)
  );
}

export function addBookmark(bm: Omit<Bookmark, "id" | "createdAt">): Bookmark {
  const list = listBookmarks();
  const entry: Bookmark = {
    ...bm,
    id: `${bm.bookKey}:${bm.cfi ?? bm.page ?? bm.ratio ?? Date.now()}:${Date.now()}`,
    createdAt: Date.now(),
  };
  list.unshift(entry);
  saveBookmarks(list);
  return entry;
}

export function removeBookmark(id: string) {
  saveBookmarks(listBookmarks().filter((b) => b.id !== id));
}

// ---------- Highlights & notes ----------
export interface Highlight {
  id: string;
  bookKey: string; // posKey (fileName:size) or demoId
  title: string;
  kind: "text" | "cfi" | "page";
  text: string; // quoted fragment (or page label for page-kind)
  note: string;
  color: string;
  cfi?: string; // epub CFI range
  page?: number; // pdf/djvu/image/text page (1-based)
  createdAt: number;
  updatedAt: number;
}

export const HIGHLIGHT_COLORS = ["#ffd54f", "#f48fb1", "#a5d6a7", "#90caf9"] as const;

const LS_HIGHLIGHTS_KEY = "highlights:v1";

export function listHighlights(bookKey?: string): Highlight[] {
  try {
    const raw = localStorage.getItem(LS_HIGHLIGHTS_KEY);
    const all = raw ? (JSON.parse(raw) as Highlight[]) : [];
    return bookKey ? all.filter((h) => h.bookKey === bookKey) : all;
  } catch {
    return [];
  }
}

function saveHighlights(list: Highlight[]) {
  try { localStorage.setItem(LS_HIGHLIGHTS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

export function addHighlight(h: Omit<Highlight, "id" | "createdAt" | "updatedAt">): Highlight {
  const list = listHighlights();
  const now = Date.now();
  const entry: Highlight = {
    ...h,
    id: `${h.bookKey}:${h.cfi ?? h.page ?? now}:${now}`,
    createdAt: now,
    updatedAt: now,
  };
  list.unshift(entry);
  saveHighlights(list);
  return entry;
}

export function updateHighlightNote(id: string, note: string): void {
  saveHighlights(listHighlights().map((h) => (h.id === id ? { ...h, note, updatedAt: Date.now() } : h)));
}

export function removeHighlight(id: string): void {
  saveHighlights(listHighlights().filter((h) => h.id !== id));
}

export function mergeRemoteHighlights(remote: Highlight[]): { added: number } {
  const local = listHighlights();
  const byId = new Map(local.map((h) => [h.id, h]));
  let added = 0;
  for (const r of remote) {
    if (!r || typeof r.id !== "string") continue;
    const cur = byId.get(r.id);
    if (!cur) { byId.set(r.id, r); added++; }
    else if ((r.updatedAt ?? 0) > (cur.updatedAt ?? 0)) byId.set(r.id, r);
  }
  saveHighlights([...byId.values()].sort((a, b) => b.createdAt - a.createdAt));
  return { added };
}

// ---------- Sorting ----------
import type { SortKey } from "./settings";

export function sortEntries(entries: LibraryEntry[], key: SortKey): LibraryEntry[] {
  const arr = [...entries];
  const byTitle = (a: LibraryEntry, b: LibraryEntry) => a.title.localeCompare(b.title, "ru");
  const byAuthor = (a: LibraryEntry, b: LibraryEntry) =>
    (a.author || "").localeCompare(b.author || "", "ru") || byTitle(a, b);
  switch (key) {
    case "addedAsc": return arr.sort((a, b) => a.addedAt - b.addedAt);
    case "titleAsc": return arr.sort(byTitle);
    case "titleDesc": return arr.sort((a, b) => byTitle(b, a));
    case "authorAsc": return arr.sort(byAuthor);
    case "authorDesc": return arr.sort((a, b) => byAuthor(b, a));
    case "progressDesc": return arr.sort((a, b) => b.progress - a.progress);
    case "progressAsc": return arr.sort((a, b) => a.progress - b.progress);
    case "addedDesc":
    default: return arr.sort((a, b) => b.addedAt - a.addedAt);
  }
}

export function resetLibrary() {
  // Clear metadata too, otherwise shelf entries resurrect without their files.
  try {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem("bookmarks:v1");
    localStorage.removeItem(LS_HIGHLIGHTS_KEY);
    localStorage.removeItem(LS_SHELVES_KEY);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith("pdfpos:") || k.startsWith("progress:"))) localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
  if (isTauri()) {
    void (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("clear_books");
      } catch { /* ignore */ }
    })();
  }
}

/** Union remote custom shelf names into the local list (used by sync restore). */
export function mergeCustomShelves(names: string[]): string[] {
  const shelves = listCustomShelves();
  let changed = false;
  for (const n of names) {
    const t = typeof n === "string" ? n.trim() : "";
    if (t && !shelves.includes(t)) { shelves.push(t); changed = true; }
  }
  if (changed) {
    try { localStorage.setItem(LS_SHELVES_KEY, JSON.stringify(shelves)); } catch { /* ignore */ }
  }
  return shelves;
}

async function pdfCoverDataUrl(buf: ArrayBuffer): Promise<string | undefined> {
  try {
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = 320 / base.width;
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return undefined;
  }
}

async function epubCoverDataUrl(buf: ArrayBuffer): Promise<string | undefined> {
  try {
    const zip = await JSZip.loadAsync(buf);
    const containerXml = await zip.file("META-INF/container.xml")?.async("text");
    if (!containerXml) return undefined;
    const opfPath = /full-path="([^"]+)"/.exec(containerXml)?.[1];
    if (!opfPath) return undefined;
    const opfText = await zip.file(opfPath)?.async("text");
    if (!opfText) return undefined;
    const doc = new DOMParser().parseFromString(opfText, "application/xml");
    let coverHref = doc.querySelector('reference[type="cover"]')?.getAttribute("href") ?? undefined;
    if (!coverHref) {
      const metaCoverId = doc.querySelector('meta[name="cover"]')?.getAttribute("content");
      if (metaCoverId) {
        coverHref = doc.querySelector(`item[id="${CSS.escape(metaCoverId)}"]`)?.getAttribute("href")
          ?? doc.getElementById(metaCoverId)?.getAttribute("href") ?? undefined;
      }
    }
    if (!coverHref) {
      const item = [...doc.querySelectorAll("item")].find((i) =>
        (i.getAttribute("properties") || "").includes("cover-image")
        || /cover/i.test(i.getAttribute("href") || ""));
      coverHref = item?.getAttribute("href") ?? undefined;
    }
    if (!coverHref) return undefined;
    const dir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
    const rel = coverHref.split("#")[0];
    const resolved = rel.startsWith("/") ? rel.slice(1) : dir + rel;
    let decoded = resolved;
    try { decoded = decodeURIComponent(resolved); } catch { /* keep raw */ }
    const coverFile = zip.file(decoded) || zip.file(resolved);
    if (!coverFile) return undefined;
    const blob = await coverFile.async("blob");
    const img = new Image();
    const objectUrl = URL.createObjectURL(blob);
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("cover load failed"));
      img.src = objectUrl;
    });
    const scale = 320 / img.width;
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = Math.max(1, Math.floor(img.height * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(objectUrl);
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch {
    return undefined;
  }
}

/** Register a freshly opened file on the shelf (idempotent by name+size). */
export async function registerOpenedFile(file: File): Promise<LibraryEntry | undefined> {
  const id = entryIdForFile(file);
  inMemoryFiles.set(id, file);
  const entries = loadEntries();
  const existing = entries.find((e) => e.id === id);
  if (existing) {
    if (!existing.filePath) {
      const filePath = await persistBookFile(id, file);
      if (filePath) {
        const updated = { ...existing, filePath };
        saveEntries(entries.map((e) => (e.id === id ? updated : e)));
        return updated;
      }
    }
    return existing;
  }

  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  let coverDataUrl: string | undefined;
  let title = file.name.replace(/\.[^.]+$/, "");
  try {
    if (ext === "pdf") {
      coverDataUrl = await pdfCoverDataUrl(await file.arrayBuffer());
    } else if (ext === "cbz" || ext === "cbt" || ext === "cbr" || ext === "cb7") {
      try {
        const buf = await file.arrayBuffer();
        const bf = await import("./binaryFormats");
        const entries = ext === "cbz" ? await bf.zipImageEntries(buf) : ext === "cbt" ? bf.tarImageEntries(buf) : await bf.archiveImageEntries(buf);
        const first = entries[0];
        if (first) {
          const url = URL.createObjectURL(first.data);
          const img = new Image();
          await new Promise<void>((resolve) => { img.onload = () => resolve(); img.onerror = () => resolve(); img.src = url; });
          if (img.naturalWidth > 0) {
            const thumb = document.createElement("canvas");
            const scale = 320 / img.naturalWidth;
            thumb.width = 320;
            thumb.height = Math.max(1, Math.floor(img.naturalHeight * scale));
            thumb.getContext("2d")!.drawImage(img, 0, 0, thumb.width, thumb.height);
            coverDataUrl = thumb.toDataURL("image/jpeg", 0.72);
          }
          URL.revokeObjectURL(url);
        }
      } catch { /* cover is optional */ }
    } else if (ext === "djvu" || ext === "djv") {
      try {
        const { loadDjvuDocument, renderDjvuPageToCanvas } = await import("./djvu");
        const doc = await loadDjvuDocument(await file.arrayBuffer());
        const pageCanvas = renderDjvuPageToCanvas(doc, 0, 100, 0);
        const thumb = document.createElement("canvas");
        const scale = 320 / pageCanvas.width;
        thumb.width = 320;
        thumb.height = Math.max(1, Math.floor(pageCanvas.height * scale));
        thumb.getContext("2d")!.drawImage(pageCanvas, 0, 0, thumb.width, thumb.height);
        coverDataUrl = thumb.toDataURL("image/jpeg", 0.72);
      } catch { /* cover is optional */ }
    } else if (ext === "epub") {
      const buf = await file.arrayBuffer();
      coverDataUrl = await epubCoverDataUrl(buf);
      try {
        const zip = await JSZip.loadAsync(buf);
        const containerXml = await zip.file("META-INF/container.xml")?.async("text");
        const opfPath = containerXml ? /full-path="([^"]+)"/.exec(containerXml)?.[1] : undefined;
        const opfText = opfPath ? await zip.file(opfPath)?.async("text") : undefined;
        const dcTitle = opfText ? /<dc:title[^>]*>([^<]+)<\/dc:title>/.exec(opfText)?.[1]?.trim() : undefined;
        if (dcTitle) title = dcTitle;
      } catch { /* keep file name */ }
    } else if (["mobi", "azw", "azw3", "kf8"].includes(ext)) {
      // MOBI/KF8 metadata+cover via foliate's parser (magic-byte based, like the reader)
      try {
        const { makeBook } = (await import("foliate-js/view.js")) as any;
        const book = await makeBook(file);
        const metaTitle = book?.metadata?.title;
        if (metaTitle) title = String(metaTitle);
        const coverBlob: Blob | null | undefined = await book?.getCover?.();
        if (coverBlob) {
          const url = URL.createObjectURL(coverBlob);
          const img = new Image();
          await new Promise<void>((resolve) => { img.onload = () => resolve(); img.onerror = () => resolve(); img.src = url; });
          if (img.naturalWidth > 0) {
            const thumb = document.createElement("canvas");
            const scale = 320 / img.naturalWidth;
            thumb.width = 320;
            thumb.height = Math.max(1, Math.floor(img.naturalHeight * scale));
            thumb.getContext("2d")!.drawImage(img, 0, 0, thumb.width, thumb.height);
            coverDataUrl = thumb.toDataURL("image/jpeg", 0.72);
          }
          URL.revokeObjectURL(url);
        }
      } catch { /* keep file name */ }
    }
  } catch { /* cover is optional */ }

  const entry: LibraryEntry = {
    id,
    title,
    fileName: file.name,
    shelf: "reading",
    progress: 0,
    coverDataUrl,
    addedAt: Date.now(),
    updatedAt: Date.now(),
  };
  entry.filePath = await persistBookFile(id, file);
  entries.unshift(entry);
  saveEntries(entries);
  return entry;
}
