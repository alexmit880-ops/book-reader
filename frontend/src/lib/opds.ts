import { isTauri } from "./library";

export interface OpdsLink {
  rel: string;
  type: string;
  title?: string;
  href: string;
}

export interface OpdsEntry {
  id: string;
  title: string;
  authors: string[];
  summary?: string;
  links: OpdsLink[];
}

export interface OpdsFeed {
  title: string;
  entries: OpdsEntry[];
  next?: string;
  searchTemplate?: string;
}

export interface OpdsCatalog {
  name: string;
  url: string;
}

export const PRESET_CATALOGS: OpdsCatalog[] = [
  { name: "Project Gutenberg — все книги", url: "https://www.gutenberg.org/ebooks/search.opds/" },
  { name: "Project Gutenberg (разделы)", url: "https://www.gutenberg.org/ebooks.opds/?format=opds" },
];

const LS_CATALOGS_KEY = "opds:catalogs:v1";

export function listCatalogs(): OpdsCatalog[] {
  let custom: OpdsCatalog[] = [];
  try {
    const raw = localStorage.getItem(LS_CATALOGS_KEY);
    if (raw) custom = JSON.parse(raw) as OpdsCatalog[];
  } catch { /* ignore */ }
  return [...PRESET_CATALOGS, ...custom];
}

export function addCatalog(name: string, url: string): OpdsCatalog[] {
  let custom: OpdsCatalog[] = [];
  try {
    const raw = localStorage.getItem(LS_CATALOGS_KEY);
    if (raw) custom = JSON.parse(raw) as OpdsCatalog[];
  } catch { /* ignore */ }
  const trimmedUrl = url.trim();
  if (trimmedUrl && !custom.some((c) => c.url === trimmedUrl)) {
    custom.push({ name: name.trim() || trimmedUrl, url: trimmedUrl });
    try { localStorage.setItem(LS_CATALOGS_KEY, JSON.stringify(custom)); } catch { /* ignore */ }
  }
  return [...PRESET_CATALOGS, ...custom];
}

export async function opdsFetchText(url: string): Promise<string> {
  let res: Response;
  if (isTauri()) {
    const mod: any = await import("@tauri-apps/plugin-http");
    res = await mod.fetch(url, { headers: { Accept: "application/atom+xml, application/opds+xml, text/xml" } });
  } else {
    res = await fetch(url, { headers: { Accept: "application/atom+xml, application/opds+xml, text/xml" } });
  }
  if (!res.ok) throw new Error(`OPDS запрос: HTTP ${res.status}`);
  return res.text();
}

export async function opdsFetchBlob(url: string): Promise<Blob> {
  let res: Response;
  if (isTauri()) {
    const mod: any = await import("@tauri-apps/plugin-http");
    res = await mod.fetch(url);
  } else {
    res = await fetch(url);
  }
  if (!res.ok) throw new Error(`Скачивание книги: HTTP ${res.status}`);
  return res.blob();
}

export function resolveUrl(base: string, href: string): string {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
}

export function parseOpdsFeed(xmlText: string, baseUrl: string): OpdsFeed {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const feedTitle = doc.getElementsByTagName("title")[0]?.textContent?.trim() ?? "";
  const parseLinks = (el: Element): OpdsLink[] =>
    Array.from(el.getElementsByTagName("link")).map((l) => ({
      rel: l.getAttribute("rel") ?? "",
      type: l.getAttribute("type") ?? "",
      title: l.getAttribute("title") ?? undefined,
      href: resolveUrl(baseUrl, l.getAttribute("href") ?? ""),
    }));

  const entries: OpdsEntry[] = [];
  const entryEls = doc.getElementsByTagName("entry");
  for (let i = 0; i < entryEls.length; i++) {
    const el = entryEls[i];
    const authors: string[] = [];
    const authorEls = el.getElementsByTagName("author");
    for (let a = 0; a < authorEls.length; a++) {
      const name = authorEls[a].getElementsByTagName("name")[0]?.textContent?.trim();
      if (name) authors.push(name);
    }
    entries.push({
      id: el.getElementsByTagName("id")[0]?.textContent?.trim() ?? String(i),
      title: el.getElementsByTagName("title")[0]?.textContent?.trim() ?? "Без названия",
      authors,
      summary: el.getElementsByTagName("summary")[0]?.textContent?.trim() || undefined,
      links: parseLinks(el),
    });
  }

  const feedEl = doc.getElementsByTagName("feed")[0];
  const feedLinks = feedEl ? parseLinks(feedEl) : [];
  const next = feedLinks.find((l) => l.rel === "next")?.href;
  const searchLink = feedLinks.find((l) => l.rel === "search");
  return { title: feedTitle, entries, next, searchTemplate: searchLink?.href };
}

export function acquisitionLinks(entry: OpdsEntry): OpdsLink[] {
  return entry.links.filter(
    (l) =>
      l.rel.startsWith("http://opds-spec.org/acquisition") ||
      /epub|pdf|djvu|mobi|kindle|azw|amazon|rar|7z|zip|octet-stream/i.test(l.type)
  );
}

export function coverLink(entry: OpdsEntry): string | undefined {
  const cover =
    entry.links.find((l) => l.rel === "http://opds-spec.org/cover") ??
    entry.links.find((l) => l.rel === "http://opds-spec.org/thumbnail") ??
    entry.links.find((l) => l.type.startsWith("image/"));
  return cover?.href;
}

export function extFromType(type: string, href: string): string {
  if (/epub/i.test(type)) return "epub";
  if (/pdf/i.test(type)) return "pdf";
  if (/djvu/i.test(type)) return "djvu";
  if (/mobi|kindle/i.test(type)) return "mobi";
  const m = href.split("?")[0].match(/\.([a-z0-9]+)$/i);
  return m ? m[1].toLowerCase() : "epub";
}

/** Push the current library snapshot to the built-in OPDS server (Tauri only). */
export async function pushOpdsSnapshot(entries: unknown): Promise<void> {
  if (!isTauri()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_opds_snapshot", { entries });
  } catch { /* server may be off */ }
}

export async function startOpdsServer(port: number): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("start_opds_server", { port });
}

export async function stopOpdsServer(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("stop_opds_server");
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 120) || "book";
}
