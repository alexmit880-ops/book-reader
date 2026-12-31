import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  addCustomShelf,
  inMemoryFiles,
  listBookmarks,
  listCustomShelves,
  listEntries,
  loadStoredFile,
  registerOpenedFile,
  removeBookmark,
  removeEntry,
  setEntryShelf,
  sortEntries,
  toggleFavorite,
  type Bookmark,
  type LibraryEntry,
} from "../lib/library";
import { loadSettings, SORT_OPTIONS, type SortKey } from "../lib/settings";
import { pushOpdsSnapshot } from "../lib/opds";

const FIXED_SECTIONS = [
  { key: "reading", title: "Читаю" },
  { key: "read", title: "Прочитано" },
];

function hueFor(title: string): number {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) % 360;
  return h;
}

function Cover({ entry, height = 210 }: { entry: LibraryEntry; height?: number }) {
  if (entry.coverDataUrl) {
    return (
      <img
        src={entry.coverDataUrl}
        alt={entry.title}
        style={{ width: "100%", height, objectFit: "cover", borderRadius: 4, boxShadow: "0 4px 14px rgba(0,0,0,.25)", display: "block" }}
      />
    );
  }
  const hue = hueFor(entry.title);
  return (
    <div
      style={{
        width: "100%", height, borderRadius: 4, boxShadow: "0 4px 14px rgba(0,0,0,.25)",
        background: `linear-gradient(160deg, hsl(${hue} 55% 42%), hsl(${(hue + 60) % 360} 55% 28%))`,
        color: "#fff", display: "flex", flexDirection: "column", justifyContent: "center",
        alignItems: "center", padding: 14, textAlign: "center", boxSizing: "border-box",
      }}
    >
      <div style={{ fontFamily: "Georgia, serif", fontSize: 17, fontWeight: 700, lineHeight: 1.25 }}>{entry.title}</div>
      {entry.author && <div style={{ fontSize: 12, opacity: 0.85, marginTop: 8 }}>{entry.author}</div>}
    </div>
  );
}

