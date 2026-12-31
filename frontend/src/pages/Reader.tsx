import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Overlayer } from "foliate-js/overlayer.js";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { DEMO_BOOKS } from "../lib/demoBooks";
import { addBookmark, addHighlight, findBookmark, HIGHLIGHT_COLORS, listHighlights, registerOpenedFile, removeBookmark, removeHighlight, updateHighlightNote, updateProgressByKey, type Highlight } from "../lib/library";
import { loadSettings, saveSettings, type Settings } from "../lib/settings";
import { defineWord, loadCustomPlugins, pluginEnabled, speakText, stopSpeaking, translateText, type WordDefinition } from "../lib/plugins";
import { djvuPageBaseSize, djvuPageText, loadDjvuDocument, renderDjvuPageToCanvas } from "../lib/djvu";
import { type ArchiveEntry, archiveImageEntries, decodeTextBuffer, docPageImages, docParagraphs, docxParagraphs, mhtmlToHtml, pptxSlides, rtfToParagraphs, tarImageEntries, zipImageEntries } from "../lib/binaryFormats";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

type Theme = "light" | "dark" | "sepia";
type Paging = "scroll" | "paged";

const THEMES: Record<Theme, { bg: string; fg: string; panel: string; label: string }> = {
  light: { bg: "#f5f2ea", fg: "#1a1a1a", panel: "#ffffff", label: "Светлая" },
  dark: { bg: "#121212", fg: "#e8e8e8", panel: "#1e1e1e", label: "Тёмная" },
  sepia: { bg: "#f4ecd8", fg: "#433422", label: "Сепия", panel: "#efe3c8" },
};

const FONT_STACKS: Record<string, string> = {
  georgia: "Georgia, 'Times New Roman', serif",
  sans: "'Segoe UI', system-ui, -apple-system, sans-serif",
  verdana: "Verdana, Geneva, sans-serif",
  mono: "Consolas, 'Courier New', monospace",
};

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

function parseFb2(xmlText: string): { title: string; paragraphs: string[] } {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const title =
    doc.getElementsByTagName("book-title")[0]?.textContent?.trim() ||
    doc.getElementsByTagName("title")[0]?.textContent?.trim() ||
    "FB2 книга";
  const paragraphs: string[] = [];
  const bodies = doc.getElementsByTagName("body");
  for (let b = 0; b < bodies.length; b++) {
    const ps = bodies[b].getElementsByTagName("p");
    for (let i = 0; i < ps.length; i++) {
      const t = ps[i].textContent?.trim();
      if (t) paragraphs.push(t);
    }
  }
  if (!paragraphs.length) {
    const all = doc.getElementsByTagName("p");
    for (let i = 0; i < all.length; i++) {
      const t = all[i].textContent?.trim();
      if (t) paragraphs.push(t);
    }
  }
  return { title, paragraphs };
}

interface SearchResult {
  snippet: string;
  page?: number;
  cfi?: string;
  paraIndex?: number;
  section?: string;
}

