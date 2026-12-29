import { loadSettings } from "./settings";

export interface ReaderPlugin {
  id: string;
  name: string;
  description: string;
  translateText?: (text: string, targetLang: string) => Promise<string>;
  defineWord?: (word: string, targetLang: string) => Promise<WordDefinition | undefined>;
  speak?: (text: string, lang: string) => Promise<void> | void;
}

export interface WordDefinition {
  word: string;
  translation?: string;
  phonetic?: string;
  definitions: string[];
}

// ---------- HTTP helpers ----------
async function httpGetJson(url: string): Promise<any> {
  const { isTauri } = await import("./library");
  let res: Response;
  if (isTauri()) {
    const mod: any = await import("@tauri-apps/plugin-http");
    res = await mod.fetch(url);
  } else {
    res = await fetch(url);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.slice(0, 80)}`);
  return res.json();
}

function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const CACHE_KEY = "transcache:v2";
function cacheGet(key: string): string | undefined {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const map = JSON.parse(raw) as Record<string, string>;
    return map[key];
  } catch { return undefined; }
}
function cacheSet(key: string, value: string) {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[key] = value;
    // keep cache bounded
    const keys = Object.keys(map);
    if (keys.length > 500) delete map[keys[0]];
    localStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

function splitForApi(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf(".", maxLen);
    if (cut < maxLen * 0.4) cut = rest.lastIndexOf(" ", maxLen);
    if (cut < 0) cut = maxLen;
    chunks.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
  }
  if (rest.trim()) chunks.push(rest);
  return chunks;
}

async function googleTranslateChunk(text: string, target: string): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(text)}`;
  const data: any = await httpGetJson(url);
  const parts: any[] = data?.[0] ?? [];
  const result = parts.map((p) => p?.[0] ?? "").join("").trim();
  if (!result) throw new Error("Google Translate: пустой ответ");
  return result;
}

function detectSourceLang(text: string): string {
  if (/[\u0400-\u04FF]/.test(text)) return "ru";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh";
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  if (/[\u3040-\u30FF]/.test(text)) return "ja";
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko";
  return "en";
}

async function myMemoryChunk(text: string, target: string): Promise<string> {
  const src = detectSourceLang(text);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${src}|${encodeURIComponent(target)}`;
  const data: any = await httpGetJson(url);
  const out = data?.responseData?.translatedText as string | undefined;
  if (!out || /INVALID SOURCE|QUOTA|MYMEMORY WARNING|NO VALID/i.test(out)) {
    throw new Error(`MyMemory: ${out ?? "пустой ответ"}`);
  }
  return out;
}

async function translateChunk(text: string, target: string, provider: "google" | "mymemory"): Promise<string> {
  const key = `${provider}:${target}:${hashStr(text)}`;
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  let result: string;
  try {
    result = provider === "google" ? await googleTranslateChunk(text, target) : await myMemoryChunk(text, target);
  } catch {
    // fall back to the other free provider
    result = provider === "google" ? await myMemoryChunk(text, target) : await googleTranslateChunk(text, target);
  }
  cacheSet(key, result);
  return result;
}

async function translateLong(text: string, target: string, provider: "google" | "mymemory"): Promise<string> {
  const maxLen = provider === "google" ? 1400 : 450;
  const chunks = splitForApi(text, maxLen);
  const out: string[] = [];
  for (const c of chunks) out.push(await translateChunk(c, target, provider));
  return out.join("");
}

// ---------- Built-in plugins ----------
const googlePlugin: ReaderPlugin = {
  id: "google-translate",
  name: "Google Translate",
  description: "Бесплатный переводчик Google (без ключа)",
  translateText: (text, target) => translateLong(text, target, "google"),
};

const mymemoryPlugin: ReaderPlugin = {
  id: "mymemory",
  name: "MyMemory",
  description: "Бесплатный переводчик MyMemory (без ключа)",
  translateText: (text, target) => translateLong(text, target, "mymemory"),
};

const dictionaryPlugin: ReaderPlugin = {
  id: "dictionary",
  name: "Словарь (двойной клик)",
  description: "Перевод слова + определения по двойному клику",
  defineWord: async (word, target) => {
    const clean = word.replace(/[^\p{L}'’-]/gu, "").trim();
    if (!clean) return undefined;
    let translation: string | undefined;
    try {
      translation = await translateChunk(clean, target, "google");
    } catch {
      try { translation = await translateChunk(clean, target, "mymemory"); } catch { /* ignore */ }
    }
    let phonetic: string | undefined;
    const definitions: string[] = [];
    try {
      const data: any = await httpGetJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean.toLowerCase())}`);
      const entry = Array.isArray(data) ? data[0] : undefined;
      phonetic = entry?.phonetic;
      const meanings: any[] = entry?.meanings ?? [];
      for (const m of meanings.slice(0, 3)) {
        const def = m?.definitions?.[0]?.definition;
        if (def) definitions.push(def);
      }
    } catch { /* dictionary API is best-effort */ }
    return { word: clean, translation, phonetic, definitions };
  },
};