export default function Library() {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [customShelves, setCustomShelves] = useState<string[]>([]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [fabOpen, setFabOpen] = useState(false);
  const [pendingOpen, setPendingOpen] = useState<LibraryEntry | null>(null);
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<"books" | "favorites" | "bookmarks">("books");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>(() => loadSettings().defaultSort);
  const [sortOpen, setSortOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const pendingGotoRef = useRef<{ page?: number; ratio?: number; cfi?: string } | undefined>(undefined);
  const settings = loadSettings();
  const coverW = settings.coverSize === "s" ? 120 : settings.coverSize === "l" ? 190 : 150;
  const coverH = Math.round(coverW * 1.4);
  const addInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const openInputRef = useRef<HTMLInputElement>(null);
  const pendingShelfRef = useRef<string>("reading");
  const hasToken = !!localStorage.getItem("token");

  const refresh = () => {
    setEntries(listEntries());
    setCustomShelves(listCustomShelves());
    setBookmarks(listBookmarks());
    void pushOpdsSnapshot(listEntries());
  };

  useEffect(() => { refresh(); }, []);

  const sections = [
    ...FIXED_SECTIONS,
    ...customShelves.map((name) => ({ key: `custom:${name}`, title: name })),
  ];

  async function addFiles(files: File[], shelfKey: string): Promise<File | null> {
    let first: File | null = null;
    const errors: string[] = [];
    for (let i = 0; i < files.length; i++) {
      setNotice(`Добавление книг: ${i + 1}/${files.length}…`);
      try {
        const entry = await registerOpenedFile(files[i]);
        if (!first) first = files[i];
        if (entry) {
          const current = listEntries().find((e) => e.id === entry.id);
          if (current && current.progress === 0 && shelfKey !== "toRead") {
            setEntryShelf(entry.id, shelfKey);
          }
        }
      } catch (e) {
        errors.push(`«${files[i].name}»: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    refresh();
    if (errors.length) {
      setNotice(`Не удалось добавить: ${errors.join("; ")}`);
      return null;
    }
    return first;
  }

  async function openEntry(entry: LibraryEntry, goto?: { page?: number; ratio?: number; cfi?: string }) {
    setMenuFor(null);
    if (entry.demoId) {
      navigate(`/reader/${entry.demoId}`);
      return;
    }
    const file = inMemoryFiles.get(entry.id);
    if (file) {
      navigate("/reader/open", { state: { file, goto } });
      return;
    }
    const stored = await loadStoredFile(entry);
    if (stored) {
      navigate("/reader/open", { state: { file: stored, goto } });
      return;
    }
    pendingGotoRef.current = goto;
    setPendingOpen(entry);
    setNotice(`Файл «${entry.fileName}» не сохранён локально — выберите его снова, полка его запомнит.`);
    openInputRef.current?.click();
  }

  async function onPickForOpen(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !pendingOpen) { setPendingOpen(null); return; }
    try {
      await registerOpenedFile(f);
    } catch (e) {
      setPendingOpen(null);
      setNotice(`Не удалось сохранить файл: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const goto = pendingGotoRef.current;
    pendingGotoRef.current = undefined;
    setPendingOpen(null);
    setNotice("");
    refresh();
    navigate("/reader/open", { state: { file: f, goto } });
  }

  async function onPickAdd(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    const first = await addFiles(files, pendingShelfRef.current);
    if (files.length === 1 && first) {
      setNotice("");
      navigate("/reader/open", { state: { file: first } });
    } else if (first) {
      setNotice(`Добавлено книг: ${files.length}`);
    }
  }

  async function onPickFolder(e: React.ChangeEvent<HTMLInputElement>) {
    const all = Array.from(e.target.files ?? []);
    e.target.value = "";
    const supported = all.filter((f) => /\.(epub|mobi|azw|azw3|kf8|cbr|cb7|doc|pdf|djvu|djv|fb2|txt|md|cbz|cbt|docx|pptx|rtf|html|htm|xhtml|xml|mhtml|mht)$/i.test(f.name));
    if (!supported.length) {
      setNotice("В выбранной папке не нашлось книг (EPUB, MOBI, PDF, DJVU, FB2, TXT).");
      return;
    }
    await addFiles(supported, "reading");
    setNotice(`Добавлено книг из папки: ${supported.length}`);
  }

  function pickForShelf(shelfKey: string) {
    pendingShelfRef.current = shelfKey;
    addInputRef.current?.click();
  }

  function addShelf() {
    const name = window.prompt("Название новой полки:");
    if (!name) return;
    setCustomShelves(addCustomShelf(name));
  }

  function moveEntry(entry: LibraryEntry, shelfKey: string) {
    setEntryShelf(entry.id, shelfKey);
    setMenuFor(null);
    refresh();
  }

  const sortedEntries = sortEntries(entries, sortKey);
  const queryNorm = query.trim().toLowerCase();
  const searchResults = queryNorm
    ? sortedEntries.filter((e) =>
        `${e.title} ${e.author ?? ""} ${e.fileName}`.toLowerCase().includes(queryNorm))
    : [];

  function progressBar(entry: LibraryEntry) {
    if (!settings.showProgress || entry.progress <= 0) return null;
    return (
      <div style={{ marginTop: 6 }}>
        <div style={{ height: 5, background: "#e3ddd2", borderRadius: 3 }}>
          <div style={{ height: "100%", width: `${entry.progress}%`, background: "#1976d2", borderRadius: 3 }} />
        </div>
        <div style={{ fontSize: 11, color: "#888", marginTop: 3 }}>{entry.progress}%</div>
      </div>
    );
  }

  function entryMenu(entry: LibraryEntry) {
    return (
      <div style={{
        position: "absolute", top: 38, right: 0, zIndex: 20, minWidth: 210,
        background: "#fff", border: "1px solid #ddd", borderRadius: 8,
        boxShadow: "0 10px 28px rgba(0,0,0,.25)", padding: "6px 0",
      }}>
        <button
          onClick={() => { toggleFavorite(entry.id); setMenuFor(null); refresh(); }}
          style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none", padding: "7px 14px", cursor: "pointer", fontSize: 14 }}
        >
          {entry.favorite ? "★ Убрать из избранного" : "☆ В избранное"}
        </button>
        <div style={{ borderTop: "1px solid #eee", margin: "4px 0" }} />
        <div style={{ padding: "6px 14px", fontSize: 12, color: "#888" }}>Переместить на полку:</div>
        {sections.map((s) => (
          <button
            key={s.key}
            onClick={() => moveEntry(entry, s.key)}
            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none", padding: "7px 14px", cursor: "pointer", fontSize: 14 }}
          >
            {entry.shelf === s.key ? "✓ " : "　 "}{s.title}
          </button>
        ))}
        <button
          onClick={() => { removeEntry(entry.id); setMenuFor(null); refresh(); }}
          style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none", padding: "7px 14px", cursor: "pointer", fontSize: 14, color: "#c62828" }}
        >
          　Убрать с полки
        </button>
      </div>
    );
  }

  function renderBook(entry: LibraryEntry) {
    if (settings.viewMode === "list") {
      return (
        <div key={entry.id} style={{ display: "flex", alignItems: "center", gap: 14, padding: "10px 4px", borderBottom: "1px solid #eee", position: "relative" }}>
          <div onClick={() => void openEntry(entry)} style={{ cursor: "pointer", width: 48, flexShrink: 0 }}>
            <Cover entry={entry} height={68} />
          </div>
          <div onClick={() => void openEntry(entry)} style={{ cursor: "pointer", minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>{entry.title}</div>
            {entry.author && <div style={{ fontSize: 13, color: "#777" }}>{entry.author}</div>}
          </div>
          {settings.showProgress && entry.progress > 0 && (
            <div style={{ width: 160, fontSize: 11, color: "#888" }}>
              <div style={{ height: 5, background: "#e3ddd2", borderRadius: 3 }}>
                <div style={{ height: "100%", width: `${entry.progress}%`, background: "#1976d2", borderRadius: 3 }} />
              </div>
              {entry.progress}%
            </div>
          )}
          <button onClick={() => { toggleFavorite(entry.id); refresh(); }} title={entry.favorite ? "Убрать из избранного" : "В избранное"}
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: 20, color: entry.favorite ? "#e8a100" : "#bbb" }}>
            {entry.favorite ? "★" : "☆"}
          </button>
          <button onClick={() => setMenuFor(menuFor === entry.id ? null : entry.id)} title="Действия с книгой"
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, color: "#666" }}>⋯</button>
          {menuFor === entry.id && entryMenu(entry)}
        </div>
      );
    }
    return (
      <div key={entry.id} style={{ width: coverW, position: "relative" }}>
        <div onClick={() => void openEntry(entry)} style={{ cursor: "pointer" }} title={entry.title}>
          <Cover entry={entry} height={coverH} />
        </div>
        <button
          onClick={() => { toggleFavorite(entry.id); refresh(); }}
          title={entry.favorite ? "Убрать из избранного" : "В избранное"}
          style={{
            position: "absolute", top: 6, left: 6, width: 28, height: 28, borderRadius: "50%",
            border: "none", background: "rgba(255,255,255,.9)", cursor: "pointer", fontSize: 16, lineHeight: 1,
            color: entry.favorite ? "#e8a100" : "#999",
          }}
        >
          {entry.favorite ? "★" : "☆"}
        </button>
        <div style={{ fontSize: 13, marginTop: 8, fontWeight: 600, lineHeight: 1.3 }}>{entry.title}</div>
        {entry.author && <div style={{ fontSize: 12, color: "#777" }}>{entry.author}</div>}
        {progressBar(entry)}
        <button
          onClick={() => setMenuFor(menuFor === entry.id ? null : entry.id)}
          style={{
            position: "absolute", top: 6, right: 6, width: 28, height: 28, borderRadius: "50%",
            border: "none", background: "rgba(255,255,255,.9)", cursor: "pointer", fontSize: 16, lineHeight: 1,
          }}
          title="Действия с книгой"
        >
          ⋯
        </button>
        {menuFor === entry.id && entryMenu(entry)}
      </div>
    );
  }

  function renderBooksGrid(books: LibraryEntry[]) {
    if (settings.viewMode === "list") {
      return <div>{books.map(renderBook)}</div>;
    }
    return (
      <div style={{ display: "flex", gap: 22, flexWrap: "wrap", alignItems: "flex-start" }}>
        {books.map(renderBook)}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "sans-serif", background: "#fbfaf7", color: "#1c1c1c" }}>
      {/* Sidebar */}
      <aside style={{ width: collapsed ? 64 : 200, flexShrink: 0, padding: "20px 0 20px 20px", display: "flex", flexDirection: "column", transition: "width .2s" }}>
        {!collapsed && (
          <div style={{ fontFamily: "'Segoe Script', 'Comic Sans MS', cursive", fontSize: 30, lineHeight: 1.05, marginBottom: 36 }}>
            book<br />reader
          </div>
        )}
        <nav style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 15 }}>
          <button onClick={() => setView("books")} title="Мои книги"
            style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", border: "none", cursor: "pointer", fontSize: 15, padding: "9px 14px 9px 10px", borderRadius: "999px 0 0 999px", background: view === "books" && !query ? "#3a3a3a" : "transparent", color: view === "books" && !query ? "#fff" : "#333", fontWeight: view === "books" && !query ? 700 : 400 }}>
            <span>▦</span>{!collapsed && <span>Мои книги</span>}
          </button>
          <button onClick={() => setView("favorites")} title="Избранное"
            style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", border: "none", cursor: "pointer", fontSize: 15, padding: "9px 14px 9px 10px", borderRadius: "999px 0 0 999px", background: view === "favorites" ? "#3a3a3a" : "transparent", color: view === "favorites" ? "#fff" : "#333", fontWeight: view === "favorites" ? 700 : 400 }}>
            <span style={{ color: view === "favorites" ? "#ffc107" : "#e8a100" }}>♥</span>{!collapsed && <span>Избранное</span>}
          </button>
          <button onClick={() => setView("bookmarks")} title="Закладки"
            style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", border: "none", cursor: "pointer", fontSize: 15, padding: "9px 14px 9px 10px", borderRadius: "999px 0 0 999px", background: view === "bookmarks" ? "#3a3a3a" : "transparent", color: view === "bookmarks" ? "#fff" : "#333", fontWeight: view === "bookmarks" ? 700 : 400 }}>
            <span>🔖</span>{!collapsed && <span>Закладки</span>}
          </button>
          <button onClick={() => navigate("/opds")} title="Каталоги OPDS"
            style={{ display: "flex", alignItems: "center", gap: 10, textAlign: "left", border: "none", cursor: "pointer", fontSize: 15, padding: "9px 14px 9px 10px", borderRadius: "999px 0 0 999px", background: "transparent", color: "#333" }}>
            <span>🌐</span>{!collapsed && <span>Каталоги OPDS</span>}
          </button>
        </nav>
        <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 6, fontSize: 15 }}>
          <button onClick={() => navigate("/settings")} title="Настройки"
            style={{ display: "flex", alignItems: "center", gap: 10, background: "none", border: "none", textAlign: "left", padding: "9px 14px 9px 10px", cursor: "pointer", color: "#333", fontSize: 15 }}>
            <span>⚙</span>{!collapsed && <span>Настройки</span>}
          </button>
          {hasToken ? (
            <button onClick={() => { localStorage.removeItem("token"); window.location.reload(); }} title="Выйти"
              style={{ display: "flex", alignItems: "center", gap: 10, background: "none", border: "none", textAlign: "left", padding: "9px 14px 9px 10px", cursor: "pointer", color: "#333", fontSize: 15 }}>
              <span>⎋</span>{!collapsed && <span>Выйти</span>}
            </button>
          ) : (
            <Link to="/login" title="Войти" style={{ display: "flex", alignItems: "center", gap: 10, color: "#333", textDecoration: "none", padding: "9px 14px 9px 10px" }}>
              <span>⎋</span>{!collapsed && <span>Войти</span>}
            </Link>
          )}
        </div>
      </aside>

      {/* Main */}
      <main style={{ flex: 1, padding: "28px 36px 48px", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button onClick={() => setCollapsed((v) => !v)} title="Свернуть меню" aria-label="Меню"
            style={{ background: "none", border: "none", fontSize: 24, cursor: "pointer", padding: "4px 8px", color: "#333" }}>
            ☰
          </button>
          <div style={{
            display: "flex", alignItems: "center", gap: 8, background: "#f1eee7", borderRadius: 999,
            padding: "9px 16px", flex: "1 1 280px", maxWidth: 560, margin: "0 auto",
          }}>
            <span style={{ color: "#999", fontSize: 17 }}>⌕</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск по библиотеке…"
              style={{ border: "none", outline: "none", background: "transparent", fontSize: 15, flex: 1, minWidth: 0 }}
            />
            {query && (
              <button onClick={() => setQuery("")} title="Очистить" style={{ background: "none", border: "none", cursor: "pointer", color: "#888", fontSize: 16, padding: 0 }}>✕</button>
            )}
          </div>

          <div style={{ position: "relative", marginLeft: "auto" }}>
            <button onClick={() => setSortOpen((v) => !v)} title="Сортировка" aria-label="Сортировка"
              style={{ background: "none", border: "none", fontSize: 23, cursor: "pointer", padding: "6px 10px", color: "#333" }}>
              ⇅
            </button>
            {sortOpen && (
              <>
                <div onClick={() => setSortOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 30 }} />
                <div style={{
                  position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 31, minWidth: 300,
                  background: "#fff", border: "1px solid #e2ddd2", borderRadius: 10,
                  boxShadow: "0 12px 32px rgba(0,0,0,.22)", padding: "6px 0",
                }}>
                  <div style={{ padding: "6px 16px", fontSize: 12, color: "#888" }}>Сортировать по:</div>
                  {SORT_OPTIONS.map((o) => (
                    <button
                      key={o.key}
                      onClick={() => { setSortKey(o.key); setSortOpen(false); }}
                      style={{ display: "block", width: "100%", textAlign: "left", background: sortKey === o.key ? "#f1eee7" : "none", border: "none", padding: "8px 16px", cursor: "pointer", fontSize: 14 }}
                    >
                      {sortKey === o.key ? "✓ " : "　 "}{o.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <button onClick={() => navigate("/settings")} title="Настройки" aria-label="Настройки"
            style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", padding: "6px 10px", color: "#333" }}>
            ⚙
          </button>
          <button onClick={() => { refresh(); setNotice("Библиотека обновлена"); }} title="Обновить" aria-label="Обновить"
            style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", padding: "6px 10px", color: "#333" }}>
            ⟳
          </button>
        </div>

        <h1 style={{ margin: "18px 0 0", fontSize: 32 }}>
          {queryNorm ? "Результаты поиска" : view === "favorites" ? "Избранное" : view === "bookmarks" ? "Закладки" : "Мои книги"}
        </h1>

        <input ref={addInputRef} type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" multiple onChange={onPickAdd} style={{ display: "none" }} />
        <input ref={folderInputRef} type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" multiple onChange={onPickFolder} style={{ display: "none" }}
          {...({ webkitdirectory: "", directory: "" } as any)} />
        <input ref={openInputRef} type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" onChange={onPickForOpen} style={{ display: "none" }} />
        {notice && <p style={{ color: "#8a6d00", background: "#fff4cc", padding: "10px 14px", borderRadius: 6, marginTop: 16 }}>{notice}</p>}

        {queryNorm ? (
          <section style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 14px" }}>
              По запросу «{query.trim()}» — найдено: {searchResults.length}
            </h2>
            {searchResults.length === 0
              ? <p style={{ color: "#888" }}>Ничего не нашлось. Попробуйте другое название или автора.</p>
              : renderBooksGrid(searchResults)}
          </section>
        ) : view === "favorites" ? (
          <section style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 14px" }}>Избранное</h2>
            {sortedEntries.some((e) => e.favorite)
              ? renderBooksGrid(sortedEntries.filter((e) => e.favorite))
              : <p style={{ color: "#888" }}>Избранных книг пока нет. Нажмите ☆ на обложке книги, чтобы добавить сюда.</p>}
          </section>
        ) : view === "bookmarks" ? (
          <section style={{ marginTop: 24 }}>
            <h2 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 14px" }}>Закладки</h2>
            {bookmarks.length === 0 ? (
              <p style={{ color: "#888" }}>Закладок пока нет. Откройте книгу и нажмите 🔖 на панели внизу или в меню «Страница».</p>
            ) : (
              <div>
                {bookmarks.map((bm) => {
                  const entry = entries.find((e) => e.fileName === bm.bookKey || e.demoId === bm.bookKey);
                  return (
                    <div key={bm.id} style={{ display: "flex", alignItems: "center", gap: 14, padding: "12px 4px", borderBottom: "1px solid #eee" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 15 }}>{bm.title}</div>
                        <div style={{ fontSize: 13, color: "#777" }}>
                          {bm.kind === "cfi" ? "Метка в EPUB" : `Страница ${bm.page ?? "—"}`} · {new Date(bm.createdAt).toLocaleString("ru-RU")}
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          if (entry) void openEntry(entry, { page: bm.page, ratio: bm.ratio, cfi: bm.cfi });
                          else setNotice("Книга с этой закладкой больше не на полке.");
                        }}
                        style={{ padding: "8px 16px", borderRadius: 999, border: "none", background: "#111", color: "#fff", cursor: "pointer", fontSize: 14 }}
                      >
                        Открыть
                      </button>
                      <button
                        onClick={() => { removeBookmark(bm.id); refresh(); }}
                        title="Удалить закладку"
                        style={{ background: "none", border: "none", cursor: "pointer", color: "#c62828", fontSize: 18, padding: "4px 8px" }}
                      >
                        🗑
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          sections.map((section) => {
            const books = sortedEntries.filter((e) => e.shelf === section.key);
            if (books.length === 0) return null;
            return (
              <section key={section.key} style={{ marginTop: 34 }}>
                <h2 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 14px" }}>{section.title}</h2>
                {renderBooksGrid(books)}
              </section>
            );
          })
        )}
      </main>

      {/* Big "+" button (FAB), bottom-right */}
      {fabOpen && (
        <div onClick={() => setFabOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 79 }} />
      )}
      <div style={{ position: "fixed", right: 28, bottom: 28, zIndex: 80, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 10 }}>
        {fabOpen && (
          <div
            style={{
              display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end",
              transformOrigin: "bottom right", animation: "fabIn .18s ease-out",
            }}
          >
            <style>{`@keyframes fabIn { from { opacity: 0; transform: translateY(10px) scale(.96); } to { opacity: 1; transform: none; } }`}</style>
            <button
              onClick={() => { setFabOpen(false); pickForShelf("reading"); }}
              style={{ background: "#fff", color: "#1c1c1c", border: "1px solid #e2ddd2", borderRadius: 999, padding: "11px 20px", cursor: "pointer", fontSize: 15, boxShadow: "0 8px 24px rgba(0,0,0,.18)" }}
            >
              📚 Добавить книгу
            </button>
            <button
              onClick={() => { setFabOpen(false); folderInputRef.current?.click(); }}
              style={{ background: "#fff", color: "#1c1c1c", border: "1px solid #e2ddd2", borderRadius: 999, padding: "11px 20px", cursor: "pointer", fontSize: 15, boxShadow: "0 8px 24px rgba(0,0,0,.18)" }}
            >
              📁 Добавить папку
            </button>
            <button
              onClick={() => { setFabOpen(false); addShelf(); }}
              style={{ background: "#fff", color: "#1c1c1c", border: "1px solid #e2ddd2", borderRadius: 999, padding: "11px 20px", cursor: "pointer", fontSize: 15, boxShadow: "0 8px 24px rgba(0,0,0,.18)" }}
            >
              ≣ Добавить полку
            </button>
            <Link
              to="/catalog"
              onClick={() => setFabOpen(false)}
              style={{ background: "#fff", color: "#1c1c1c", border: "1px solid #e2ddd2", borderRadius: 999, padding: "11px 20px", cursor: "pointer", fontSize: 15, boxShadow: "0 8px 24px rgba(0,0,0,.18)", textDecoration: "none" }}
            >
              ⌕ Найти в каталоге
            </Link>
          </div>
        )}
        <button
          onClick={() => setFabOpen((v) => !v)}
          title={fabOpen ? "Закрыть" : "Добавить"}
          aria-label="Добавить"
          style={{
            width: 68, height: 68, borderRadius: "50%", border: "none", cursor: "pointer",
            background: "#111", color: "#fff", fontSize: 38, lineHeight: 1,
            boxShadow: "0 10px 28px rgba(0,0,0,.35)",
            transform: fabOpen ? "rotate(45deg)" : "rotate(0deg)",
            transition: "transform .2s ease",
          }}
        >
          +
        </button>
      </div>
    </div>
  );
}
