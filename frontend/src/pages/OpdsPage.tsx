import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  acquisitionLinks,
  addCatalog,
  coverLink,
  extFromType,
  listCatalogs,
  opdsFetchBlob,
  opdsFetchText,
  parseOpdsFeed,
  resolveUrl,
  sanitizeFileName,
  type OpdsCatalog,
  type OpdsEntry,
  type OpdsFeed,
} from "../lib/opds";
import { entryIdForFile, listEntries, registerOpenedFile } from "../lib/library";
import { isTauri } from "../lib/library";

export default function OpdsPage() {
  const [catalogs, setCatalogs] = useState<OpdsCatalog[]>(() => listCatalogs());
  const [current, setCurrent] = useState<OpdsCatalog | null>(null);
  const [feed, setFeed] = useState<OpdsFeed | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [status, setStatus] = useState("Выберите каталог выше.");
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [downloading, setDownloading] = useState<string | null>(null);

  const loadUrl = useCallback(async (url: string, pushHistory = true) => {
    setLoading(true);
    setStatus(`Загрузка ${url}…`);
    try {
      const xml = await opdsFetchText(url);
      const parsed = parseOpdsFeed(xml, url);
      setFeed(parsed);
      setCurrent((c) => c ?? { name: url, url });
      if (pushHistory) setHistory((h) => [...h.slice(-19), url]);
      setStatus(parsed.entries.length ? "" : "В ленте нет книг.");
    } catch (e) {
      setStatus(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const first = listCatalogs()[0];
    if (first) {
      setCurrent(first);
      void loadUrl(first.url, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openCatalog(cat: OpdsCatalog) {
    setCurrent(cat);
    setHistory([]);
    void loadUrl(cat.url);
  }

  function follow(href: string) {
    void loadUrl(href);
  }

  function goBack() {
    setHistory((h) => {
      if (h.length < 2) return h;
      const prev = h[h.length - 2];
      void loadUrl(prev, false);
      return h.slice(0, -1);
    });
  }

  function doSearch() {
    const tpl = feed?.searchTemplate;
    if (!tpl || !searchText.trim()) return;
    const url = tpl.replace("{searchTerms}", encodeURIComponent(searchText.trim()));
    void loadUrl(resolveUrl(current?.url ?? "", url));
  }

  async function download(entry: OpdsEntry, href: string, type: string) {
    setDownloading(entry.id + href);
    try {
      const blob = await opdsFetchBlob(href);
      const ext = extFromType(type, href);
      const file = new File([blob], `${sanitizeFileName(entry.title)}.${ext}`, { type: blob.type || type });
      const added = await registerOpenedFile(file);
      setStatus(added ? `Скачано на полку: ${added.title}` : "Книга уже есть на полке");
    } catch (e) {
      setStatus(`Ошибка скачивания: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDownloading(null);
    }
  }

  function isOnShelf(entry: OpdsEntry, href: string, type: string): boolean {
    const ext = extFromType(type, href);
    const fileName = `${sanitizeFileName(entry.title)}.${ext}`;
    return listEntries().some((e) => e.fileName === fileName);
  }

  return (
    <div style={{ maxWidth: 1100, margin: "0 auto", padding: "28px 24px 60px", fontFamily: "sans-serif", color: "#1c1c1c" }}>
      <Link to="/" style={{ color: "#1976d2", textDecoration: "none" }}>← На полку</Link>
      <h1 style={{ fontSize: 32, margin: "12px 0 4px" }}>Каталоги OPDS</h1>
      <p style={{ color: "#777", marginTop: 0 }}>
        Внешние книжные каталоги: просмотр, поиск и скачивание книг прямо на вашу полку.
        {!isTauri() && " (В веб-версии часть каталогов может блокировать CORS — в десктопном приложении работает всегда.)"}
      </p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "16px 0" }}>
        {catalogs.map((c) => (
          <button
            key={c.url}
            onClick={() => openCatalog(c)}
            style={{
              padding: "8px 16px", borderRadius: 999, cursor: "pointer", fontSize: 14,
              border: "1px solid #ddd", background: current?.url === c.url ? "#111" : "#fff", color: current?.url === c.url ? "#fff" : "#333",
            }}
          >
            {c.name}
          </button>
        ))}
        <button
          onClick={() => {
            if (!newUrl.trim()) return;
            const list = addCatalog(newName, newUrl);
            setCatalogs(list);
            setNewName(""); setNewUrl("");
          }}
          style={{ padding: "8px 16px", borderRadius: 999, cursor: "pointer", fontSize: 14, border: "1px dashed #bbb", background: "#fff" }}
        >
          + Свой каталог
        </button>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Название (необязательно)" style={{ padding: "8px 10px", width: 200 }} />
        <input value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="https://catalog.example/opds" style={{ padding: "8px 10px", flex: "1 1 320px", minWidth: 220 }} />
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <button onClick={goBack} disabled={history.length < 2 || loading} style={{ padding: "8px 14px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
          ← Назад
        </button>
        {feed?.searchTemplate && (
          <>
            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") doSearch(); }}
              placeholder="Поиск в этом каталоге…"
              style={{ padding: "9px 14px", borderRadius: 999, border: "1px solid #ddd", flex: "1 1 260px", maxWidth: 420 }}
            />
            <button onClick={doSearch} style={{ padding: "9px 18px", borderRadius: 999, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}>
              Найти
            </button>
          </>
        )}
      </div>

      {status && <p style={{ color: "#555" }}>{loading ? "⏳ " : ""}{status}</p>}
      {feed?.title && <h2 style={{ fontSize: 22, margin: "8px 0 16px" }}>{feed.title}</h2>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: 18 }}>
        {feed?.entries.map((entry) => {
          const cover = coverLink(entry);
          const acq = acquisitionLinks(entry);
          const navLink = entry.links.find((l) => l.rel === "subsection");
          return (
            <div key={entry.id} style={{ border: "1px solid #e6e0d2", borderRadius: 10, padding: 14, background: "#fff" }}>
              {cover ? (
                <img src={cover} alt="" style={{ width: "100%", height: 200, objectFit: "cover", borderRadius: 6, display: "block", marginBottom: 10 }} />
              ) : (
                <div style={{ height: 120, borderRadius: 6, background: "#f1eee7", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 36, marginBottom: 10 }}>📖</div>
              )}
              <div style={{ fontWeight: 700, fontSize: 16, lineHeight: 1.3 }}>{entry.title}</div>
              {entry.authors.length > 0 && <div style={{ color: "#777", fontSize: 13, marginTop: 4 }}>{entry.authors.join(", ")}</div>}
              {entry.summary && <p style={{ color: "#555", fontSize: 13, lineHeight: 1.45, maxHeight: 90, overflow: "hidden" }}>{entry.summary}</p>}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                {acq.map((l) => {
                  const onShelf = isOnShelf(entry, l.href, l.type);
                  return (
                    <button
                      key={l.href}
                      disabled={downloading === entry.id + l.href}
                      onClick={() => void download(entry, l.href, l.type)}
                      title={l.title || l.type}
                      style={{
                        padding: "8px 14px", borderRadius: 999, border: "none", cursor: "pointer", fontSize: 13,
                        background: onShelf ? "#e6f4ea" : "#111", color: onShelf ? "#137333" : "#fff",
                      }}
                    >
                      {downloading === entry.id + l.href ? "Скачивание…" : onShelf ? "✓ На полке" : `Скачать ${extFromType(l.type, l.href).toUpperCase()}`}
                    </button>
                  );
                })}
                {navLink && (
                  <button
                    onClick={() => follow(navLink.href)}
                    style={{ padding: "8px 14px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer", fontSize: 13 }}
                  >
                    Открыть раздел →
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {feed?.next && (
        <button
          onClick={() => follow(feed.next!)}
          style={{ marginTop: 24, padding: "10px 22px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer", fontSize: 15 }}
        >
          Дальше →
        </button>
      )}
    </div>
  );
}