const speechPlugin: ReaderPlugin = {
  id: "speech",
  name: "Озвучка текста",
  description: "Встроенный синтез речи браузера/системы",
  speak: (text, lang) => {
    const synth = window.speechSynthesis;
    if (!synth) throw new Error("Синтез речи недоступен в этой среде");
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === "ru" ? "ru-RU" : lang === "en" ? "en-US" : lang;
    const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(u.lang.slice(0, 2)));
    if (voice) u.voice = voice;
    synth.speak(u);
  },
};

export const BUILTIN_PLUGINS: ReaderPlugin[] = [googlePlugin, mymemoryPlugin, dictionaryPlugin, speechPlugin];

const customRegistry = new Map<string, ReaderPlugin>();

function validatePlugin(raw: any): ReaderPlugin | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw.default && typeof raw.default === "object" ? raw.default : raw;
  if (typeof p.id !== "string" || typeof p.name !== "string") return null;
  return {
    id: p.id,
    name: p.name,
    description: typeof p.description === "string" ? p.description : "Пользовательский плагин",
    translateText: typeof p.translateText === "function" ? p.translateText : undefined,
    defineWord: typeof p.defineWord === "function" ? p.defineWord : undefined,
    speak: typeof p.speak === "function" ? p.speak : undefined,
  };
}

/** Load user plugins by URL (ES modules exporting a default plugin object). */
export async function loadCustomPlugins(): Promise<ReaderPlugin[]> {
  const urls = loadSettings().customPlugins ?? [];
  const loaded: ReaderPlugin[] = [];
  for (const url of urls) {
    if (customRegistry.has(url)) {
      const p = customRegistry.get(url)!;
      loaded.push(p);
      continue;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-implicit-any
      const mod: any = await import(/* @vite-ignore */ url);
      const plugin = validatePlugin(mod);
      if (plugin) {
        customRegistry.set(url, plugin);
        loaded.push(plugin);
      }
    } catch { /* broken plugin URL is skipped */ }
  }
  return loaded;
}

export function allPlugins(): ReaderPlugin[] {
  return [...BUILTIN_PLUGINS, ...customRegistry.values()];
}

function enabledPlugins(): ReaderPlugin[] {
  const enabled = loadSettings().enabledPlugins ?? BUILTIN_PLUGINS.map((p) => p.id);
  return allPlugins().filter((p) => enabled.includes(p.id));
}

export function pluginEnabled(id: string): boolean {
  const enabled = loadSettings().enabledPlugins ?? BUILTIN_PLUGINS.map((p) => p.id);
  return enabled.includes(id);
}

export async function translateText(text: string, targetLang: string): Promise<string> {
  await loadCustomPlugins();
  const candidates = enabledPlugins().filter((p) => p.translateText);
  if (!candidates.length) throw new Error("Нет включённого плагина перевода (Настройки → Плагины)");
  let lastErr: unknown;
  for (const p of candidates) {
    try {
      return await p.translateText!(text, targetLang);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Перевод не удался");
}

export async function defineWord(word: string, targetLang: string): Promise<WordDefinition | undefined> {
  await loadCustomPlugins();
  const candidates = enabledPlugins().filter((p) => p.defineWord);
  for (const p of candidates) {
    try {
      const def = await p.defineWord!(word, targetLang);
      if (def) return def;
    } catch { /* try next */ }
  }
  return undefined;
}

export function speakText(text: string, lang: string) {
  const candidates = enabledPlugins().filter((p) => p.speak);
  const plugin = candidates.find((p) => p.id === "speech") ?? candidates[0];
  if (!plugin) throw new Error("Нет включённого плагина озвучки (Настройки → Плагины)");
  plugin.speak!(text, lang);
}

export function stopSpeaking() {
  try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
}