export default function Reader() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const passedFile = (location.state as { file?: File } | null)?.file;
  const gotoMark = (location.state as { goto?: { page?: number; ratio?: number; cfi?: string } } | null)?.goto;

  const overlayRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const perspRef = useRef<HTMLDivElement>(null);
  const snapshotRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const textWrapRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<any>(null); // foliate-view element (EPUB engine)
  const epubRestoreRef = useRef(false);
  const pdfRef = useRef<any>(null);
  const djvuRef = useRef<any>(null);
  const pdfKeyRef = useRef<string>("");
  const fileSizeRef = useRef(0);
  const pendingRestoreRef = useRef<number | null>(null);
  const lastPosSaveRef = useRef(0);
  const idleTimer = useRef<number | undefined>(undefined);
  const openMenuRef = useRef<string | null>(null);

  const [title, setTitle] = useState("");
  const [status, setStatus] = useState("");
  const [textParas, setTextParas] = useState<string[] | null>(null);
  const [isEpub, setIsEpub] = useState(false);
  const [isPdf, setIsPdf] = useState(false);
  const [isDjvu, setIsDjvu] = useState(false);
  const [isImageBook, setIsImageBook] = useState(false);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const imagesRef = useRef<{ url: string; w: number; h: number; img: HTMLImageElement }[]>([]);
  const [numPages, setNumPages] = useState(0);
  const [pdfPage, setPdfPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [percent, setPercent] = useState(0);
  const [fontSize, setFontSize] = useState(() => loadSettings().readerFontSize || 18);
  const [textPage, setTextPage] = useState(0);
  const [theme, setTheme] = useState<Theme>(() => loadSettings().readerTheme);
  const [fileName, setFileName] = useState("");

  // View settings
  const [noMargins, setNoMargins] = useState(() => loadSettings().readerNoMargins);
  const [readerFontFamily] = useState(() => loadSettings().readerFontFamily);
  const [readerLineHeight] = useState(() => loadSettings().readerLineHeight);
  const [readerColumnWidth] = useState(() => loadSettings().readerColumnWidth);
  const [readerMargins, setReaderMargins] = useState<Settings["readerMargins"]>(() =>
    loadSettings().readerMargins ?? (loadSettings().readerNoMargins ? "none" : "medium"));
  const marginPx = readerMargins === "none" ? 0 : readerMargins === "narrow" ? 8 : readerMargins === "wide" ? 48 : 24;
  const fontStack = FONT_STACKS[readerFontFamily] ?? FONT_STACKS.georgia;
  const columnPx = readerColumnWidth === "full" ? null : readerColumnWidth === "narrow" ? 560 : readerColumnWidth === "wide" ? 980 : 760;

  function applyMargins(key: Settings["readerMargins"]) {
    setReaderMargins(key);
    setNoMargins(key === "none");
    saveSettings({ ...loadSettings(), readerMargins: key, readerNoMargins: key === "none" });
  }

  useEffect(() => {
    saveSettings({ ...loadSettings(), readerFontSize: fontSize });
  }, [fontSize]);

  function epubThemeCss(fs: number = fontSize): string {
    return `html{font-family:${fontStack}!important;font-size:${Math.round((fs / 18) * 100)}%!important;line-height:${readerLineHeight}!important}`;
  }
  function applyEpubTheme(fs?: number) {
    try { renditionRef.current?.renderer?.setStyles?.(epubThemeCss(fs)); } catch { /* ignore */ }
  }

  useEffect(() => {
    if (!isEpub) return;
    applyEpubTheme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontStack, readerLineHeight, isEpub]);
  const [paging, setPaging] = useState<Paging>(() => loadSettings().readerPaging);
  const [twoPage, setTwoPage] = useState(() => loadSettings().readerTwoPage ?? false);
  const [rotation, setRotation] = useState(0);
  const [fitMode, setFitMode] = useState<"page" | "width" | "height" | "custom">(() => loadSettings().readerFit);
  const [turnMode, setTurnMode] = useState<Settings["readerTurnMode"]>(() => loadSettings().readerTurnMode ?? "curl");

  function applyTurnMode(mode: Settings["readerTurnMode"]) {
    setTurnMode(mode);
    saveSettings({ ...loadSettings(), readerTurnMode: mode, turnAnimation: mode !== "none" });
  }

  const pagingRef = useRef(paging);
  pagingRef.current = paging;
  const fitModeRef = useRef(fitMode);
  fitModeRef.current = fitMode;

  // Reflowable EPUB chapters must rewrap to the window: neutralize fixed
  // body widths/zooms baked in by converters (they push the column past the
  // right edge), and cap the text column by fit mode / column-width setting.
  function applyFoliateTextCss() {
    const view = renditionRef.current;
    if (!view) return;
    // Fixed-layout (pre-paginated) books are scaled page-by-page by foliate's
    // fixed-layout renderer — never reflow them or touch their page widths.
    if (view.isFixedLayout || view.book?.rendition?.layout === "pre-paginated") return;
    const sc = scrollRef.current;
    const areaW = Math.max(200, (sc?.clientWidth ?? window.innerWidth) - marginPx * 2);
    const maxW = fitModeRef.current === "width" ? areaW : (columnPx ?? areaW);
    try {
      // In paginated flow our max-inline-size breaks paginator page geometry
      // (clipped/shifted columns) — there its 720px default must govern.
      // In scrolled flow paginator uses this as the body column cap.
      if (pagingRef.current === "scroll") view.renderer?.setAttribute("max-inline-size", `${Math.round(maxW)}px`);
      else view.renderer?.removeAttribute?.("max-inline-size");
    } catch { /* ignore */ }
    const contents = view.renderer?.getContents?.() ?? [];
    for (const c of contents) {
      const doc: Document | undefined = c?.doc;
      if (!doc?.head || !doc?.body) continue;
      doc.getElementById("reader-text-style")?.remove();
      // Paginated mode: foliate's columnize() owns the layout geometry —
      // any width overrides from us shift/clip its pages. Only neutralize
      // fixed widths in scrolled flow, where paginator only caps body width.
      if (pagingRef.current !== "scroll") continue;
      const style = doc.createElement("style");
      style.id = "reader-text-style";
      style.textContent = `html{width:auto!important;min-width:0!important;zoom:1!important;transform:none!important}body{width:auto!important;min-width:0!important;max-width:${Math.round(maxW)}px!important;margin:0 auto!important;padding:24px!important;box-sizing:border-box!important}img,svg,table{max-width:100%!important}img{height:auto!important}`;
      doc.head.appendChild(style);
    }
  }

  function applyTheme(t: Theme) {
    setTheme(t);
    saveSettings({ ...loadSettings(), readerTheme: t });
  }

  function applyPaging(mode: Paging) {
    const fit: Settings["readerFit"] = mode === "scroll" ? "width" : "page";
    setPaging(mode);
    setFitMode(fit);
    saveSettings({ ...loadSettings(), readerPaging: mode, readerFit: fit });
  }

  function applyFit(mode: Settings["readerFit"]) {
    setFitMode(mode);
    saveSettings({ ...loadSettings(), readerFit: mode });
  }

  function applyTwoPage(v: boolean) {
    setTwoPage(v);
    saveSettings({ ...loadSettings(), readerTwoPage: v });
  }
  const [zoom, setZoom] = useState(() => loadSettings().readerZoom);
  const [displayPct, setDisplayPct] = useState(150);
  const [resizeTick, setResizeTick] = useState(0);
  const lastCssScaleRef = useRef(1.5);
  const [immersive, setImmersive] = useState(false);
  const [isFs, setIsFs] = useState(false);
  const [uiVisible, setUiVisible] = useState(true);
  const [bottomHot, setBottomHot] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [dictPopup, setDictPopup] = useState<{ word: string; def?: WordDefinition; loading: boolean } | null>(null);
  const [hlPanel, setHlPanel] = useState(false);
  const [selBar, setSelBar] = useState<{ text: string; cfi?: string } | null>(null);
  const [hlTick, setHlTick] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchMsg, setSearchMsg] = useState("");
  const [dictEnabled, setDictEnabledState] = useState(() => pluginEnabled("dictionary"));
  const [speaking, setSpeaking] = useState(false);
  const dictEnabledRef = useRef(dictEnabled);
  const nextPageRef = useRef<() => Promise<void>>(async () => {});
  const prevPageRef = useRef<() => Promise<void>>(async () => {});
  const toggleFsRef = useRef<() => Promise<void>>(async () => {});
  const isFsRef = useRef(false);
  isFsRef.current = isFs;
  const wakeRef = useRef<() => void>(() => {});
  const navigateRef = useRef(navigate);
  const epubSnapshotRef = useRef<string | null>(null);
  const epubGotoRef = useRef<string | undefined>(undefined);
  const textOriginalRef = useRef<string[] | null>(null);
  const showingPageTextRef = useRef(false);

  function setDictEnabled(v: boolean) {
    dictEnabledRef.current = v;
    setDictEnabledState(v);
  }

  useEffect(() => {
    void loadCustomPlugins();
    return () => stopSpeaking();
  }, []);

  const demo = id ? DEMO_BOOKS.find((b) => b.id === id) : undefined;
  const t = THEMES[theme];
  const uiShown = uiVisible;
  const pillShown = uiShown && bottomHot;
  const step = twoPage ? 2 : 1;

  const saveProgress = useCallback((key: string, value: string) => {
    try { localStorage.setItem(`progress:${key}`, value); } catch { /* ignore */ }
  }, []);

  // Position identity: "<fileName>:<size>" so different books sharing a file
  // name do not share position/progress/bookmarks. Reads fall back to the
  // legacy bare fileName key.
  function posKey(): string {
    return fileName && fileSizeRef.current ? `${fileName}:${fileSizeRef.current}` : fileName;
  }
  function legacyPosKey(key: string): string {
    return key.replace(/:\d+$/, "");
  }
  function readPosRaw(prefix: string, key: string): string | null {
    try {
      return localStorage.getItem(`${prefix}:${key}`) ?? localStorage.getItem(`${prefix}:${legacyPosKey(key)}`);
    } catch { return null; }
  }

  const waitViewer = useCallback(async (): Promise<HTMLDivElement | null> => {
    for (let i = 0; i < 20 && !viewerRef.current; i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return viewerRef.current;
  }, []);

  const lazyObsRef = useRef<IntersectionObserver | null>(null);
  // Generation counter: a newer container render supersedes in-flight ones,
  // which abort at checkpoints instead of appending stale pages.
  const renderGenRef = useRef(0);
  const searchGenRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchOpenRef = useRef(false);

  function computeCssScale(baseW: number, baseH: number): number {
    const container = scrollRef.current;
    const cols = twoPage ? 2 : 1;
    const availW = Math.max(200, ((container?.clientWidth ?? window.innerWidth) - (marginPx === 0 ? 8 : marginPx * 2)) / cols - (cols > 1 ? 8 : 0));
    const availH = Math.max(200, (container?.clientHeight ?? window.innerHeight) - (marginPx === 0 ? 8 : marginPx * 2 + 28));
    let cssScale: number;
    if (fitMode === "width") cssScale = availW / baseW;
    else if (fitMode === "height") cssScale = availH / baseH;
    else if (fitMode === "page") cssScale = Math.min(availW / baseW, availH / baseH);
    else cssScale = zoom;
    lastCssScaleRef.current = cssScale;
    setDisplayPct(Math.round(cssScale * 100));
    return cssScale;
  }

  function makePageWrap(viewer: HTMLDivElement, p: number, total: number): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.dataset.page = String(p);
    wrap.style.cssText = `margin:0 auto ${marginPx === 0 ? "0" : "20px"};width:fit-content;max-width:100%`;
    if (marginPx > 0) {
      const label = document.createElement("div");
      label.textContent = `Страница ${p} из ${total}`;
      label.style.cssText = "font-family:sans-serif;font-size:12px;color:#999;margin-bottom:6px;text-align:center";
      wrap.appendChild(label);
    }
    viewer.appendChild(wrap);
    return wrap;
  }

  function makePageBox(wrap: HTMLDivElement, cssW: number, cssH: number, cssScale: number, p: number): HTMLDivElement {
    const box = document.createElement("div");
    box.dataset.box = "1";
    box.dataset.page = String(p);
    box.dataset.cssscale = String(cssScale);
    box.style.cssText = `position:relative;width:${cssW}px;height:${cssH}px;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.3);margin:0 auto`;
    wrap.appendChild(box);
    return box;
  }

  function evictBox(box: HTMLElement) {
    if (box.dataset.rendered === "1") {
      box.innerHTML = "";
      box.dataset.rendered = "";
    }
  }

  async function fillPdfBox(box: HTMLElement, p: number, pdf: any) {
    if (box.dataset.rendered === "1") return;
    box.dataset.rendered = "1";
    try {
      const page = await pdf.getPage(p);
      if (!box.isConnected) { box.dataset.rendered = ""; return; }
      const cssScale = parseFloat(box.dataset.cssscale || "1.5");
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: cssScale * dpr, rotation });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.cssText = "display:block;width:100%;height:100%";
      box.appendChild(canvas);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (!box.isConnected) return;
      let nonWhite = 0;
      try {
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 0; i < data.length; i += 64) {
          if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) nonWhite++;
        }
      } catch { nonWhite = 1; }
      if (nonWhite === 0) {
        const tc: any = await page.getTextContent();
        const text = tc.items.map((it: any) => ("str" in it ? it.str : "")).join(" ").trim();
        if (text) {
          const div = document.createElement("div");
          div.style.cssText = "color:#111;padding:24px;white-space:pre-wrap;font-family:Georgia,serif";
          div.textContent = text;
          box.appendChild(div);
          box.style.height = "auto";
          canvas.style.display = "none";
        }
      }
    } catch (err) {
      box.dataset.rendered = "";
      if (box.isConnected) {
        const div = document.createElement("div");
        div.style.cssText = "background:#fff;color:#900;padding:16px";
        div.textContent = `Ошибка рендера страницы ${p}: ${err instanceof Error ? err.message : String(err)}`;
        box.appendChild(div);
      }
    }
  }

  async function buildLazyPdf(viewer: HTMLDivElement, pdf: any, gen?: number) {
    lazyObsRef.current?.disconnect();
    viewer.innerHTML = "";
    viewer.style.cssText = twoPage
      ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
      : "display:block";
    const total = pdf.numPages;
    for (let p = 1; p <= total; p++) {
      if (gen !== undefined && gen !== renderGenRef.current) return;
      const page = await pdf.getPage(p);
      if (gen !== undefined && gen !== renderGenRef.current) return;
      const base = page.getViewport({ scale: 1, rotation });
      const cssScale = computeCssScale(base.width, base.height);
      const wrap = makePageWrap(viewer, p, total);
      makePageBox(wrap, Math.floor(base.width * cssScale), Math.floor(base.height * cssScale), cssScale, p);
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          const box = en.target as HTMLElement;
          const p = Number(box.dataset.page);
          if (en.isIntersecting) void fillPdfBox(box, p, pdf);
          else evictBox(box);
        }
      },
      { root: scrollRef.current, rootMargin: "150% 0px 150% 0px", threshold: 0 }
    );
    lazyObsRef.current = obs;
    viewer.querySelectorAll("[data-box]").forEach((b) => obs.observe(b));
  }

  function fillDjvuBox(box: HTMLElement, p: number, doc: any) {
    if (box.dataset.rendered === "1") return;
    box.dataset.rendered = "1";
    try {
      const cssScale = parseFloat(box.dataset.cssscale || "1.5");
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetDpi = Math.max(50, Math.min(600, Math.round(cssScale * dpr * 72)));
      const canvas = renderDjvuPageToCanvas(doc, p - 1, targetDpi, rotation);
      canvas.style.cssText = "display:block;width:100%;height:100%";
      box.appendChild(canvas);
    } catch (err) {
      box.dataset.rendered = "";
      if (box.isConnected) {
        const div = document.createElement("div");
        div.style.cssText = "background:#fff;color:#900;padding:16px";
        div.textContent = `Ошибка рендера страницы ${p}: ${err instanceof Error ? err.message : String(err)}`;
        box.appendChild(div);
      }
    }
  }

  function buildLazyDjvu(viewer: HTMLDivElement, doc: any) {
    lazyObsRef.current?.disconnect();
    viewer.innerHTML = "";
    viewer.style.cssText = twoPage
      ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
      : "display:block";
    const total = doc.page_count();
    const swap = ((rotation % 360) + 360) % 360 === 90 || ((rotation % 360) + 360) % 360 === 270;
    let fallback = { width: 600, height: 800 };
    for (let p = 1; p <= total; p++) {
      let base = fallback;
      try { base = djvuPageBaseSize(doc, p - 1); fallback = base; } catch { /* use previous size */ }
      const baseW = swap ? base.height : base.width;
      const baseH = swap ? base.width : base.height;
      const cssScale = computeCssScale(baseW, baseH);
      const wrap = makePageWrap(viewer, p, total);
      makePageBox(wrap, Math.floor(baseW * cssScale), Math.floor(baseH * cssScale), cssScale, p);
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          const box = en.target as HTMLElement;
          const p = Number(box.dataset.page);
          if (en.isIntersecting) fillDjvuBox(box, p, doc);
          else evictBox(box);
        }
      },
      { root: scrollRef.current, rootMargin: "150% 0px 150% 0px", threshold: 0 }
    );
    lazyObsRef.current = obs;
    viewer.querySelectorAll("[data-box]").forEach((b) => obs.observe(b));
  }

  // ---------- PDF rendering ----------
  const renderPdfPage = useCallback(async (viewer: HTMLDivElement, pdf: any, p: number, gen?: number) => {
    const stale = () => gen !== undefined && gen !== renderGenRef.current;
    const page = await pdf.getPage(p);
    if (stale()) return;
    const baseVp = page.getViewport({ scale: 1, rotation });
    const cssScale = computeCssScale(baseVp.width, baseVp.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: cssScale * dpr, rotation });
    const wrap = makePageWrap(viewer, p, pdf.numPages);
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.cssText = `display:block;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.3);width:${Math.floor(baseVp.width * cssScale)}px;height:${Math.floor(baseVp.height * cssScale)}px`;
    wrap.appendChild(canvas);
    viewer.appendChild(wrap);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    if (stale()) { wrap.remove(); return; }

    let nonWhite = 0;
    try {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < data.length; i += 64) {
        if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) nonWhite++;
      }
    } catch { nonWhite = 1; }
    if (nonWhite === 0) {
      const tc: any = await page.getTextContent();
      if (stale()) { wrap.remove(); return; }
      const text = tc.items.map((it: any) => ("str" in it ? it.str : "")).join(" ").trim();
      if (text) {
        const div = document.createElement("div");
        div.style.cssText = "background:#fff;color:#111;padding:24px;white-space:pre-wrap;font-family:Georgia,serif;box-shadow:0 1px 6px rgba(0,0,0,.25)";
        div.textContent = text;
        wrap.appendChild(div);
        canvas.style.display = "none";
      }
    }
  }, [fitMode, zoom, rotation, noMargins, twoPage]);

  const renderPdf = useCallback(async () => {
    const pdf = pdfRef.current;
    if (!pdf) return;
    const gen = ++renderGenRef.current;
    const stale = () => gen !== renderGenRef.current;
    const viewer = await waitViewer();
    if (!viewer || stale()) return;
    // Preserve scroll position across re-renders (menu show/hide, resize, fit changes)
    const sc = scrollRef.current;
    const oldTop = sc?.scrollTop ?? 0;
    const oldHeight = sc?.scrollHeight ?? 0;
    const capturedRatio = pendingRestoreRef.current ?? (oldHeight > 0 ? oldTop / oldHeight : 0);
    viewer.innerHTML = "";
    if (paging === "scroll") {
      await buildLazyPdf(viewer, pdf, gen);
    } else {
      viewer.style.cssText = twoPage
        ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
        : "display:block";
      for (let p = pdfPage; p < Math.min(pdfPage + step, pdf.numPages + 1); p++) {
        if (stale()) return;
        try { await renderPdfPage(viewer, pdf, p, gen); } catch { /* shown below */ }
      }
    }
    if (stale()) return;
    if (paging === "paged") setPercent(pdf.numPages ? Math.round((pdfPage / pdf.numPages) * 100) : 0);
    if (paging === "scroll" && sc) {
      pendingRestoreRef.current = null;
      requestAnimationFrame(() => {
        sc.scrollTop = capturedRatio * sc.scrollHeight;
      });
    }
  }, [paging, pdfPage, step, renderPdfPage, waitViewer, resizeTick]);

  // ---------- DJVU rendering (same fit/paging rules as PDF) ----------
  const renderDjvuPage = useCallback(async (viewer: HTMLDivElement, doc: any, p: number) => {
    const base = djvuPageBaseSize(doc, p - 1);
    const swap = ((rotation % 360) + 360) % 360 === 90 || ((rotation % 360) + 360) % 360 === 270;
    const baseW = swap ? base.height : base.width;
    const baseH = swap ? base.width : base.height;
    const cssScale = computeCssScale(baseW, baseH);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetDpi = Math.max(50, Math.min(600, Math.round(cssScale * dpr * 72)));

    const wrap = makePageWrap(viewer, p, doc.page_count());
    const canvas = renderDjvuPageToCanvas(doc, p - 1, targetDpi, rotation);
    canvas.style.cssText = `display:block;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.3);width:${Math.floor(baseW * cssScale)}px;height:${Math.floor(baseH * cssScale)}px`;
    wrap.appendChild(canvas);
    viewer.appendChild(wrap);
  }, [fitMode, zoom, rotation, noMargins, twoPage]);

  const renderDjvu = useCallback(async () => {
    const doc = djvuRef.current;
    if (!doc) return;
    const gen = ++renderGenRef.current;
    const stale = () => gen !== renderGenRef.current;
    const viewer = await waitViewer();
    if (!viewer || stale()) return;
    const sc = scrollRef.current;
    const oldTop = sc?.scrollTop ?? 0;
    const oldHeight = sc?.scrollHeight ?? 0;
    const capturedRatio = pendingRestoreRef.current ?? (oldHeight > 0 ? oldTop / oldHeight : 0);
    viewer.innerHTML = "";
    const total = doc.page_count();
    if (paging === "scroll") {
      buildLazyDjvu(viewer, doc);
    } else {
      viewer.style.cssText = twoPage
        ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
        : "display:block";
      for (let p = pdfPage; p < Math.min(pdfPage + step, total + 1); p++) {
        if (stale()) return;
        try { await renderDjvuPage(viewer, doc, p); } catch { /* error shown in scroll mode */ }
      }
    }
    if (stale()) return;
    if (paging === "paged") setPercent(total ? Math.round((pdfPage / total) * 100) : 0);
    if (paging === "scroll" && sc) {
      pendingRestoreRef.current = null;
      requestAnimationFrame(() => { sc.scrollTop = capturedRatio * sc.scrollHeight; });
    }
  }, [paging, pdfPage, step, renderDjvuPage, waitViewer, resizeTick]);

  // ---------- Image archives (CBZ/CBT comics) ----------
  function revokeImageUrls() {
    for (const im of imagesRef.current) URL.revokeObjectURL(im.url);
    imagesRef.current = [];
  }

  function drawImagePageCanvas(idx0: number, cssScale: number): HTMLCanvasElement {
    const im = imagesRef.current[idx0];
    const rot = ((rotation % 360) + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const backW = Math.max(1, Math.floor(im.w * cssScale * dpr));
    const backH = Math.max(1, Math.floor(im.h * cssScale * dpr));
    const canvas = document.createElement("canvas");
    canvas.width = swap ? backH : backW;
    canvas.height = swap ? backW : backH;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(im.img, -backW / 2, -backH / 2, backW, backH);
    return canvas;
  }

  const renderImagePage = useCallback(async (viewer: HTMLDivElement, idx0: number) => {
    const im = imagesRef.current[idx0];
    if (!im) return;
    const swap = ((rotation % 360) + 360) % 360 === 90 || ((rotation % 360) + 360) % 360 === 270;
    const baseW = swap ? im.h : im.w;
    const baseH = swap ? im.w : im.h;
    const cssScale = computeCssScale(baseW, baseH);
    const wrap = makePageWrap(viewer, idx0 + 1, imagesRef.current.length);
    const canvas = drawImagePageCanvas(idx0, cssScale);
    canvas.style.cssText = `display:block;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.3);width:${Math.floor(baseW * cssScale)}px;height:${Math.floor(baseH * cssScale)}px`;
    wrap.appendChild(canvas);
    viewer.appendChild(wrap);
  }, [rotation, noMargins, twoPage]);

  function fillImageBox(box: HTMLElement, idx0: number) {
    if (box.dataset.rendered === "1") return;
    box.dataset.rendered = "1";
    const cssScale = parseFloat(box.dataset.cssscale || "1.5");
    const canvas = drawImagePageCanvas(idx0, cssScale);
    canvas.style.cssText = "display:block;width:100%;height:100%";
    box.appendChild(canvas);
  }

  function buildLazyImages(viewer: HTMLDivElement) {
    lazyObsRef.current?.disconnect();
    viewer.innerHTML = "";
    viewer.style.cssText = twoPage
      ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
      : "display:block";
    const total = imagesRef.current.length;
    const swap = ((rotation % 360) + 360) % 360 === 90 || ((rotation % 360) + 360) % 360 === 270;
    for (let i = 0; i < total; i++) {
      const im = imagesRef.current[i];
      const baseW = swap ? im.h : im.w;
      const baseH = swap ? im.w : im.h;
      const cssScale = computeCssScale(baseW, baseH);
      const wrap = makePageWrap(viewer, i + 1, total);
      makePageBox(wrap, Math.floor(baseW * cssScale), Math.floor(baseH * cssScale), cssScale, i + 1);
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          const box = en.target as HTMLElement;
          if (en.isIntersecting) fillImageBox(box, Number(box.dataset.page) - 1);
          else evictBox(box);
        }
      },
      { root: scrollRef.current, rootMargin: "150% 0px 150% 0px", threshold: 0 }
    );
    lazyObsRef.current = obs;
    viewer.querySelectorAll("[data-box]").forEach((b) => obs.observe(b));
  }

  const renderImages = useCallback(async () => {
    if (!imagesRef.current.length) return;
    const gen = ++renderGenRef.current;
    const stale = () => gen !== renderGenRef.current;
    const viewer = await waitViewer();
    if (!viewer || stale()) return;
    const sc = scrollRef.current;
    const oldTop = sc?.scrollTop ?? 0;
    const oldHeight = sc?.scrollHeight ?? 0;
    const capturedRatio = pendingRestoreRef.current ?? (oldHeight > 0 ? oldTop / oldHeight : 0);
    viewer.innerHTML = "";
    const total = imagesRef.current.length;
    if (paging === "scroll") {
      buildLazyImages(viewer);
    } else {
      viewer.style.cssText = twoPage
        ? "display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"
        : "display:block";
      for (let p = pdfPage; p < Math.min(pdfPage + step, total + 1); p++) {
        if (stale()) return;
        try { await renderImagePage(viewer, p - 1); } catch { /* ignore */ }
      }
    }
    if (stale()) return;
    if (paging === "paged") setPercent(total ? Math.round((pdfPage / total) * 100) : 0);
    if (paging === "scroll" && sc) {
      pendingRestoreRef.current = null;
      requestAnimationFrame(() => { sc.scrollTop = capturedRatio * sc.scrollHeight; });
    }
  }, [paging, pdfPage, step, renderImagePage, waitViewer, resizeTick, twoPage]);

  const openImageEntries = useCallback(async (entries: ArchiveEntry[], key: string) => {
    pdfRef.current = null;
    djvuRef.current = null;
    revokeImageUrls();
    pdfKeyRef.current = key;
    setIsImageBook(true); setIsPdf(false); setIsDjvu(false); setIsEpub(false); setTextParas(null); setHtmlContent(null);
    setStatus("Загрузка комикса…");
    if (!entries.length) throw new Error("В архиве не нашлось изображений");
    const loaded: { url: string; w: number; h: number; img: HTMLImageElement }[] = [];
    for (const e of entries) {
      const url = URL.createObjectURL(e.data);
      const img = new Image();
      const ok = await new Promise<boolean>((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = url;
      });
      if (ok && img.naturalWidth > 0) loaded.push({ url, w: img.naturalWidth, h: img.naturalHeight, img });
      else URL.revokeObjectURL(url);
    }
    if (!loaded.length) throw new Error("Не удалось открыть ни одного изображения в архиве");
    imagesRef.current = loaded;
    const total = loaded.length;
    setNumPages(total);
    let saved: { paging?: Paging; page?: number; ratio?: number } | null = null;
    try {
      const raw = readPosRaw("pdfpos", key);
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    let startPaging: Paging = saved?.paging === "paged" || saved?.paging === "scroll" ? saved.paging : paging;
    let startPage = Math.max(1, Math.min(total, Math.floor(saved?.page ?? 1) || 1));
    pendingRestoreRef.current = typeof saved?.ratio === "number" ? saved.ratio : null;
    if (gotoMark?.page) {
      startPaging = "paged";
      startPage = Math.max(1, Math.min(total, gotoMark.page));
    } else if (typeof gotoMark?.ratio === "number") {
      startPaging = "scroll";
      pendingRestoreRef.current = gotoMark.ratio;
    }
    if (startPaging !== paging) setPaging(startPaging);
    if (startPaging === "paged") { setPdfPage(startPage); setPageInput(String(startPage)); }
    else { setPdfPage(1); setPageInput("1"); }
    setStatus("");
    await new Promise((r) => setTimeout(r, 60));
    const viewer = await waitViewer();
    if (viewer) {
      const gen = ++renderGenRef.current;
      viewer.innerHTML = "";
      if (startPaging === "paged") {
        try { await renderImagePage(viewer, startPage - 1); } catch { /* ignore */ }
        if (gen === renderGenRef.current && twoPage && startPage < total) {
          try { await renderImagePage(viewer, startPage); } catch { /* ignore */ }
        }
      } else {
        buildLazyImages(viewer);
        const sc = scrollRef.current;
        if (sc && pendingRestoreRef.current != null) {
          const ratio = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          requestAnimationFrame(() => { sc.scrollTop = ratio * sc.scrollHeight; });
        }
      }
    }
  }, [paging, twoPage, renderImagePage, waitViewer, gotoMark]);

  const openImageArchive = useCallback(async (buf: ArrayBuffer, ext: string, key: string) => {
    const entries = ext === "cbz" ? await zipImageEntries(buf) : ext === "cbt" ? tarImageEntries(buf) : await archiveImageEntries(buf);
    await openImageEntries(entries, key);
  }, [openImageEntries]);

  const openDjvu = useCallback(async (buf: ArrayBuffer, key: string) => {
    pdfRef.current = null;
    djvuRef.current = null;
    revokeImageUrls();
    pdfKeyRef.current = key;
    setIsDjvu(true); setIsPdf(false); setIsImageBook(false); setHtmlContent(null); setIsEpub(false); setTextParas(null);
    setStatus("Загрузка DJVU…");
    const doc = await loadDjvuDocument(buf);
    djvuRef.current = doc;
    const total = doc.page_count();
    setNumPages(total);
    let saved: { paging?: Paging; page?: number; ratio?: number } | null = null;
    try {
      const raw = readPosRaw("pdfpos", key);
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    let startPaging: Paging = saved?.paging === "paged" || saved?.paging === "scroll" ? saved.paging : paging;
    let startPage = Math.max(1, Math.min(total, Math.floor(saved?.page ?? 1) || 1));
    pendingRestoreRef.current = typeof saved?.ratio === "number" ? saved.ratio : null;
    if (gotoMark?.page) {
      startPaging = "paged";
      startPage = Math.max(1, Math.min(total, gotoMark.page));
    } else if (typeof gotoMark?.ratio === "number") {
      startPaging = "scroll";
      pendingRestoreRef.current = gotoMark.ratio;
    }
    if (startPaging !== paging) setPaging(startPaging);
    if (startPaging === "paged") { setPdfPage(startPage); setPageInput(String(startPage)); }
    else { setPdfPage(1); setPageInput("1"); }
    setStatus("");
    await new Promise((r) => setTimeout(r, 60));
    const viewer = await waitViewer();
    if (viewer) {
      const gen = ++renderGenRef.current;
      viewer.innerHTML = "";
      if (startPaging === "paged") {
        try { await renderDjvuPage(viewer, doc, startPage); } catch { /* ignore */ }
        if (gen === renderGenRef.current && twoPage && startPage < total) {
          try { await renderDjvuPage(viewer, doc, startPage + 1); } catch { /* ignore */ }
        }
      } else {
        buildLazyDjvu(viewer, doc);
        const sc = scrollRef.current;
        if (sc && pendingRestoreRef.current != null) {
          const ratio = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          requestAnimationFrame(() => { sc.scrollTop = ratio * sc.scrollHeight; });
        }
      }
    }
  }, [paging, twoPage, renderDjvuPage, waitViewer]);

  // Re-render PDF/DJVU when view settings change
  useEffect(() => {
    if (pdfRef.current) void renderPdf();
    else if (djvuRef.current) void renderDjvu();
    else if (imagesRef.current.length) void renderImages();
  }, [renderPdf, renderDjvu, renderImages]);

  const openPdf = useCallback(async (buf: ArrayBuffer, key: string) => {
    pdfRef.current = null;
    djvuRef.current = null;
    revokeImageUrls();
    pdfKeyRef.current = key;
    setIsPdf(true); setIsDjvu(false); setIsImageBook(false); setHtmlContent(null); setIsEpub(false); setTextParas(null);
    setStatus("Загрузка PDF…");
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    pdfRef.current = pdf;
    setNumPages(pdf.numPages);
    // Restore saved position (page + scroll ratio + paging mode) for this file
    let saved: { paging?: Paging; page?: number; ratio?: number } | null = null;
    try {
      const raw = readPosRaw("pdfpos", key);
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    let startPaging: Paging = saved?.paging === "paged" || saved?.paging === "scroll" ? saved.paging : paging;
    let startPage = Math.max(1, Math.min(pdf.numPages, Math.floor(saved?.page ?? 1) || 1));
    pendingRestoreRef.current = typeof saved?.ratio === "number" ? saved.ratio : null;
    if (gotoMark?.page) {
      startPaging = "paged";
      startPage = Math.max(1, Math.min(pdf.numPages, gotoMark.page));
    } else if (typeof gotoMark?.ratio === "number") {
      startPaging = "scroll";
      pendingRestoreRef.current = gotoMark.ratio;
    }
    if (startPaging !== paging) setPaging(startPaging);
    if (startPaging === "paged") {
      setPdfPage(startPage); setPageInput(String(startPage));
    } else {
      setPdfPage(1); setPageInput("1");
    }
    setStatus("");
    await new Promise((r) => setTimeout(r, 60));
    const viewer = await waitViewer();
    if (viewer) {
      const gen = ++renderGenRef.current;
      viewer.innerHTML = "";
      if (startPaging === "paged") {
        try { await renderPdfPage(viewer, pdf, startPage, gen); } catch { /* ignore */ }
        if (gen === renderGenRef.current && twoPage && startPage < pdf.numPages) {
          try { await renderPdfPage(viewer, pdf, startPage + 1, gen); } catch { /* ignore */ }
        }
      } else {
        await buildLazyPdf(viewer, pdf, gen);
        const sc = scrollRef.current;
        if (sc && pendingRestoreRef.current != null) {
          const ratio = pendingRestoreRef.current;
          pendingRestoreRef.current = null;
          requestAnimationFrame(() => { sc.scrollTop = ratio * sc.scrollHeight; });
        }
      }
    }
  }, [paging, twoPage, renderPdfPage, waitViewer]);

  const openEpub = useCallback(async (buf: ArrayBuffer, key: string) => {
    setTextParas(null); setIsEpub(true); setIsPdf(false); setIsDjvu(false); setIsImageBook(false); setHtmlContent(null); pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
    setStatus("Загрузка книги…");
    const viewer = await waitViewer();
    if (!viewer) { setStatus("Область чтения не готова, попробуйте ещё раз."); return; }
    viewer.innerHTML = "";
    const persp = perspRef.current;
    if (persp) persp.style.zoom = "";
    let view: any;
    try {
      await import("foliate-js/view.js");
      view = document.createElement("foliate-view");
    } catch (e) {
      setStatus(`Движок книг недоступен: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    view.style.cssText = "width:100%;height:calc(100vh - 150px);display:block";
    viewer.appendChild(view);
    renditionRef.current = view;
    (window as any).__epubRendition = view; // debug hook for automated tests
    view.addEventListener("draw-annotation", (e: any) => {
      try {
        const { draw, annotation } = e.detail ?? {};
        draw?.(Overlayer.highlight, { color: annotation?.color || "#ffd54f" });
      } catch { /* ignore */ }
    });
    view.addEventListener("show-annotation", () => setHlPanel(true));
    view.addEventListener("create-overlay", () => {
      try {
        for (const h of listHighlights(key)) {
          if (h.kind !== "cfi" || !h.cfi) continue;
          view.addAnnotation({ value: h.cfi, color: h.color });
        }
      } catch { /* ignore */ }
    });
    view.addEventListener("load", (e: any) => {
      const doc: Document | undefined = e.detail?.doc;
      const index: number | undefined = e.detail?.index;
      if (!doc) return;
      epubSnapshotRef.current = null;
      applyFoliateTextCss();
      doc.addEventListener("dblclick", () => {
        if (!dictEnabledRef.current) return;
        const sel = doc.defaultView?.getSelection()?.toString() ?? "";
        if (sel.trim()) void lookupWord(sel);
      });
      doc.addEventListener("mousemove", (ev: MouseEvent) => {
        try {
          const ifr = doc.defaultView?.frameElement as HTMLElement | null;
          const top = ifr?.getBoundingClientRect().top ?? 0;
          wakeRef.current();
          setBottomHot(top + ev.clientY >= window.innerHeight - 80);
        } catch { /* ignore */ }
      });
      doc.addEventListener("mouseup", () => {
        try {
          const sel = doc.defaultView?.getSelection();
          const text = sel?.toString().trim() ?? "";
          if (text.length < 2) { setSelBar(null); return; }
          let cfi: string | undefined;
          const range = sel?.getRangeAt(0);
          if (range && typeof index === "number" && typeof view.getCFI === "function") cfi = view.getCFI(index, range);
          setSelBar({ text, cfi });
        } catch { /* ignore */ }
      });
      doc.addEventListener("keydown", (ev: KeyboardEvent) => {
        const k = ev.key;
        if (k === "Escape") {
          // Esc inside a chapter leaves fullscreen (the window handler never sees it)
          if (isFsRef.current) void toggleFsRef.current();
          return;
        }
        if (k === "ArrowRight" || k === "PageDown" || k === " ") {
          ev.preventDefault(); void nextPageRef.current();
        } else if (k === "ArrowLeft" || k === "PageUp") {
          ev.preventDefault(); void prevPageRef.current();
        } else if (k === "Home") {
          ev.preventDefault(); void renditionRef.current?.goTo(0);
        } else if (k === "End") {
          ev.preventDefault();
          const n: number | undefined = renditionRef.current?.book?.sections?.length;
          if (n) void renditionRef.current?.goTo(n - 1);
        } else if ((ev.ctrlKey || ev.metaKey) && (k.toLowerCase() === "f" || k.toLowerCase() === "а")) {
          ev.preventDefault();
          setSearchOpen(true);
          window.setTimeout(() => searchInputRef.current?.focus(), 50);
          return;
        } else if (k.toLowerCase() === "f" || k.toLowerCase() === "а") {
          void toggleFsRef.current();
        } else if (k.toLowerCase() === "g" || k.toLowerCase() === "п") {
          navigateRef.current("/");
          return;
        } else {
          return;
        }
        wakeRef.current();
      });
    });
    view.addEventListener("relocate", (e: any) => {
      const d = e.detail ?? {};
      if (typeof d.fraction === "number") setPercent(Math.round(d.fraction * 100));
      if (d.cfi && !epubRestoreRef.current) saveProgress(key, d.cfi);
    });
    try {
      view.renderer?.setAttribute("flow", paging === "scroll" ? "scrolled" : "paginated");
      view.renderer?.setAttribute("max-column-count", twoPage ? "2" : "1");
    } catch { /* ignore */ }
    applyEpubTheme();
    const saved = readPosRaw("progress", key);
    const gotoCfi = epubGotoRef.current || gotoMark?.cfi;
    epubGotoRef.current = undefined;
    epubRestoreRef.current = true;
    try {
      const fname = key.replace(/:\d+$/, "") || "book.epub";
      await view.open(new File([buf], fname.endsWith(".epub") ? fname : `${fname}.epub`, { type: "application/epub+zip" }));
      try {
        // The renderer only exists after open(), so flow/spread must be applied here too.
        view.renderer?.setAttribute("flow", paging === "scroll" ? "scrolled" : "paginated");
        view.renderer?.setAttribute("max-column-count", twoPage ? "2" : "1");
      } catch { /* ignore */ }
      applyEpubTheme();
      if (gotoCfi || saved) await view.goTo(gotoCfi || saved);
      else await view.next();
    } catch (e) {
      try { await view.next(); } catch { /* ignore */ }
      if (!view.book) setStatus(`Не удалось открыть книгу: ${e instanceof Error ? e.message : String(e)}`);
    }
    epubRestoreRef.current = false;
    if (renditionRef.current?.book) setStatus("");
  }, [saveProgress, waitViewer, paging, twoPage, fontSize, fontStack, readerLineHeight]);

  // foliate switches flow/spread live without recreating the book
  useEffect(() => {
    if (!isEpub) return;
    const v = renditionRef.current;
    if (!v) return;
    try {
      v.renderer?.setAttribute("flow", paging === "scroll" ? "scrolled" : "paginated");
      v.renderer?.setAttribute("max-column-count", twoPage ? "2" : "1");
    } catch { /* ignore */ }
    applyFoliateTextCss();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paging, twoPage, isEpub]);

  useEffect(() => {
    if (!isEpub) return;
    applyFoliateTextCss();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEpub, fitMode, resizeTick, columnPx]);

  const openFile = useCallback(async (file: File) => {
    const ext = extOf(file.name);
    fileSizeRef.current = file.size;
    const pk = `${file.name}:${file.size}`;
    setFileName(file.name);
    setTitle(file.name.replace(/\.[^.]+$/, ""));
    setNumPages(0); setIsPdf(false); setIsDjvu(false); setIsImageBook(false); setHtmlContent(null);
    if (!["pdf", "djvu", "djv", "cbz", "cbt"].includes(ext)) pdfKeyRef.current = "";
    if (["pdf", "epub", "fb2", "txt", "md", "djvu", "djv", "cbz", "cbt", "docx", "pptx", "rtf", "html", "htm", "xhtml", "xml", "mhtml", "mht", "mobi", "azw", "azw3", "kf8", "cbr", "cb7", "doc"].includes(ext)) void registerOpenedFile(file).catch(() => { /* shelf registration is best-effort while reading */ });
    if (renditionRef.current) { try { renditionRef.current.remove?.(); } catch { /* ignore */ } renditionRef.current = null; }
    try {
      if (ext === "pdf") {
        await openPdf(await file.arrayBuffer(), pk);
      } else if (ext === "djvu" || ext === "djv") {
        await openDjvu(await file.arrayBuffer(), pk);
      } else if (ext === "cbz" || ext === "cbt" || ext === "cbr" || ext === "cb7") {
        await openImageArchive(await file.arrayBuffer(), ext, pk);
      } else if (ext === "doc") {
        pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
        const buf = await file.arrayBuffer();
        const paras = await docParagraphs(buf);
        const textLen = paras.reduce((a, p) => a + p.length, 0);
        // Scanned-image DOCs carry almost no text: show embedded page images instead
        const images = textLen >= 5000 ? [] : await docPageImages(buf).catch(() => [] as ArchiveEntry[]);
        if (images.length >= 8 && textLen < images.length * 300) {
          await openImageEntries(images, pk);
        } else {
          openTextParas(paras.length ? paras : ["(Документ пуст)"], pk);
          setIsEpub(false); setStatus("");
        }
      } else if (ext === "docx") {
        pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
        const paras = await docxParagraphs(await file.arrayBuffer());
        openTextParas(paras.length ? paras : ["(Документ пуст)"], pk);
        setIsEpub(false); setStatus("");
      } else if (ext === "pptx") {
        pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
        const slides = await pptxSlides(await file.arrayBuffer());
        const paras = slides.flatMap((sText, idx) => [`— Слайд ${idx + 1} —`, ...sText.split("\n").filter(Boolean)]);
        openTextParas(paras.length ? paras : ["(В презентации нет текста)"], pk);
        setIsEpub(false); setStatus("");
      } else if (ext === "rtf") {
        pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
        const paras = rtfToParagraphs(decodeTextBuffer(await file.arrayBuffer()));
        openTextParas(paras.length ? paras : ["(Не удалось извлечь текст из RTF)"], pk);
        setIsEpub(false); setStatus("");
      } else if (["html", "htm", "xhtml", "xml", "mhtml", "mht"].includes(ext)) {
        pdfRef.current = null; djvuRef.current = null; revokeImageUrls();
        const raw = await file.text();
        const html = ext === "mhtml" || ext === "mht" ? mhtmlToHtml(raw) : raw;
        if (!html.trim()) throw new Error("Не удалось извлечь HTML-содержимое");
        setTextParas(null); setIsEpub(false); setHtmlContent(html); setStatus("");
      } else if (["epub", "mobi", "azw", "azw3", "kf8"].includes(ext)) {
        // foliate detects books by magic bytes: PK zip -> EPUB/CBZ/FBZ, otherwise
        // PalmDOC BOOKMOBI magic -> MOBI/Kindle (KF8). PK-zip-wrapped AZW3 is not detected.
        await openEpub(await file.arrayBuffer(), pk);
      } else if (ext === "fb2") {
        const text = decodeTextBuffer(await file.arrayBuffer());
        const parsed = parseFb2(text);
        setTitle(parsed.title);
        openTextParas(parsed.paragraphs.length ? parsed.paragraphs : ["(Не удалось извлечь текст из FB2)" ], pk);
        setIsEpub(false); setStatus("");
      } else if (ext === "txt" || ext === "md") {
        const text = decodeTextBuffer(await file.arrayBuffer());
        openTextParas(text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean), pk);
        setIsEpub(false); setStatus("");
      } else {
        setStatus(`Формат .${ext} пока не поддерживается. Поддерживаются: EPUB, MOBI, PDF, DJVU, FB2, TXT, MD, CBZ, CBT, CBR, CB7, DOCX, DOC, PPTX, RTF, HTML.`);
      }
    } catch (e) {
      setStatus(`Не удалось открыть файл: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [openPdf, openEpub, openDjvu, openImageEntries]);

  useEffect(() => {
    if (passedFile) void openFile(passedFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passedFile]);

  useEffect(() => {
    const url = new URLSearchParams(location.search).get("file");
    if (!url || passedFile) return;
    fetch(url)
      .then((r) => r.blob())
      .then((b) => openFile(new File([b], url.split("/").pop() || "book.pdf", { type: b.type })))
      .catch((e) => setStatus(`Не удалось загрузить файл: ${String(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (demo) {
      setTitle(demo.title);
      openTextParas(demo.paragraphs, demo.id);
      setFileName(demo.title);
      setIsEpub(false); setIsPdf(false); setIsDjvu(false); setIsImageBook(false); setHtmlContent(null); pdfRef.current = null; djvuRef.current = null; revokeImageUrls(); revokeImageUrls();
      setStatus("");
    }
  }, [demo]);

  const zoomBy = useCallback((factor: number) => {
    const cur = fitMode === "custom" ? zoom : lastCssScaleRef.current;
    const nz = Math.min(4, Math.max(0.3, +(cur * factor).toFixed(3)));
    setZoom(nz);
    setFitMode("custom");
    saveSettings({ ...loadSettings(), readerZoom: nz, readerFit: "custom" });
    // Text books and reflowable EPUB zoom via font size. Image-only EPUB
    // pages ignore font size; foliate's paginator fits them to the column.
    setFontSize((fs) => {
      const nf = Math.min(42, Math.max(10, Math.round(fs * factor)));
      if (isEpub) {
        try { renditionRef.current?.renderer?.setStyles?.(epubThemeCss(nf)); } catch { /* ignore */ }
      }
      return nf;
    });
  }, [fitMode, zoom, isEpub]);

  // Legacy epub.js fit/zoom styles are gone with foliate-js; just clear any
  // stale container zoom once when leaving EPUB.
  useEffect(() => {
    if (isEpub) return;
    const persp = perspRef.current;
    if (persp) persp.style.zoom = "";
  }, [isEpub]);

  // ---------- Text pagination (FB2/TXT/DOCX/...) ----------
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const textPages = React.useMemo<string[][] | null>(() => {
    if (!textParas || paging !== "paged") return null;
    const containerW = scrollRef.current?.clientWidth ?? window.innerWidth;
    const containerH = scrollRef.current?.clientHeight ?? window.innerHeight;
    const pad = isFs ? 0 : marginPx;
    const colW = Math.max(200, columnPx ? Math.min(columnPx, containerW - pad * 2) : containerW - pad * 2);
    const availH = Math.max(150, containerH - pad * 2 - (marginPx > 0 ? 28 : 8));
    const lineH = fontSize * readerLineHeight;
    const maxLines = Math.max(1, Math.floor((availH - 14) / lineH));
    if (!measureCtxRef.current) {
      measureCtxRef.current = document.createElement("canvas").getContext("2d");
    }
    const ctx = measureCtxRef.current;
    if (!ctx) return [textParas];
    ctx.font = `${fontSize}px ${fontStack}`;
    const widthOf = (s: string) => ctx.measureText(s).width;

    // Split paragraphs into segments that fit a page
    const segments: { text: string; lines: number }[] = [];
    for (const para of textParas) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) continue;
      let lines = 1;
      let lineW = 0;
      let segWords: string[] = [];
      const flushSeg = () => {
        if (segWords.length) segments.push({ text: segWords.join(" "), lines });
        segWords = [];
        lines = 1;
        lineW = 0;
      };
      for (const word of words) {
        const ww = widthOf(word + " ");
        if (lineW > 0 && lineW + ww > colW) {
          lines++;
          lineW = ww;
          if (lines > maxLines) {
            // current word starts a new segment on the next page
            const last = segWords.pop() ?? word;
            flushSeg();
            segWords = last === word ? [word] : [last, word];
            lineW = widthOf(segWords.join(" ") + " ");
            continue;
          }
        } else {
          lineW += ww;
        }
        segWords.push(word);
      }
      flushSeg();
    }
    // Group segments into pages
    const pages: string[][] = [];
    let page: string[] = [];
    let usedLines = 0;
    for (const seg of segments) {
      if (usedLines > 0 && usedLines + seg.lines > maxLines) {
        pages.push(page);
        page = [];
        usedLines = 0;
      }
      page.push(seg.text);
      usedLines += seg.lines;
    }
    if (page.length) pages.push(page);
    return pages.length ? pages : [[]];
  }, [textParas, paging, fontSize, marginPx, isFs, resizeTick, readerLineHeight, fontStack, columnPx]);

  useEffect(() => {
    if (textParas && paging === "paged" && textPages) {
      setPercent(textPages.length ? Math.round(((textPage + 1) / textPages.length) * 100) : 0);
      setPageInput(String(textPage + 1));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textPage, textPages]);

  // Persist text-book position / restore helpers
  function openTextParas(paras: string[], key: string) {
    setTextParas(paras);
    textOriginalRef.current = null;
    showingPageTextRef.current = false;
    setTextPage(0);
    setPageInput("1");
    try {
      const raw = readPosRaw("pdfpos", key);
      if (raw) {
        const saved = JSON.parse(raw) as { paging?: string; page?: number };
        if (saved.paging === "paged" && typeof saved.page === "number" && saved.page > 1) {
          setTextPage(saved.page - 1);
          setPageInput(String(saved.page));
        }
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (textParas && paging === "paged" && fileName && !showingPageTextRef.current) {
      try {
        localStorage.setItem(`pdfpos:${posKey()}`, JSON.stringify({ paging: "paged", page: textPage + 1, ratio: 0 }));
      } catch { /* ignore */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textPage, paging, textParas]);

  // ---------- Fullscreen / immersive ----------
  useEffect(() => {
    return () => lazyObsRef.current?.disconnect();
  }, []);

  useEffect(() => {
    const onFs = () => { setIsFs(!!document.fullscreenElement); setResizeTick((t) => t + 1); };
    document.addEventListener("fullscreenchange", onFs);
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        // Tauri window fullscreen (DOM fullscreen is rejected in WebView2)
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        const sync = async () => { try { setIsFs(await win.isFullscreen()); } catch { /* ignore */ } };
        await sync();
        unlisten = await win.onResized(() => { void sync(); });
      } catch { /* web build: DOM fullscreen only */ }
    })();
    return () => { document.removeEventListener("fullscreenchange", onFs); unlisten?.(); };
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setResizeTick((t) => t + 1), 200);
    };
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); window.clearTimeout(timer); };
  }, []);

  // Note: menubar stays in layout (visibility/opacity only), so the reading
  // area size never changes when controls hide — no page jump, no re-render.

  const toggleFullscreen = useCallback(async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const target = !(await win.isFullscreen());
      await win.setFullscreen(target);
      setIsFs(target);
      setResizeTick((t) => t + 1);
      return;
    } catch { /* fall through to DOM fullscreen (web build) */ }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await overlayRef.current?.requestFullscreen();
    } catch { /* fullscreen may be unavailable in some webviews */ }
  }, []);

  function scheduleHide() {
    window.clearTimeout(idleTimer.current);
    const settings = loadSettings();
    if (!settings.autoHide) return;
    idleTimer.current = window.setTimeout(() => {
      if (openMenuRef.current) {
        // a menu is open — postpone hiding until it closes
        scheduleHide();
        return;
      }
      setUiVisible(false);
    }, Math.max(1, settings.autoHideDelay) * 1000);
  }

  const wakeUi = useCallback(() => {
    setUiVisible(true);
    scheduleHide();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    openMenuRef.current = openMenu;
    if (openMenu) wakeUi();
  }, [openMenu, wakeUi]);

  useEffect(() => {
    wakeUi();
    return () => window.clearTimeout(idleTimer.current);
  }, [immersive, isFs, wakeUi]);

  // ---------- Navigation ----------
  // Page-turn modes (Apple Books style): curl / slide / fade / none.
  // Continuous scroll never animates.
  const animateTurn = useCallback((dir: 1 | -1) => {
    if (paging !== "paged") return;
    // Never animate the wrapper around an EPUB view: a CSS transform on an
    // ancestor changes getBoundingClientRect() of foliate's paginator while
    // the turn runs, so it measures a distorted column width and scrolls to
    // the wrong offset (arrow appears to do nothing or jumps back). Foliate
    // paginates synchronously; let it own the navigation geometry.
    if (isEpub) return;
    const settings = loadSettings();
    if (!settings.turnAnimation) return;
    const mode = settings.readerTurnMode ?? "curl";
    if (mode === "none") return;
    const el = wrapRef.current;
    if (!el || typeof el.animate !== "function") return;

    const takeSnapshot = (): boolean => {
      const viewer = viewerRef.current;
      const snap = snapshotRef.current;
      const persp = perspRef.current;
      if (!viewer || !snap || !persp) return false;
      const canvases = Array.from(viewer.querySelectorAll("canvas"));
      if (!canvases.length) return false;
      snap.innerHTML = "";
      const pr = persp.getBoundingClientRect();
      let placed = 0;
      for (const cv of canvases) {
        const r = cv.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) continue;
        const c = document.createElement("canvas");
        c.width = cv.width;
        c.height = cv.height;
        c.style.cssText = `position:absolute;left:${Math.round(r.left - pr.left)}px;top:${Math.round(r.top - pr.top)}px;width:${Math.round(r.width)}px;height:${Math.round(r.height)}px`;
        try { c.getContext("2d")!.drawImage(cv, 0, 0); } catch { continue; }
        snap.appendChild(c);
        placed++;
      }
      snap.style.display = placed ? "block" : "none";
      return placed > 0;
    };

    if (mode === "fade") {
      el.animate([{ opacity: 0.15 }, { opacity: 1 }], { duration: 300, easing: "ease-out" });
      return;
    }
    if (mode === "slide") {
      el.style.transformOrigin = dir > 0 ? "left center" : "right center";
      el.animate(
        [
          { transform: `translateX(${dir > 0 ? 56 : -56}px)`, opacity: 0.4 },
          { transform: "translateX(0)", opacity: 1 },
        ],
        { duration: 340, easing: "cubic-bezier(.2,.7,.3,1)" }
      );
      return;
    }
    // curl: snapshot of the outgoing page rotates away while the new page settles in
    const snapped = takeSnapshot();
    el.style.transformOrigin = dir > 0 ? "left center" : "right center";
    el.animate(
      [
        {
          transform: dir > 0 ? "translateX(36px) rotateY(-24deg)" : "translateX(-36px) rotateY(24deg)",
          opacity: 0.55,
        },
        { transform: "translateX(0) rotateY(0deg)", opacity: 1 },
      ],
      { duration: 430, easing: "cubic-bezier(.25,.8,.35,1)" }
    );
    const snap = snapshotRef.current;
    if (snapped && snap) {
      snap.style.transformOrigin = dir > 0 ? "left center" : "right center";
      const anim = snap.animate(
        [
          { transform: "rotateY(0deg) translateX(0)", opacity: 1 },
          {
            transform: `rotateY(${dir > 0 ? -68 : 68}deg) translateX(${dir > 0 ? -40 : 40}px)`,
            opacity: 0.2,
          },
        ],
        { duration: 430, easing: "cubic-bezier(.25,.8,.35,1)" }
      );
      const cleanup = () => { snap.innerHTML = ""; snap.style.display = "none"; };
      anim.onfinish = cleanup;
      window.setTimeout(cleanup, 560);
    }
  }, [paging, isEpub]);

  function scrollPage(dir: 1 | -1) {
    const viewer = viewerRef.current;
    const sc = scrollRef.current;
    if (!viewer || !sc) return;
    const wraps = Array.from(viewer.querySelectorAll<HTMLElement>("[data-page]:not([data-box])"));
    if (!wraps.length) return;
    const curTop = sc.scrollTop + sc.clientHeight * 0.35;
    let curIdx = 0;
    wraps.forEach((w, i) => { if (w.offsetTop <= curTop) curIdx = i; });
    const target = wraps[Math.min(wraps.length - 1, Math.max(0, curIdx + dir))];
    if (target) {
      animateTurn(dir);
      sc.scrollTo({ top: Math.max(0, target.offsetTop - (noMargins ? 0 : 8)), behavior: "smooth" });
    }
  }

  const nextPage = useCallback(async () => {
    if ((isPdf || isDjvu || isImageBook) && paging === "paged") {
      animateTurn(1);
      setPdfPage((p) => {
        const np = Math.min(p + step, numPages);
        setPageInput(String(np));
        return np;
      });
    } else if (textParas && paging === "paged" && textPages) {
      animateTurn(1);
      setTextPage((p) => Math.min(p + 1, textPages.length - 1));
    } else if ((isPdf || isDjvu || isImageBook) && paging === "scroll") {
      scrollPage(1);
    } else if (textParas && paging === "scroll") {
      animateTurn(1);
      scrollRef.current?.scrollBy({ top: (scrollRef.current.clientHeight || 600) * 0.9, behavior: "smooth" });
    } else if (isEpub) {
      animateTurn(1);
      await renditionRef.current?.goRight?.();
    }
  }, [isPdf, isDjvu, isImageBook, paging, step, numPages, isEpub, animateTurn, textParas, textPages]);

  const prevPage = useCallback(async () => {
    if ((isPdf || isDjvu || isImageBook) && paging === "paged") {
      animateTurn(-1);
      setPdfPage((p) => {
        const np = Math.max(1, p - step);
        setPageInput(String(np));
        return np;
      });
    } else if (textParas && paging === "paged" && textPages) {
      animateTurn(-1);
      setTextPage((p) => Math.max(0, p - 1));
    } else if ((isPdf || isDjvu || isImageBook) && paging === "scroll") {
      scrollPage(-1);
    } else if (textParas && paging === "scroll") {
      animateTurn(-1);
      scrollRef.current?.scrollBy({ top: -(scrollRef.current.clientHeight || 600) * 0.9, behavior: "smooth" });
    } else if (isEpub) {
      animateTurn(-1);
      await renditionRef.current?.goLeft?.();
    }
  }, [isPdf, isDjvu, isImageBook, paging, step, isEpub, animateTurn, textParas, textPages]);

  nextPageRef.current = nextPage;
  prevPageRef.current = prevPage;
  toggleFsRef.current = toggleFullscreen;
  wakeRef.current = wakeUi;
  searchOpenRef.current = searchOpen;
  navigateRef.current = navigate;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "а")) { e.preventDefault(); setSearchOpen(true); window.setTimeout(() => searchInputRef.current?.focus(), 50); }
      else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") { e.preventDefault(); void nextPage(); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); void prevPage(); }
      else if (e.key === "Home") { e.preventDefault(); gotoPage(1); }
      else if (e.key === "End") { e.preventDefault(); gotoPage(Number.MAX_SAFE_INTEGER); }
      else if (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "а") void toggleFullscreen();
      else if (e.key.toLowerCase() === "g" || e.key.toLowerCase() === "п") { e.preventDefault(); navigate("/"); }
      else if (e.key === "Escape") {
        if (searchOpenRef.current) closeSearch();
        else if (openMenuRef.current) setOpenMenu(null);
        else if (document.fullscreenElement || isFs) void toggleFullscreen();
        else if (immersive) setImmersive(false);
        else navigate("/");
      }
      else if (e.key === "+" || e.key === "=") zoomBy(1.25);
      else if (e.key === "-") zoomBy(1 / 1.25);
      wakeUi();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nextPage, prevPage, toggleFullscreen, wakeUi, zoomBy, immersive, isFs]);

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) void openFile(f);
    e.target.value = "";
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) void openFile(f);
  }

  function gotoPage(n: number) {
    if (isEpub) {
      const r = renditionRef.current;
      if (!r) return;
      if (n <= 1) {
        void r.goTo(0);
      } else {
        const count: number | undefined = r.book?.sections?.length;
        if (count) void r.goTo(count - 1);
      }
      return;
    }
    if (textParas && paging === "paged" && textPages) {
      const v = Math.max(1, Math.min(textPages.length, Math.floor(n) || 1));
      animateTurn(v - 1 >= textPage ? 1 : -1);
      setTextPage(v - 1);
      setPageInput(String(v));
      return;
    }
    if (paging === "scroll") {
      const sc = scrollRef.current;
      if (!sc) return;
      if (textParas) {
        sc.scrollTo({ top: n <= 1 ? 0 : sc.scrollHeight, behavior: "smooth" });
        return;
      }
      const total = numPages || 1;
      const v = Math.max(1, Math.min(total, Math.floor(n) || 1));
      const el = viewerRef.current?.querySelector<HTMLElement>(`[data-page="${v}"]:not([data-box])`);
      if (el) sc.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: "smooth" });
      else sc.scrollTo({ top: n <= 1 ? 0 : sc.scrollHeight, behavior: "smooth" });
      return;
    }
    const v = Math.max(1, Math.min(numPages || 1, Math.floor(n) || 1));
    animateTurn(v >= pdfPage ? 1 : -1);
    setPdfPage(v); setPageInput(String(v));
  }

  function currentScrollPage(): number {
    const viewer = viewerRef.current;
    const sc = scrollRef.current;
    if (!viewer || !sc) return 1;
    const wraps = Array.from(viewer.querySelectorAll<HTMLElement>("[data-page]:not([data-box])"));
    const curTop = sc.scrollTop + sc.clientHeight * 0.35;
    let page = 1;
    wraps.forEach((w) => { if (w.offsetTop <= curTop) page = Number(w.dataset.page) || page; });
    return page;
  }

  async function lookupWord(raw: string) {
    const word = (raw.trim().split(/\s+/).pop() ?? "").replace(/[^\p{L}'’-]/gu, "");
    if (!word) return;
    setDictPopup({ word, loading: true });
    try {
      const def = await defineWord(word, loadSettings().targetLang || "ru");
      setDictPopup({ word, def, loading: false });
    } catch {
      setDictPopup({ word, loading: false });
    }
    wakeUi();
  }

  async function extractPageText(): Promise<string> {
    if (isPdf && pdfRef.current) {
      const page = await pdfRef.current.getPage(pdfPage);
      const tc: any = await page.getTextContent();
      // group by line-ish: join items with space, keep rough breaks on transform y change
      let text = "";
      let lastY: number | null = null;
      for (const it of tc.items) {
        const str = (it as any).str ?? "";
        const y = (it as any).transform?.[5];
        if (lastY !== null && y !== undefined && Math.abs(y - lastY) > 2) text += "\n";
        text += str + " ";
        if (y !== undefined) lastY = y;
      }
      return text.trim();
    }
    if (isDjvu && djvuRef.current) {
      return djvuPageText(djvuRef.current, pdfPage - 1) ?? "";
    }
    return "";
  }

  async function showPageText(translate: boolean) {
    if (showingPageTextRef.current) {
      setTextParas(null);
      showingPageTextRef.current = false;
      setStatus("");
      wakeUi();
      return;
    }
    try {
      setStatus("Извлечение текста страницы…");
      let text = await extractPageText();
      if (!text.trim()) {
        setStatus("На странице нет текстового слоя (скан без OCR)");
        wakeUi();
        return;
      }
      if (translate) {
        setStatus("Перевод страницы…");
        text = await translateText(text, loadSettings().targetLang || "ru");
      }
      textOriginalRef.current = null;
      setTextParas(text.split("\n").map((s) => s.trim()).filter(Boolean));
      showingPageTextRef.current = true;
      setStatus("");
    } catch (e) {
      setStatus(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    }
    wakeUi();
  }

  async function translateVisible() {
    const target = loadSettings().targetLang || "ru";
    try {
      if (isEpub && renditionRef.current) {
        const contents = renditionRef.current.renderer?.getContents?.() ?? [];
        const cont = contents[0];
        if (!cont) { setStatus("Нет видимой страницы EPUB"); wakeUi(); return; }
        const doc: Document = cont.doc;
        if (epubSnapshotRef.current != null) {
          doc.body.innerHTML = epubSnapshotRef.current;
          epubSnapshotRef.current = null;
          setStatus("Оригинал восстановлен");
          wakeUi();
          return;
        }
        epubSnapshotRef.current = doc.body.innerHTML;
        const els = Array.from(doc.querySelectorAll("p,h1,h2,h3,h4,h5,li,blockquote")).filter(
          (el) => (el.textContent ?? "").trim().length > 1 && !el.querySelector("p,h1,h2,h3,h4,li,blockquote")
        );
        for (let i = 0; i < els.length; i++) {
          const el = els[i] as HTMLElement;
          const t = el.textContent?.trim();
          if (t) {
            try { el.textContent = await translateText(t, target); } catch { /* keep original */ }
          }
          if (i % 4 === 0) setStatus(`Перевод: ${i + 1}/${els.length}…`);
        }
        setStatus("Видимый текст переведён");
      } else if (textParas && !showingPageTextRef.current) {
        if (textOriginalRef.current) {
          setTextParas(textOriginalRef.current);
          textOriginalRef.current = null;
          setStatus("Оригинал восстановлен");
        } else {
          textOriginalRef.current = textParas;
          const out: string[] = [];
          for (let i = 0; i < textParas.length; i++) {
            out.push(await translateText(textParas[i], target));
            if (i % 4 === 0) setStatus(`Перевод: ${i + 1}/${textParas.length}…`);
          }
          setTextParas(out);
          setStatus("Текст переведён");
        }
      } else if (isPdf || isDjvu) {
        await showPageText(true);
        return;
      } else {
        setStatus("Перевод доступен для EPUB, текстовых книг и PDF/DJVU со слоем текста");
      }
    } catch (e) {
      setStatus(`Ошибка перевода: ${e instanceof Error ? e.message : String(e)}`);
    }
    wakeUi();
  }

  async function listenVisible() {
    try {
      if (speaking) {
        stopSpeaking();
        setSpeaking(false);
        setStatus("Озвучка остановлена");
        wakeUi();
        return;
      }
      let text = "";
      if (isEpub && renditionRef.current) {
        const cont = renditionRef.current.renderer?.getContents?.()[0];
        text = cont ? cont.doc.body.innerText : "";
      } else if (textParas) {
        text = textParas.join("\n");
      } else if (isPdf || isDjvu) {
        text = await extractPageText();
      }
      if (!text.trim()) {
        setStatus("Нет текста для озвучки (на странице может не быть текстового слоя)");
        wakeUi();
        return;
      }
      const lang = /[\u0400-\u04FF]/.test(text) ? "ru" : "en";
      speakText(text, lang);
      setSpeaking(true);
      setStatus("Озвучка включена (повторное нажатие — стоп)");
    } catch (e) {
      setStatus(`Озвучка недоступна: ${e instanceof Error ? e.message : String(e)}`);
    }
    wakeUi();
  }

  function onTextDoubleClick() {
    if (!dictEnabledRef.current) return;
    const sel = window.getSelection()?.toString() ?? "";
    if (sel.trim()) void lookupWord(sel);
  }

  // ---------- Highlights & notes ----------
  function bookHighlightsList(): Highlight[] {
    const byId = new Map<string, Highlight>();
    for (const h of listHighlights(posKey())) byId.set(h.id, h);
    if (fileName && fileName !== posKey()) {
      for (const h of listHighlights(fileName)) if (!byId.has(h.id)) byId.set(h.id, h);
    }
    return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  function createHighlightFromSel(color: string) {
    if (!selBar) return;
    const quote = selBar.text.trim().slice(0, 500);
    if (!quote) return;
    if (isEpub && selBar.cfi) {
      try {
        renditionRef.current?.addAnnotation?.({ value: selBar.cfi, color });
      } catch { /* ignore */ }
      addHighlight({ bookKey: posKey(), title: title || fileName, kind: "cfi", text: quote, note: "", color, cfi: selBar.cfi });
    } else {
      addHighlight({
        bookKey: posKey(), title: title || fileName, kind: "text", text: quote, note: "", color,
        page: textParas && paging === "paged" ? textPage + 1 : undefined,
      });
    }
    try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
    setSelBar(null);
    setHlTick((t) => t + 1);
    setStatus("Выделение добавлено");
    wakeUi();
  }

  function onTextSelectionEnd() {
    try {
      const text = window.getSelection()?.toString().trim() ?? "";
      setSelBar(text.length >= 2 ? { text } : null);
    } catch { /* ignore */ }
  }

  async function addPageHighlight() {
    if (!((isPdf || isDjvu || isImageBook) && fileName)) {
      setStatus("Выделение страницы доступно для PDF, DJVU и комиксов; текст и EPUB — обычным выделением мышью");
      wakeUi();
      return;
    }
    const page = paging === "paged" ? pdfPage : currentScrollPage();
    let quote = `Страница ${page}`;
    if (isPdf) {
      try {
        const t = await extractPageText();
        if (t.trim()) quote = t.trim().slice(0, 300);
      } catch { /* keep page label */ }
    }
    addHighlight({ bookKey: posKey(), title: title || fileName, kind: "page", text: quote, note: "", color: HIGHLIGHT_COLORS[0], page });
    setHlTick((t) => t + 1);
    setStatus(`Выделена страница ${page}`);
    wakeUi();
  }

  function gotoHighlight(h: Highlight) {
    setHlPanel(false);
    if (h.kind === "cfi" && h.cfi) {
      void renditionRef.current?.goTo?.(h.cfi);
      return;
    }
    if (h.kind === "page" && h.page) {
      gotoPage(h.page);
      return;
    }
    // text kind
    const findMark = () => {
      const root = textWrapRef.current;
      return root ? [...root.querySelectorAll("mark[data-hl]")].find((m) => m.getAttribute("data-hl") === h.id) : undefined;
    };
    const mark = findMark();
    if (mark) { mark.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    const idx = textParas ? textParas.findIndex((p) => p.includes(h.text.slice(0, 40))) : -1;
    if (idx >= 0) {
      if (paging === "paged" && textPages) setTextPage(idx);
      else window.setTimeout(() => findMark()?.scrollIntoView({ block: "center", behavior: "smooth" }), 120);
    }
  }

  function deleteHighlight(h: Highlight) {
    if (h.kind === "cfi" && h.cfi) {
      try { renditionRef.current?.deleteAnnotation?.({ value: h.cfi }); } catch { /* ignore */ }
    }
    removeHighlight(h.id);
    setHlTick((t) => t + 1);
  }

  function editHighlightNote(h: Highlight) {
    const note = window.prompt("Заметка к выделению:", h.note);
    if (note !== null) {
      updateHighlightNote(h.id, note);
      setHlTick((t) => t + 1);
    }
  }

  function wrapQuoteInMarks(root: HTMLElement, h: Highlight) {
    const quote = h.text;
    if (!quote) return;
    for (const p of Array.from(root.querySelectorAll("p"))) {
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (node.parentElement?.closest("mark")) continue;
        const t = node.textContent ?? "";
        const idx = t.indexOf(quote);
        if (idx < 0) continue;
        const parent = node.parentNode;
        if (!parent) break;
        const mark = document.createElement("mark");
        mark.dataset.hl = h.id;
        mark.style.cssText = `background:${h.color};color:inherit;border-radius:2px;padding:0 1px;cursor:pointer`;
        mark.textContent = t.slice(idx, idx + quote.length);
        const frag = document.createDocumentFragment();
        if (idx > 0) frag.appendChild(document.createTextNode(t.slice(0, idx)));
        frag.appendChild(mark);
        if (idx + quote.length < t.length) frag.appendChild(document.createTextNode(t.slice(idx + quote.length)));
        parent.replaceChild(frag, node);
        return;
      }
    }
  }

  // Re-apply saved text highlights as <mark> whenever the text view re-renders
  useEffect(() => {
    if (!textParas) return;
    const raf = requestAnimationFrame(() => {
      const root = textWrapRef.current;
      if (!root) return;
      const existing = new Set([...root.querySelectorAll("mark[data-hl]")].map((m) => m.getAttribute("data-hl")));
      for (const h of bookHighlightsList()) {
        if (h.kind === "text" && !existing.has(h.id)) wrapQuoteInMarks(root, h);
      }
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textParas, textPage, paging, hlTick, fileName]);

  // ---------- Full-text search ----------
  function snippetOf(text: string, idx: number, len: number): string {
    const a = Math.max(0, idx - 45);
    const b = Math.min(text.length, idx + len + 45);
    return `${a > 0 ? "…" : ""}${text.slice(a, b).replace(/\s+/g, " ").trim()}${b < text.length ? "…" : ""}`;
  }


  function clearSearchMarks() {
    const root = textWrapRef.current;
    if (!root) return;
    root.querySelectorAll("mark.srch").forEach((m) => m.replaceWith(document.createTextNode(m.textContent ?? "")));
    root.normalize();
  }

  function applySearchMarks() {
    const root = textWrapRef.current;
    const q = searchQuery.trim();
    if (!root || !q) return;
    const ql = q.toLowerCase();
    const targets: { node: Text; idx: number }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest("mark")) continue;
      const t = node.textContent ?? "";
      const low = t.toLowerCase();
      let from = 0;
      while (true) {
        const i = low.indexOf(ql, from);
        if (i < 0) break;
        targets.push({ node: node as Text, idx: i });
        from = i + q.length;
      }
    }
    for (let ti = targets.length - 1; ti >= 0; ti--) {
      const { node: tn, idx } = targets[ti];
      if (!tn.parentNode) continue;
      const t = tn.textContent ?? "";
      const mark = document.createElement("mark");
      mark.className = "srch";
      mark.style.cssText = "background:transparent;outline:2px solid #e53935;outline-offset:-1px;border-radius:2px;color:inherit";
      mark.textContent = t.slice(idx, idx + q.length);
      const frag = document.createDocumentFragment();
      if (idx > 0) frag.appendChild(document.createTextNode(t.slice(0, idx)));
      frag.appendChild(mark);
      if (idx + q.length < t.length) frag.appendChild(document.createTextNode(t.slice(idx + q.length)));
      tn.parentNode.replaceChild(frag, tn);
    }
  }

  useEffect(() => {
    if (!textParas || !searchOpen) return;
    const raf = requestAnimationFrame(() => { clearSearchMarks(); applySearchMarks(); });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textParas, textPage, paging, searchResults, searchOpen]);

  function closeSearch() {
    searchGenRef.current++;
    setSearchBusy(false);
    setSearchOpen(false);
    clearSearchMarks();
    try { renditionRef.current?.clearSearch?.(); } catch { /* ignore */ }
  }

  async function runSearch() {
    const q = searchQuery.trim();
    if (!q) return;
    const ql = q.toLowerCase();
    const gen = ++searchGenRef.current;
    const stale = () => gen !== searchGenRef.current;
    setSearchBusy(true);
    setSearchResults([]);
    setSearchMsg("");
    const push = (r: SearchResult) => setSearchResults((prev) => (prev.length >= 300 ? prev : [...prev, r]));
    try {
      if (isEpub) {
        const view: any = renditionRef.current;
        if (!view?.search) { setSearchMsg("Поиск недоступен"); return; }
        let found = 0;
        try {
          for await (const res of view.search({ query: q })) {
            if (stale()) { try { view.clearSearch?.(); } catch { /* ignore */ } return; }
            if (res === "done") break;
            if (res && typeof res === "object") {
              if (res.subitems) {
                for (const si of res.subitems) {
                  if (found >= 300) break;
                  const excerpt = String(si.excerpt ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
                  push({ snippet: excerpt || q, cfi: si.cfi, section: res.label ? String(res.label).slice(0, 40) : undefined });
                  found++;
                }
              } else if (typeof res.progress === "number") {
                setSearchMsg(`Поиск по разделам: ${Math.round(res.progress * 100)}%…`);
              }
            }
            if (found >= 300) break;
          }
        } catch { /* fallthrough to message below */ }
        if (!stale()) setSearchMsg(found ? `Найдено: ${found}` : "Ничего не найдено");
        return;
      }
      if (textParas) {
        let found = 0;
        for (let i = 0; i < textParas.length && found < 300; i++) {
          const text = textParas[i];
          const low = text.toLowerCase();
          let from = 0;
          while (found < 300) {
            const idx = low.indexOf(ql, from);
            if (idx < 0) break;
            push({ snippet: snippetOf(text, idx, q.length), paraIndex: i });
            found++;
            from = idx + q.length;
          }
        }
        setSearchMsg(found ? `Найдено: ${found}` : "Ничего не найдено");
        return;
      }
      if (isPdf && pdfRef.current) {
        const pdf = pdfRef.current;
        const total = pdf.numPages;
        let found = 0;
        for (let p = 1; p <= total; p++) {
          if (stale()) return;
          if (p % 25 === 1 || p === total) setSearchMsg(`Поиск: страница ${p}/${total}…`);
          try {
            const page = await pdf.getPage(p);
            const tc: any = await page.getTextContent();
            const text = tc.items.map((it: any) => ("str" in it ? it.str : "")).join(" ");
            const low = text.toLowerCase();
            let from = 0, perPage = 0;
            while (perPage < 20 && found < 300) {
              const idx = low.indexOf(ql, from);
              if (idx < 0) break;
              push({ snippet: snippetOf(text, idx, q.length), page: p });
              perPage++; found++;
              from = idx + q.length;
            }
          } catch { /* skip page */ }
        }
        if (!stale()) setSearchMsg(found ? `Найдено: ${found}` : "Ничего не найдено");
        return;
      }
      if (isDjvu && djvuRef.current) {
        const doc = djvuRef.current;
        const total = doc.page_count();
        let found = 0;
        for (let p = 1; p <= total; p++) {
          if (stale()) return;
          if (p % 25 === 1 || p === total) setSearchMsg(`Поиск: страница ${p}/${total}…`);
          let text = "";
          try { text = djvuPageText(doc, p - 1) ?? ""; } catch { /* skip page */ }
          const low = text.toLowerCase();
          let from = 0, perPage = 0;
          while (perPage < 20 && found < 300) {
            const idx = low.indexOf(ql, from);
            if (idx < 0) break;
            push({ snippet: snippetOf(text, idx, q.length), page: p });
            perPage++; found++;
            from = idx + q.length;
          }
        }
        if (!stale()) setSearchMsg(found ? `Найдено: ${found}` : "Ничего не найдено");
        return;
      }
      setSearchMsg("Поиск недоступен для этого формата (нет текстового слоя)");
    } finally {
      if (!stale()) setSearchBusy(false);
    }
  }

  function gotoSearchResult(r: SearchResult) {
    if (r.cfi) { void renditionRef.current?.goTo?.(r.cfi); return; }
    if (typeof r.page === "number") { gotoPage(r.page); return; }
    if (typeof r.paraIndex === "number") {
      if (paging === "paged" && textPages && textParas) {
        const para = textParas[r.paraIndex];
        const pi = para ? textPages.findIndex((pg) => pg.includes(para)) : -1;
        if (pi >= 0) setTextPage(pi);
      } else {
        window.setTimeout(() => {
          const root = textWrapRef.current;
          root?.querySelectorAll("p")[r.paraIndex ?? -1]?.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 60);
      }
    }
  }

  function toggleBookmark() {
    if ((isPdf || isDjvu || isImageBook) && fileName) {
      const page = paging === "paged" ? pdfPage : currentScrollPage();
      const sc = scrollRef.current;
      const ratio = sc && sc.scrollHeight > 0 ? sc.scrollTop / sc.scrollHeight : undefined;
      const existing = findBookmark(posKey(), page) ?? findBookmark(fileName, page);
      if (existing) {
        removeBookmark(existing.id);
        setStatus("Закладка убрана");
      } else {
        addBookmark({ bookKey: posKey(), title: title || fileName, kind: "page", page, ratio });
        setStatus(`Закладка на странице ${page}`);
      }
    } else if (isEpub && fileName) {
      let cfi: string | undefined;
      try {
        cfi = renditionRef.current?.lastLocation?.cfi;
      } catch { cfi = undefined; }
      if (!cfi) { setStatus("Не удалось определить позицию в книге"); wakeUi(); return; }
      const existing = findBookmark(posKey(), undefined, cfi) ?? findBookmark(fileName, undefined, cfi);
      if (existing) {
        removeBookmark(existing.id);
        setStatus("Закладка убрана");
      } else {
        addBookmark({ bookKey: posKey(), title: title || fileName, kind: "cfi", cfi });
        setStatus("Закладка добавлена");
      }
    } else {
      setStatus("Закладки доступны для PDF, DJVU и EPUB");
    }
    wakeUi();
  }

  function onPointerDown(e: React.PointerEvent) {
    if (paging !== "paged") return;
    const el = e.target as HTMLElement;
    if (el.closest("button,input,a,label,textarea")) return;
    swipeRef.current = { x: e.clientX, y: e.clientY };
  }

  function onPointerUp(e: React.PointerEvent) {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s || paging !== "paged") return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      suppressClickRef.current = Date.now() + 350;
      if (dx < 0) void nextPage();
      else void prevPage();
    }
  }

  function savePdfPos() {
    const key = pdfKeyRef.current;
    if (!key || !(pdfRef.current || djvuRef.current || imagesRef.current.length)) return;
    const el = scrollRef.current;
    const ratio = el && el.scrollHeight > 0 ? el.scrollTop / el.scrollHeight : 0;
    try {
      localStorage.setItem(`pdfpos:${key}`, JSON.stringify({ paging, page: pdfPage, ratio }));
    } catch { /* ignore */ }
  }

  function onScroll() {
    if (paging !== "scroll") return;
    const el = scrollRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max > 0) setPercent(Math.round((el.scrollTop / max) * 100));
    if (!(isPdf || isDjvu || isImageBook)) return;
    const now = Date.now();
    if (now - lastPosSaveRef.current > 600) {
      lastPosSaveRef.current = now;
      savePdfPos();
    }
  }

  // Flush the throttled scroll position on exit / tab hide so the newest position is not lost.
  const savePdfPosRef = useRef(savePdfPos);
  useEffect(() => {
    savePdfPosRef.current = savePdfPos;
  });
  useEffect(() => {
    const flush = () => { try { savePdfPosRef.current(); } catch { /* ignore */ } };
    const onVis = () => { if (document.visibilityState === "hidden") flush(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist page/paging whenever they change; mirror progress to the shelf
  useEffect(() => {
    if (isPdf || isDjvu || isImageBook) savePdfPos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfPage, paging, isPdf, isDjvu, isImageBook]);

  useEffect(() => {
    if (fileName && percent > 0) updateProgressByKey(posKey(), fileName, percent);
  }, [percent, fileName]);

  function cycleTheme() {
    applyTheme(theme === "light" ? "dark" : theme === "dark" ? "sepia" : "light");
  }

  // ---------- Menus ----------
  const menuBtn: React.CSSProperties = {
    background: "none", border: "none", color: t.fg, padding: "6px 12px", cursor: "pointer",
    fontSize: 14, fontFamily: "sans-serif", borderRadius: 4,
  };
  const itemStyle: React.CSSProperties = {
    display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
    color: t.fg, padding: "8px 16px", cursor: "pointer", fontSize: 14, fontFamily: "sans-serif", whiteSpace: "nowrap",
  };

  function Menu(props: { name: string; label: string; children: React.ReactNode }) {
    const open = openMenu === props.name;
    return (
      <div style={{ position: "relative" }}>
        <button style={{ ...menuBtn, background: open ? "rgba(128,128,128,.25)" : "transparent" }}
          onClick={() => { setOpenMenu(open ? null : props.name); wakeUi(); }}>
          {props.label} ▾
        </button>
        {open && (
          <div style={{
            position: "absolute", top: "100%", left: 0, minWidth: 260, zIndex: 120,
            background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)",
            borderRadius: 6, boxShadow: "0 8px 24px rgba(0,0,0,.35)", padding: "6px 0",
          }}>
            {props.children}
          </div>
        )}
      </div>
    );
  }

  function Item(props: { label: string; checked?: boolean; onClick: () => void }) {
    return (
      <button style={itemStyle} onClick={() => { props.onClick(); setOpenMenu(null); wakeUi(); }}
        onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(128,128,128,.18)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}>
        {props.checked ? "✓ " : "　 "}{props.label}
      </button>
    );
  }

  const pad = isFs ? 0 : marginPx;

  return (
    <div
      ref={overlayRef}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      onMouseMove={(e) => { wakeUi(); const near = e.clientY >= window.innerHeight - 64; setBottomHot((v) => (v === near ? v : near)); }}
      onMouseLeave={() => setBottomHot(false)}
      onTouchStart={() => { wakeUi(); setBottomHot(true); }}
      onTouchMove={() => { wakeUi(); setBottomHot(true); }}
      onClick={() => { if (openMenu) setOpenMenu(null); }}
      style={{
        position: "fixed", inset: 0, zIndex: 50, background: t.bg, color: t.fg,
        display: "flex", flexDirection: "column", fontFamily: "Georgia, serif",
        cursor: uiShown ? "auto" : "none",
      }}
    >
      {/* Top menubar (auto-hides after 5s idle) */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          display: "flex", alignItems: "center", gap: 4, padding: "4px 8px",
          position: "relative", zIndex: 100,
          background: t.panel, borderBottom: "1px solid rgba(128,128,128,.35)",
          opacity: uiShown ? 1 : 0, pointerEvents: uiShown ? "auto" : "none",
          visibility: uiShown ? "visible" : "hidden",
          transform: uiShown ? "translateY(0)" : "translateY(-6px)",
          transition: uiShown
            ? "opacity .35s ease, transform .35s ease, visibility 0s"
            : "opacity .35s ease, transform .35s ease, visibility 0s linear .35s",
          flexShrink: 0, flexWrap: "wrap",
        }}
      >
        <button
          onClick={() => navigate("/")}
          title="На книжную полку"
          style={{ ...menuBtn, fontSize: 17, padding: "6px 10px" }}
        >
          ←
        </button>
        <Menu name="file" label="Файл">
          <Item label="← На полку" onClick={() => navigate("/")} />
          <label style={{ ...itemStyle, cursor: "pointer" }}>
            📂 Открыть книгу…
            <input type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" onChange={onPick} style={{ display: "none" }} />
          </label>
          <Item label="В каталог" onClick={() => navigate("/catalog")} />
        </Menu>

        <Menu name="view" label="Вид">
          <Item label="Поля: узкие" checked={readerMargins === "narrow"} onClick={() => applyMargins("narrow")} />
          <Item label="Поля: средние" checked={readerMargins === "medium"} onClick={() => applyMargins("medium")} />
          <Item label="Поля: широкие" checked={readerMargins === "wide"} onClick={() => applyMargins("wide")} />
          <Item label="Без полей (на всю ширину)" checked={readerMargins === "none"} onClick={() => applyMargins("none")} />
          <Item label="Полный экран" checked={isFs} onClick={() => void toggleFullscreen()} />
          <Item label="Скрывать панель управления" checked={immersive} onClick={() => setImmersive((v) => !v)} />
          <div style={{ borderTop: "1px solid rgba(128,128,128,.35)", margin: "6px 0" }} />
          <Item label="Непрерывная прокрутка" checked={paging === "scroll"} onClick={() => applyPaging("scroll")} />
          <Item label="Постранично (листание)" checked={paging === "paged"} onClick={() => applyPaging("paged")} />
          <Item label="Две страницы рядом" checked={twoPage} onClick={() => applyTwoPage(!twoPage)} />
          <div style={{ borderTop: "1px solid rgba(128,128,128,.35)", margin: "6px 0" }} />
          <Item label="Листание: загиб страницы" checked={turnMode === "curl"} onClick={() => applyTurnMode("curl")} />
          <Item label="Листание: слайд" checked={turnMode === "slide"} onClick={() => applyTurnMode("slide")} />
          <Item label="Листание: растворение" checked={turnMode === "fade"} onClick={() => applyTurnMode("fade")} />
          <Item label="Листание: без анимации" checked={turnMode === "none"} onClick={() => applyTurnMode("none")} />
          <div style={{ borderTop: "1px solid rgba(128,128,128,.35)", margin: "6px 0" }} />
          <Item label={`Повернуть страницу: ${rotation}° (далее 90°)`} onClick={() => setRotation((r) => (r + 90) % 360)} />
          {[0, 90, 180, 270].map((r) => (
            <Item key={r} label={`Поворот ${r}°`} checked={rotation === r} onClick={() => setRotation(r)} />
          ))}
          <div style={{ borderTop: "1px solid rgba(128,128,128,.35)", margin: "6px 0" }} />
          <Item label="Вписать страницу целиком" checked={fitMode === "page"} onClick={() => applyFit("page")} />
          <Item label="По ширине экрана" checked={fitMode === "width"} onClick={() => applyFit("width")} />
          <Item label="По высоте экрана" checked={fitMode === "height"} onClick={() => applyFit("height")} />
          <Item label="Масштаб 100%" checked={fitMode === "custom" && zoom === 1} onClick={() => { setZoom(1); saveSettings({ ...loadSettings(), readerZoom: 1, readerFit: "custom" }); setFitMode("custom"); }} />
          <Item label="Увеличить (+)" onClick={() => zoomBy(1.25)} />
          <Item label="Уменьшить (−)" onClick={() => zoomBy(1 / 1.25)} />
          <div style={{ padding: "6px 16px", fontSize: 13, fontFamily: "sans-serif", opacity: 0.75 }}>
            Шрифт (текст):{" "}
            <button onClick={() => setFontSize((s) => Math.max(12, s - 2))}>A−</button>{" "}
            <button onClick={() => setFontSize((s) => Math.min(32, s + 2))}>A+</button>
          </div>
        </Menu>

        <Menu name="page" label="Страница">
          <Item label="← Предыдущая" onClick={() => void prevPage()} />
          <Item label="Следующая →" onClick={() => void nextPage()} />
          <Item label="Первая страница" onClick={() => { gotoPage(1); }} />
          <Item label="Последняя страница" onClick={() => { gotoPage(Number.MAX_SAFE_INTEGER); }} />
          <Item label="🔖 Закладка на этой странице" onClick={() => toggleBookmark()} />
          <Item label="✨ Выделить страницу (PDF/DJVU/комиксы)" onClick={() => void addPageHighlight()} />
        </Menu>

        <Menu name="theme" label="Тема">
          <Item label="Светлая" checked={theme === "light"} onClick={() => applyTheme("light")} />
          <Item label="Тёмная" checked={theme === "dark"} onClick={() => applyTheme("dark")} />
          <Item label="Сепия" checked={theme === "sepia"} onClick={() => applyTheme("sepia")} />
        </Menu>

        <Menu name="service" label="Сервис">
          <Item label="📑 Выделения и заметки этой книги" onClick={() => setHlPanel(true)} />
          <Item label="🔎 Поиск по книге (Ctrl+F)" onClick={() => { setSearchOpen(true); window.setTimeout(() => searchInputRef.current?.focus(), 80); }} />
          <Item label="🌐 Перевести видимый текст" onClick={() => void translateVisible()} />
          <Item label="📄 Текст этой страницы (PDF/DJVU)" onClick={() => void showPageText(false)} />
          <Item label="≣ Словарь по двойному клику" checked={dictEnabled} onClick={() => setDictEnabled(!dictEnabled)} />
          <Item label={speaking ? "⏹ Остановить озвучку" : "🔊 Слушать текст"} checked={speaking} onClick={() => void listenVisible()} />
        </Menu>

        <span style={{ marginLeft: "auto", fontSize: 13, fontFamily: "sans-serif", opacity: 0.85, paddingRight: 8 }}>
          {title || "Читалка"}{(isPdf || isDjvu || isImageBook) ? ` · ${pdfPage} / ${numPages}` : ""}{fileName && !immersive ? ` · ${fileName}` : ""}
        </span>
      </div>

      {/* Progress bar — fades with the UI, progress text lives on the bottom strip */}
      <div style={{ height: 3, background: "rgba(128,128,128,.25)", flexShrink: 0, opacity: uiShown ? 1 : 0, transition: "opacity .25s ease" }}>
        <div style={{ height: "100%", width: `${percent}%`, background: "#1976d2", transition: "width .2s" }} />
      </div>

      {/* Content */}
      <div ref={scrollRef} onScroll={onScroll} onPointerDown={onPointerDown} onPointerUp={onPointerUp} style={{
        flex: 1, overflowY: "auto", position: "relative", padding: pad,
        display: paging === "paged" ? "flex" : undefined, flexDirection: paging === "paged" ? "column" : undefined,
      }}>
        {status && <p style={{ fontFamily: "sans-serif", padding: "0 24px" }}>{status}</p>}
        {!title && !textParas && !isEpub && !isPdf && !isDjvu && !isImageBook && htmlContent == null && (
          <div style={{ padding: 40, textAlign: "center", fontFamily: "sans-serif" }}>
            <p>Откройте книгу: меню «Файл → Открыть книгу», кнопка ниже или перетаскивание файла в окно.</p>
            <label style={{ cursor: "pointer", padding: "10px 18px", background: "#1976d2", color: "#fff", borderRadius: 6, display: "inline-block" }}>
              📂 Выбрать файл…
              <input type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" onChange={onPick} style={{ display: "none" }} />
            </label>
            <p style={{ marginTop: 16 }}>
              <Link to="/catalog" style={{ color: "#1976d2" }}>← В каталог (демо-книги там)</Link>
            </p>
          </div>
        )}

        <div ref={perspRef} style={{ perspective: 1400, position: "relative", margin: paging === "paged" ? "auto" : undefined, width: "100%" }}>
          <div ref={wrapRef} style={{ transformStyle: "preserve-3d" }}>
            {htmlContent != null ? (
              <iframe
                title="HTML-книга"
                sandbox=""
                srcDoc={htmlContent}
                onMouseMove={(e) => { wakeUi(); setBottomHot(e.clientY >= window.innerHeight - 80); }}
                style={{ width: "100%", height: "calc(100vh - 140px)", border: "none", background: "#fff", display: "block" }}
              />
            ) : textParas ? (
              <div
                ref={textWrapRef}
                onDoubleClick={onTextDoubleClick}
                onMouseUp={onTextSelectionEnd}
                onTouchEnd={onTextSelectionEnd}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("mark[data-hl]")) setHlPanel(true);
                }}
                style={{ maxWidth: columnPx ?? "none", margin: "0 auto", fontSize, lineHeight: readerLineHeight, fontFamily: fontStack, padding: marginPx === 0 ? 16 : 0 }}
              >
                {paging === "paged" && textPages && (
                  <div style={{ textAlign: "center", fontFamily: "sans-serif", fontSize: 12, color: "#999", marginBottom: 10 }}>
                    Страница {Math.min(textPage + 1, textPages.length)} из {textPages.length}
                  </div>
                )}
                {(paging === "paged" && textPages
                  ? (textPages[Math.min(textPage, textPages.length - 1)] ?? [])
                  : textParas
                ).map((p, i) => (
                  <p key={i} style={{ marginBottom: 14 }}>{p}</p>
                ))}
              </div>
            ) : (
              <div ref={viewerRef} style={{ width: "100%" }} />
            )}
          </div>
          <div ref={snapshotRef} style={{ position: "absolute", inset: 0, display: "none", pointerEvents: "none", zIndex: 8, overflow: "hidden" }} />
        </div>

        {/* Tap zones for paged mode */}
        {paging === "paged" && (isPdf || isDjvu || isImageBook || isEpub || textParas != null) && (
          <>
            <div onClick={(e) => { e.stopPropagation(); if (Date.now() < suppressClickRef.current) return; void prevPage(); wakeUi(); }}
              style={{ position: "absolute", left: 0, top: 0, width: "15%", height: "100%", cursor: "pointer", zIndex: 5 }} />
            <div onClick={(e) => { e.stopPropagation(); if (Date.now() < suppressClickRef.current) return; void nextPage(); wakeUi(); }}
              style={{ position: "absolute", right: 0, top: 0, width: "15%", height: "100%", cursor: "pointer", zIndex: 5 }} />
          </>
        )}
      </div>

      {/* Full-text search panel */}
      {searchOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", left: 16, top: 56, zIndex: 90, width: "min(460px, 94vw)", maxHeight: "calc(100vh - 130px)", overflowY: "auto",
            background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)", borderRadius: 10,
            boxShadow: "0 12px 36px rgba(0,0,0,.4)", padding: "12px 14px", fontFamily: "sans-serif",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong>Поиск по книге</strong>
            <button onClick={() => closeSearch()} style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", fontSize: 16, color: t.fg }}>✕</button>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void runSearch(); e.stopPropagation(); }}
              placeholder="Что ищем?"
              style={{ flex: 1, padding: "7px 10px", fontSize: 14, borderRadius: 6, border: "1px solid rgba(128,128,128,.5)", background: "transparent", color: t.fg }}
            />
            <button disabled={searchBusy} onClick={() => void runSearch()} style={{ padding: "7px 14px", borderRadius: 999, border: "none", background: "#1976d2", color: "#fff", cursor: searchBusy ? "wait" : "pointer", fontSize: 13 }}>
              {searchBusy ? "…" : "Найти"}
            </button>
          </div>
          {(searchMsg || searchResults.length > 0) && (
            <p style={{ fontSize: 12, opacity: 0.8, margin: "8px 0 4px" }}>
              {searchMsg}{searchResults.length > 0 ? ` · показано ${searchResults.length}` : ""}
            </p>
          )}
          {searchResults.map((r, i) => (
            <button
              key={i}
              onClick={() => gotoSearchResult(r)}
              style={{
                display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
                borderTop: "1px solid rgba(128,128,128,.3)", color: t.fg, cursor: "pointer", padding: "8px 2px", fontSize: 13, lineHeight: 1.45,
              }}
            >
              <div>{r.snippet}</div>
              <div style={{ fontSize: 11, opacity: 0.7, marginTop: 2 }}>
                {typeof r.page === "number" ? `Страница ${r.page}` : r.section ? `Раздел ${r.section}` : "Текст"}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Selection bar: shown while text is selected (text books / EPUB) */}
      {selBar && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", left: "50%", transform: "translateX(-50%)", bottom: 72, zIndex: 70,
            display: "flex", alignItems: "center", gap: 8, maxWidth: "94vw",
            background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)",
            borderRadius: 999, padding: "7px 14px", boxShadow: "0 8px 28px rgba(0,0,0,.4)",
            fontFamily: "sans-serif", fontSize: 13,
          }}
        >
          <span style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>«{selBar.text.trim().slice(0, 60)}»</span>
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c}
              title="Выделить этим цветом"
              aria-label={`Выделить ${c}`}
              onMouseDown={(e) => { e.preventDefault(); createHighlightFromSel(c); }}
              style={{ width: 26, height: 26, borderRadius: "50%", border: "1px solid rgba(128,128,128,.5)", background: c, cursor: "pointer", padding: 0 }}
            />
          ))}
          <button title="Отмена" onClick={() => { setSelBar(null); try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ } }} style={{ background: "none", border: "none", color: t.fg, cursor: "pointer", fontSize: 14 }}>✕</button>
        </div>
      )}

      {/* Highlights & notes panel */}
      {hlPanel && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", right: 16, top: 56, zIndex: 90, width: "min(440px, 94vw)", maxHeight: "calc(100vh - 130px)", overflowY: "auto",
            background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)", borderRadius: 10,
            boxShadow: "0 12px 36px rgba(0,0,0,.4)", padding: "12px 14px", fontFamily: "sans-serif",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong>Выделения и заметки</strong>
            <span style={{ opacity: 0.7, fontSize: 12 }}>({bookHighlightsList().length})</span>
            <button onClick={() => setHlPanel(false)} style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", fontSize: 16, color: t.fg }}>✕</button>
          </div>
          <p style={{ fontSize: 12, opacity: 0.75, margin: "6px 0 10px" }}>
            Текст и EPUB: выделите фрагмент мышью и выберите цвет. PDF/DJVU: «Страница → Выделить страницу».
            Экспорт заметок — в резервной копии (Настройки → Синхронизация) и в JSON-экспорте библиотеки.
          </p>
          {bookHighlightsList().length === 0 && <p style={{ fontSize: 13, opacity: 0.8 }}>В этой книге пока нет выделений.</p>}
          {bookHighlightsList().map((h) => (
            <div key={h.id} style={{ borderTop: "1px solid rgba(128,128,128,.3)", padding: "9px 0" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <span style={{ width: 12, height: 12, borderRadius: 3, background: h.color, flexShrink: 0, marginTop: 3 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.45 }}>{h.text.length > 220 ? `${h.text.slice(0, 220)}…` : h.text}</div>
                  <div style={{ fontSize: 11, opacity: 0.7, marginTop: 3 }}>
                    {h.kind === "page" ? `Страница ${h.page}` : h.kind === "cfi" ? "EPUB" : h.page ? `Страница ${h.page}` : "Текст"}
                    {` · ${new Date(h.createdAt).toLocaleDateString()}`}
                  </div>
                  {h.note && <div style={{ fontSize: 13, fontStyle: "italic", marginTop: 4 }}>✎ {h.note}</div>}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                <button onClick={() => gotoHighlight(h)} style={{ fontSize: 12, cursor: "pointer" }}>Перейти</button>
                <button onClick={() => editHighlightNote(h)} style={{ fontSize: 12, cursor: "pointer" }}>✎ Заметка</button>
                <button onClick={() => deleteHighlight(h)} style={{ fontSize: 12, cursor: "pointer" }}>🗑 Удалить</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Dictionary popup */}
      {dictPopup && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", left: 16, bottom: 96, zIndex: 90, width: "min(420px, 92vw)",
            background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)", borderRadius: 10,
            boxShadow: "0 12px 36px rgba(0,0,0,.4)", padding: "14px 18px", fontFamily: "sans-serif",
          }}
        >
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <strong style={{ fontSize: 20 }}>{dictPopup.word}</strong>
            {dictPopup.def?.phonetic && <span style={{ color: "#888", fontSize: 13 }}>{dictPopup.def.phonetic}</span>}
            <button onClick={() => setDictPopup(null)} style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", fontSize: 16, color: t.fg }}>✕</button>
          </div>
          {dictPopup.loading ? (
            <p style={{ color: "#888", margin: "8px 0 0" }}>Поиск…</p>
          ) : (
            <>
              {dictPopup.def?.translation && (
                <div style={{ fontSize: 18, marginTop: 8 }}>{dictPopup.def.translation}</div>
              )}
              {dictPopup.def && dictPopup.def.definitions.length > 0 && (
                <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 13, color: "#666", lineHeight: 1.5 }}>
                  {dictPopup.def.definitions.map((d, i) => <li key={i}>{d}</li>)}
                </ul>
              )}
              {!dictPopup.def?.translation && (!dictPopup.def || dictPopup.def.definitions.length === 0) && (
                <p style={{ color: "#888", margin: "8px 0 0", fontSize: 14 }}>Перевод не найден</p>
              )}
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button
                  onClick={() => { try { speakText(dictPopup.word, "en"); } catch { /* ignore */ } }}
                  style={{ padding: "7px 14px", borderRadius: 999, border: "1px solid #ccc", background: "transparent", color: t.fg, cursor: "pointer", fontSize: 13 }}
                >
                  🔊 Произнести
                </button>
                {dictPopup.def?.translation && (
                  <button
                    onClick={() => { try { speakText(dictPopup.def!.translation!, loadSettings().targetLang || "ru"); } catch { /* ignore */ } }}
                    style={{ padding: "7px 14px", borderRadius: 999, border: "none", background: "#111", color: "#fff", cursor: "pointer", fontSize: 13 }}
                  >
                    🔊 Перевод
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Side arrow controls */}
      {(isPdf || isDjvu || isImageBook || isEpub || textParas != null) && (
        <>
          <button
            onClick={(e) => { e.stopPropagation(); void prevPage(); wakeUi(); }}
            disabled={(paging === "paged" && (isPdf || isDjvu || isImageBook) && pdfPage <= 1) || (paging === "paged" && textParas != null && textPage <= 0)}
            title="Предыдущая страница (←)"
            style={{
              position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", zIndex: 55,
              width: 54, height: 54, borderRadius: "50%", border: "1px solid rgba(128,128,128,.45)",
              background: t.panel, color: t.fg, fontSize: 32, lineHeight: 1, cursor: "pointer",
              boxShadow: "0 6px 20px rgba(0,0,0,.35)", opacity: uiShown && !(paging === "paged" && pdfPage <= 1) ? 0.95 : 0,
              pointerEvents: uiShown ? "auto" : "none", transition: "opacity .35s ease",
            }}
          >
            ‹
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); void nextPage(); wakeUi(); }}
            disabled={(paging === "paged" && (isPdf || isDjvu || isImageBook) && pdfPage + step > numPages) || (paging === "paged" && textParas != null && textPages != null && textPage >= textPages.length - 1)}
            title="Следующая страница (→)"
            style={{
              position: "absolute", right: 14, top: "50%", transform: "translateY(-50%)", zIndex: 55,
              width: 54, height: 54, borderRadius: "50%", border: "1px solid rgba(128,128,128,.45)",
              background: t.panel, color: t.fg, fontSize: 32, lineHeight: 1, cursor: "pointer",
              boxShadow: "0 6px 20px rgba(0,0,0,.35)", opacity: uiShown && !(paging === "paged" && pdfPage + step > numPages) ? 0.95 : 0,
              pointerEvents: uiShown ? "auto" : "none", transition: "opacity .35s ease",
            }}
          >
            ›
          </button>
        </>
      )}

      {/* Floating bottom toolbar: slides up only when the pointer is at the bottom edge */}
      <div
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={() => setBottomHot(true)}
        style={{
          position: "absolute", left: "50%", transform: pillShown ? "translateX(-50%) translateY(0)" : "translateX(-50%) translateY(96px)",
          bottom: 18, zIndex: 60, display: "flex", alignItems: "center", gap: 10,
          background: t.panel, color: t.fg, border: "1px solid rgba(128,128,128,.4)",
          borderRadius: 999, padding: "8px 18px", boxShadow: "0 8px 28px rgba(0,0,0,.4)",
          opacity: pillShown ? 1 : 0, pointerEvents: pillShown ? "auto" : "none",
          visibility: pillShown ? "visible" : "hidden",
          transition: pillShown
            ? "opacity .25s ease, transform .25s ease, visibility 0s"
            : "opacity .25s ease, transform .25s ease, visibility 0s linear .25s",
          fontFamily: "sans-serif", fontSize: 14, maxWidth: "94vw", flexWrap: "wrap", justifyContent: "center",
        }}
      >
        <button onClick={() => void prevPage()} disabled={((isPdf || isDjvu || isImageBook) && paging === "paged" && pdfPage <= 1) || (textParas != null && paging === "paged" && textPage <= 0)} title="Назад (←)">←</button>
        {((isPdf || isDjvu || isImageBook) || (textParas && paging === "paged")) ? (
          <span>
            <input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") gotoPage(Number(pageInput)); }}
              style={{ width: 52, textAlign: "center", padding: "3px 4px" }}
              aria-label="Номер страницы"
            />
            {" / "}
            {textParas && paging === "paged" && !(isPdf || isDjvu || isImageBook) ? (textPages?.length ?? 1) : numPages}
          </span>
        ) : (
          <span>{percent}%</span>
        )}
        <button onClick={() => void nextPage()} disabled={((isPdf || isDjvu || isImageBook) && paging === "paged" && pdfPage + step > numPages) || (textParas != null && paging === "paged" && textPages != null && textPage >= textPages.length - 1)} title="Вперёд (→)">→</button>
        <span style={{ width: 1, height: 20, background: "rgba(128,128,128,.5)" }} />
        <button onClick={() => zoomBy(1 / 1.25)} title="Уменьшить">−</button>
        <span>{isEpub && fitMode === "custom" ? `${Math.round(zoom * 100)}%` : textParas || isEpub ? `${Math.round((fontSize / 18) * 100)}%` : fitMode === "custom" ? Math.round(zoom * 100) : displayPct}%</span>
        <button onClick={() => zoomBy(1.25)} title="Увеличить">+</button>
        <button onClick={() => toggleBookmark()} title="Закладка на этой странице">🔖</button>
        <button onClick={() => setRotation((r) => (r + 90) % 360)} title="Повернуть страницу на 90°">⟳ {rotation}°</button>
        <button onClick={cycleTheme} title="Сменить тему">{t.label}</button>
        <button onClick={() => void toggleFullscreen()} title="Полный экран (F)">{isFs ? "⤡ Выйти" : "⛶ Полный экран"}</button>
        <span style={{ opacity: 0.7, fontSize: 12 }}>листание: ← → · F — полный экран · G — библиотека</span>
      </div>
    </div>
  );
}
