import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { loadSettings, saveSettings, SORT_OPTIONS, type Settings } from "../lib/settings";
import { listBookmarks, listCustomShelves, listEntries, listHighlights, resetLibrary } from "../lib/library";
import {
  downloadAndRestore,
  loadSyncConfig,
  saveSyncConfig,
  testConnection,
  uploadBackup,
  type SyncConfig,
  type SyncProvider,
} from "../lib/sync";
import { pushOpdsSnapshot, startOpdsServer, stopOpdsServer } from "../lib/opds";
import { BUILTIN_PLUGINS, loadCustomPlugins, type ReaderPlugin } from "../lib/plugins";

const row: React.CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16,
  padding: "12px 0", borderBottom: "1px solid #eee",
};
const labelStyle: React.CSSProperties = { fontSize: 15 };
const hintStyle: React.CSSProperties = { fontSize: 12, color: "#888", marginTop: 2 };

export default function SettingsPage() {
  const [s, setS] = useState<Settings>(() => loadSettings());
  const [notice, setNotice] = useState("");
  const [cfg, setCfg] = useState<SyncConfig>(() => loadSyncConfig());
  const [syncStatus, setSyncStatus] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [opdsOn, setOpdsOn] = useState(false);
  const [opdsPort, setOpdsPort] = useState<number>(() => {
    try { return Number(localStorage.getItem("opds:port:v1")) || 7890; } catch { return 7890; }
  });
  const [opdsUrl, setOpdsUrl] = useState("");
  const [customPlugins, setCustomPlugins] = useState<ReaderPlugin[]>([]);
  const [pluginUrl, setPluginUrl] = useState("");
  const [pluginNotice, setPluginNotice] = useState("");
  const [updStatus, setUpdStatus] = useState("");
  const [updBusy, setUpdBusy] = useState(false);

  async function checkUpdates() {
    setUpdBusy(true);
    setUpdStatus("Проверяем обновления…");
    try {
      const [{ check }, { getVersion }] = await Promise.all([
        import("@tauri-apps/plugin-updater"),
        import("@tauri-apps/api/app"),
      ]);
      const cur = await getVersion().catch(() => "?");
      const update = await check({ timeout: 15000 });
      if (!update) {
        setUpdStatus(`Установлена последняя версия (${cur}).`);
        return;
      }
      setUpdStatus(`Доступна версия ${update.version}. Устанавливаем…`);
      let downloaded = 0;
      let total = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          downloaded += ev.data.chunkLength;
          if (total) setUpdStatus(`Скачиваем ${update.version}: ${Math.round((downloaded / total) * 100)}%`);
        }
      });
      setUpdStatus(`Версия ${update.version} установлена. Перезапустите приложение, чтобы продолжить.`);
    } catch (e) {
      setUpdStatus(`Не удалось проверить обновления (нужна десктоп-версия и интернет): ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUpdBusy(false);
    }
  }

  useEffect(() => {
    void loadCustomPlugins().then(setCustomPlugins);
  }, []);

  async function toggleOpdsServer(on: boolean) {
    try {
      if (on) {
        try { localStorage.setItem("opds:port:v1", String(opdsPort)); } catch { /* ignore */ }
        await pushOpdsSnapshot(listEntries());
        const addr = await startOpdsServer(opdsPort);
        setOpdsUrl(addr);
        setOpdsOn(true);
        setSyncStatus(`OPDS-сервер запущен: ${addr}`);
      } else {
        await stopOpdsServer();
        setOpdsOn(false);
        setOpdsUrl("");
        setSyncStatus("OPDS-сервер остановлен");
      }
    } catch (e) {
      setOpdsOn(false);
      setSyncStatus(`OPDS-сервер недоступен (нужна десктоп-версия приложения): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function updateCfg(patch: Partial<SyncConfig>) {
    const next = { ...cfg, ...patch };
    setCfg(next);
    saveSyncConfig(next);
  }

  async function runSync(kind: "test" | "upload" | "download") {
    setSyncBusy(true);
    setSyncStatus(kind === "test" ? "Проверка соединения…" : kind === "upload" ? "Создание резервной копии…" : "Восстановление…");
    try {
      const msg = kind === "test"
        ? await testConnection(cfg)
        : kind === "upload"
          ? await uploadBackup(cfg, setSyncStatus)
          : await downloadAndRestore(cfg, setSyncStatus);
      setSyncStatus(msg);
    } catch (e) {
      setSyncStatus(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSyncBusy(false);
    }
  }

  function update(patch: Partial<Settings>) {
    const next = { ...s, ...patch };
    setS(next);
    saveSettings(next);
  }

  function exportLibrary() {
    const data = {
      entries: listEntries(),
      bookmarks: listBookmarks(),
      highlights: listHighlights(),
      shelves: listCustomShelves(),
      settings: loadSettings(),
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "book-reader-library.json";
    a.click();
    URL.revokeObjectURL(url);
    setNotice("Библиотека экспортирована в JSON (метаданные и закладки; сами файлы книг хранятся отдельно в папке приложения).");
  }

  async function importLibrary(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const isObj = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
      const entriesOk = data.entries === undefined
        || (Array.isArray(data.entries) && data.entries.every((x: any) => isObj(x) && typeof x.id === "string" && typeof x.title === "string"));
      const bookmarksOk = data.bookmarks === undefined
        || (Array.isArray(data.bookmarks) && data.bookmarks.every((x: any) => isObj(x) && typeof x.id === "string" && typeof x.bookKey === "string"));
      const settingsOk = data.settings === undefined || isObj(data.settings);
      const shelvesOk = data.shelves === undefined
        || (Array.isArray(data.shelves) && data.shelves.every((x: any) => typeof x === "string"));
      const highlightsOk = data.highlights === undefined
        || (Array.isArray(data.highlights) && data.highlights.every((x: any) => isObj(x) && typeof x.id === "string" && typeof x.bookKey === "string" && typeof x.text === "string"));
      if (!isObj(data) || !entriesOk || !bookmarksOk || !settingsOk || !shelvesOk || !highlightsOk
        || (data.entries === undefined && data.bookmarks === undefined && data.settings === undefined)) {
        throw new Error("invalid library file shape");
      }
      if (!window.confirm("Импортировать данные из файла? Текущие записи полки, закладки и настройки будут заменены.")) {
        setNotice("Импорт отменён.");
        return;
      }
      if (data.entries) localStorage.setItem("library:v1", JSON.stringify(data.entries));
      if (data.bookmarks) localStorage.setItem("bookmarks:v1", JSON.stringify(data.bookmarks));
      if (data.highlights) localStorage.setItem("highlights:v1", JSON.stringify(data.highlights));
      if (data.shelves) localStorage.setItem("library:customShelves:v1", JSON.stringify(data.shelves));
      if (data.settings) saveSettings({ ...loadSettings(), ...data.settings });
      setS(loadSettings());
      setNotice("Импорт выполнен. Обновите страницу полки, чтобы увидеть изменения.");
    } catch {
      setNotice("Не удалось импортировать: неверный файл (данные не изменены).");
    }
  }

  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: "28px 24px 60px", fontFamily: "sans-serif", color: "#1c1c1c" }}>
      <Link to="/" style={{ color: "#1976d2", textDecoration: "none" }}>← На полку</Link>
      <h1 style={{ fontSize: 30, margin: "12px 0 4px" }}>Настройки</h1>
      <p style={{ color: "#777", marginTop: 0 }}>Изменения применяются сразу и сохраняются на этом устройстве.</p>
      {notice && <p style={{ background: "#eef6ee", padding: "10px 14px", borderRadius: 6, color: "#2e6b2e" }}>{notice}</p>}

      <h2 style={{ marginTop: 28 }}>Библиотека</h2>
      <div style={row}>
        <div><div style={labelStyle}>Размер обложек</div><div style={hintStyle}>Размер карточек книг на полке</div></div>
        <select value={s.coverSize} onChange={(e) => update({ coverSize: e.target.value as Settings["coverSize"] })}>
          <option value="s">Маленькие</option>
          <option value="m">Средние</option>
          <option value="l">Большие</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Вид полки</div><div style={hintStyle}>Обложки плиткой или списком</div></div>
        <select value={s.viewMode} onChange={(e) => update({ viewMode: e.target.value as Settings["viewMode"] })}>
          <option value="covers">Обложки</option>
          <option value="list">Список</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Показывать прогресс чтения</div><div style={hintStyle}>Полоса процента под обложкой</div></div>
        <input type="checkbox" checked={s.showProgress} onChange={(e) => update({ showProgress: e.target.checked })} />
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Сортировка по умолчанию</div></div>
        <select value={s.defaultSort} onChange={(e) => update({ defaultSort: e.target.value as Settings["defaultSort"] })}>
          {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
      </div>

      <h2 style={{ marginTop: 28 }}>Читалка</h2>
      <div style={row}>
        <div><div style={labelStyle}>Тема по умолчанию</div></div>
        <select value={s.readerTheme} onChange={(e) => update({ readerTheme: e.target.value as Settings["readerTheme"] })}>
          <option value="light">Светлая</option>
          <option value="dark">Тёмная</option>
          <option value="sepia">Сепия</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Режим листания по умолчанию</div></div>
        <select value={s.readerPaging} onChange={(e) => update({ readerPaging: e.target.value as Settings["readerPaging"] })}>
          <option value="scroll">Непрерывная прокрутка</option>
          <option value="paged">Постранично</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Вписывание страницы</div><div style={hintStyle}>Как страница подгоняется под экран</div></div>
        <select value={s.readerFit} onChange={(e) => update({ readerFit: e.target.value as Settings["readerFit"] })}>
          <option value="page">Вписать целиком</option>
          <option value="width">По ширине экрана</option>
          <option value="height">По высоте экрана</option>
          <option value="custom">Произвольный масштаб</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Без полей по умолчанию</div><div style={hintStyle}>Страница на всю ширину/высоту без отступов</div></div>
        <input type="checkbox" checked={s.readerMargins === "none"} onChange={(e) => update({ readerMargins: e.target.checked ? "none" : "medium", readerNoMargins: e.target.checked })} />
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Гарнитура текста</div><div style={hintStyle}>Для FB2/TXT и EPUB</div></div>
        <select value={s.readerFontFamily} onChange={(e) => update({ readerFontFamily: e.target.value as Settings["readerFontFamily"] })}>
          <option value="georgia">Georgia (книжная с засечками)</option>
          <option value="sans">Системный гротеск</option>
          <option value="verdana">Verdana (читаемая)</option>
          <option value="mono">Моноширинная</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Межстрочный интервал</div></div>
        <select value={String(s.readerLineHeight)} onChange={(e) => update({ readerLineHeight: Number(e.target.value) })}>
          {[1.3, 1.5, 1.65, 1.8, 2].map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Ширина колонки текста</div><div style={hintStyle}>Для FB2/TXT/DOCX и подобных</div></div>
        <select value={s.readerColumnWidth} onChange={(e) => update({ readerColumnWidth: e.target.value as Settings["readerColumnWidth"] })}>
          <option value="narrow">Узкая (560)</option>
          <option value="medium">Средняя (760)</option>
          <option value="wide">Широкая (980)</option>
          <option value="full">Во всю ширину</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Поля страниц</div><div style={hintStyle}>Отступы вокруг страницы во всех режимах</div></div>
        <select value={s.readerMargins} onChange={(e) => update({ readerMargins: e.target.value as Settings["readerMargins"], readerNoMargins: e.target.value === "none" })}>
          <option value="narrow">Узкие</option>
          <option value="medium">Средние</option>
          <option value="wide">Широкие</option>
          <option value="none">Без полей</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Размер шрифта текста</div><div style={hintStyle}>FB2/TXT и EPUB; также меняется кнопками A−/A+ и зумом</div></div>
        <select value={String(s.readerFontSize)} onChange={(e) => update({ readerFontSize: Number(e.target.value) })}>
          {[14, 16, 18, 20, 22, 26].map((v) => <option key={v} value={v}>{v}px</option>)}
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Базовый масштаб PDF/DJVU</div><div style={hintStyle}>Применяется в режиме «Произвольный масштаб»</div></div>
        <select value={String(s.readerZoom)} onChange={(e) => update({ readerZoom: Number(e.target.value) })}>
          {[0.75, 1, 1.25, 1.5, 2, 2.5].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Анимация перелистывания</div><div style={hintStyle}>Эффект переворота страницы в постраничном режиме</div></div>
        <input type="checkbox" checked={s.turnAnimation} onChange={(e) => update({ turnAnimation: e.target.checked })} />
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Режим перелистывания</div><div style={hintStyle}>Только в постраничном режиме; в непрерывной прокрутке анимаций нет</div></div>
        <select value={s.readerTurnMode ?? "curl"} onChange={(e) => { const m = e.target.value as Settings["readerTurnMode"]; update({ readerTurnMode: m, turnAnimation: m !== "none" }); }}>
          <option value="curl">Загиб страницы</option>
          <option value="slide">Слайд</option>
          <option value="fade">Растворение</option>
          <option value="none">Без анимации</option>
        </select>
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Автоскрытие элементов управления</div><div style={hintStyle}>Меню, стрелки и панель исчезают после паузы</div></div>
        <input type="checkbox" checked={s.autoHide} onChange={(e) => update({ autoHide: e.target.checked })} />
      </div>
      <div style={row}>
        <div><div style={labelStyle}>Задержка автоскрытия</div></div>
        <select value={String(s.autoHideDelay)} disabled={!s.autoHide} onChange={(e) => update({ autoHideDelay: Number(e.target.value) })}>
          {[2, 3, 5, 8, 10].map((d) => <option key={d} value={d}>{d} сек</option>)}
        </select>
      </div>

      <h2 style={{ marginTop: 28 }}>Плагины: перевод, словарь, озвучка</h2>
      <p style={{ color: "#666", fontSize: 14, lineHeight: 1.5 }}>
        В меню «Сервис» читалки: перевод видимого текста, словарь по двойному клику и озвучка.
        Свои плагины — ES-модули по URL с экспортом <code>default {'{ id, name, translateText?, defineWord?, speak? }'}</code>.
      </p>
      <div style={row}>
        <div><div style={labelStyle}>Язык перевода</div></div>
        <select value={s.targetLang} onChange={(e) => update({ targetLang: e.target.value })}>
          <option value="ru">Русский</option>
          <option value="en">English</option>
          <option value="de">Deutsch</option>
          <option value="fr">Français</option>
          <option value="es">Español</option>
          <option value="it">Italiano</option>
          <option value="pt">Português</option>
          <option value="zh">中文</option>
          <option value="ja">日本語</option>
        </select>
      </div>
      {[...BUILTIN_PLUGINS, ...customPlugins].map((p) => (
        <div key={p.id} style={row}>
          <div>
            <div style={labelStyle}>{p.name}</div>
            <div style={hintStyle}>{p.description}{p.translateText ? " · перевод" : ""}{p.defineWord ? " · словарь" : ""}{p.speak ? " · озвучка" : ""}</div>
          </div>
          <input
            type="checkbox"
            checked={(s.enabledPlugins ?? []).includes(p.id)}
            onChange={(e) => {
              const list = s.enabledPlugins ?? [];
              update({ enabledPlugins: e.target.checked ? [...list, p.id] : list.filter((x) => x !== p.id) });
            }}
          />
        </div>
      ))}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: "12px 0", alignItems: "center" }}>
        <input value={pluginUrl} onChange={(e) => setPluginUrl(e.target.value)} placeholder="https://example.com/my-plugin.js"
          style={{ padding: "9px 12px", flex: "1 1 340px", minWidth: 240, borderRadius: 8, border: "1px solid #ccc" }} />
        <button
          onClick={async () => {
            const url = pluginUrl.trim();
            if (!url) return;
            const urls = [...(s.customPlugins ?? []), url];
            update({ customPlugins: urls });
            const loaded = await loadCustomPlugins();
            setCustomPlugins(loaded);
            setPluginUrl("");
            const match = loaded[loaded.length - 1];
            if (match) {
              if (!(s.enabledPlugins ?? []).includes(match.id)) {
                update({ enabledPlugins: [...(s.enabledPlugins ?? []), match.id], customPlugins: urls });
              }
              setPluginNotice(`Плагин подключён: ${match.name}`);
            } else {
              setPluginNotice("Не удалось загрузить плагин по этому URL (проверьте, что это ES-модуль с default-экспортом плагина).");
            }
          }}
          style={{ padding: "9px 16px", borderRadius: 999, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}
        >
          Подключить плагин
        </button>
      </div>
      {(s.customPlugins ?? []).map((url) => (
        <div key={url} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", fontSize: 13, color: "#555" }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{url}</span>
          <button
            onClick={() => update({ customPlugins: (s.customPlugins ?? []).filter((u) => u !== url) })}
            style={{ background: "none", border: "none", color: "#c62828", cursor: "pointer" }}
          >
            Удалить
          </button>
        </div>
      ))}
      {pluginNotice && <p style={{ color: "#555", fontSize: 14 }}>{pluginNotice}</p>}

      <h2 style={{ marginTop: 28 }}>OPDS-сервер (своя библиотека)</h2>
      <p style={{ color: "#666", fontSize: 14, lineHeight: 1.5 }}>
        Раздаёт вашу библиотеку как OPDS-каталог в локальной сети: другие читалки (Apple Books, KOReader, Moon+ и т.д.)
        смогут подключаться по адресу ниже и скачивать книги. Без пароля — только для доверенной домашней сети.
      </p>
      <div style={row}>
        <div><div style={labelStyle}>Сервер OPDS включён</div><div style={hintStyle}>{opdsOn ? opdsUrl : "Порт сервера"}</div></div>
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="number" value={opdsPort} min={1024} max={65535} disabled={opdsOn}
            onChange={(e) => setOpdsPort(Number(e.target.value) || 7890)}
            style={{ padding: "8px 10px", width: 110 }} />
          <input type="checkbox" checked={opdsOn} onChange={(e) => void toggleOpdsServer(e.target.checked)} />
        </span>
      </div>
      {opdsOn && opdsUrl && (
        <p style={{ fontSize: 14 }}>
          Адрес каталога: <code style={{ background: "#f1eee7", padding: "2px 8px", borderRadius: 4 }}>{opdsUrl}</code>{" "}
          <button onClick={() => { void navigator.clipboard?.writeText(opdsUrl); setSyncStatus("Адрес OPDS скопирован в буфер обмена"); }}
            style={{ padding: "6px 14px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
            Копировать
          </button>
        </p>
      )}

      <h2 style={{ marginTop: 28 }}>Синхронизация и резервное копирование</h2>
      <p style={{ color: "#666", fontSize: 14, lineHeight: 1.5 }}>
        Резервная копия — один архив: метаданные библиотеки, закладки, позиции чтения и сами файлы книг.
        WebDAV поддерживают Яндекс.Диск, Nextcloud, pCloud и другие сервисы; S3 — AWS S3, MinIO и совместимые хранилища.
        Провайдеры с OAuth (Google Drive, OneDrive, Dropbox, iCloud, MEGA, Box) требуют зарегистрированного приложения — добавим позже, если дадите OAuth-ключи.
        Пароль хранится локально на этом устройстве.
      </p>
      <div style={row}>
        <div><div style={labelStyle}>Провайдер</div></div>
        <select value={cfg.provider} onChange={(e) => updateCfg({ provider: e.target.value as SyncProvider })}>
          <option value="webdav">WebDAV (Яндекс.Диск, Nextcloud, pCloud…)</option>
          <option value="s3">S3 Object Storage (AWS, MinIO…)</option>
        </select>
      </div>
      {cfg.provider === "webdav" ? (
        <>
          <div style={row}>
            <div><div style={labelStyle}>URL WebDAV</div><div style={hintStyle}>Например https://webdav.yandex.ru или https://cloud.example/remote.php/dav/files/user</div></div>
            <input value={cfg.url} onChange={(e) => updateCfg({ url: e.target.value })} placeholder="https://…" style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Имя пользователя</div></div>
            <input value={cfg.username} onChange={(e) => updateCfg({ username: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Пароль</div><div style={hintStyle}>Для Яндекс.Диска — пароль приложения</div></div>
            <input type="password" value={cfg.password} onChange={(e) => updateCfg({ password: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
        </>
      ) : (
        <>
          <div style={row}>
            <div><div style={labelStyle}>Endpoint</div><div style={hintStyle}>Например https://s3.amazonaws.com или http://localhost:9000</div></div>
            <input value={cfg.endpoint} onChange={(e) => updateCfg({ endpoint: e.target.value })} placeholder="https://…" style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Bucket</div></div>
            <input value={cfg.bucket} onChange={(e) => updateCfg({ bucket: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Регион</div></div>
            <input value={cfg.region} onChange={(e) => updateCfg({ region: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Access Key</div></div>
            <input value={cfg.accessKey} onChange={(e) => updateCfg({ accessKey: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
          <div style={row}>
            <div><div style={labelStyle}>Secret Key</div></div>
            <input type="password" value={cfg.secretKey} onChange={(e) => updateCfg({ secretKey: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
          </div>
        </>
      )}
      <div style={row}>
        <div><div style={labelStyle}>Путь к архиву</div><div style={hintStyle}>Файл резервной копии в хранилище</div></div>
        <input value={cfg.remotePath} onChange={(e) => updateCfg({ remotePath: e.target.value })} style={{ padding: "8px 10px", width: 300, maxWidth: "60vw" }} />
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", padding: "10px 0" }}>
        <button disabled={syncBusy} onClick={() => void runSync("test")} style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
          Проверить соединение
        </button>
        <button disabled={syncBusy} onClick={() => void runSync("upload")} style={{ padding: "9px 16px", borderRadius: 999, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}>
          Создать резервную копию
        </button>
        <button disabled={syncBusy} onClick={() => void runSync("download")} style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
          Восстановить из копии
        </button>
      </div>
      {syncStatus && <p style={{ color: "#555", fontSize: 14 }}>{syncStatus}</p>}

      <h2 style={{ marginTop: 28 }}>Обновления приложения</h2>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "8px 0" }}>
        <button disabled={updBusy} onClick={() => void checkUpdates()} style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: updBusy ? "wait" : "pointer" }}>
          {updBusy ? "Проверяем…" : "Проверить обновления"}
        </button>
        <span style={{ fontSize: 14, color: "#555" }}>Новые версии скачиваются с GitHub и проверяются по подписи.</span>
      </div>
      {updStatus && <p style={{ color: "#555", fontSize: 14 }}>{updStatus}</p>}

      <h2 style={{ marginTop: 28 }}>Данные библиотеки</h2>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", padding: "8px 0" }}>
        <button onClick={exportLibrary} style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
          Экспорт библиотеки (JSON)
        </button>
        <label style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
          Импорт библиотеки…
          <input type="file" accept=".json,application/json" onChange={importLibrary} style={{ display: "none" }} />
        </label>
        <button
          onClick={() => {
            if (window.confirm("Сбросить локальную библиотеку? Книги на полках будут удалены (файлы можно будет добавить снова).")) {
              resetLibrary();
              try { localStorage.removeItem("bookmarks:v1"); } catch { /* ignore */ }
              setNotice("Библиотека сброшена.");
            }
          }}
          style={{ padding: "9px 16px", borderRadius: 999, border: "1px solid #f2b8b5", background: "#fff", color: "#c62828", cursor: "pointer" }}
        >
          Сбросить библиотеку
        </button>
      </div>
    </div>
  );
}
