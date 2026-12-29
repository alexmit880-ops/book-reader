export interface Settings {
  // Library
  coverSize: "s" | "m" | "l";
  showProgress: boolean;
  viewMode: "covers" | "list";
  defaultSort: SortKey;
  // Reader defaults
  readerTheme: "light" | "dark" | "sepia";
  readerPaging: "scroll" | "paged";
  readerFit: "page" | "width" | "height" | "custom";
  readerTwoPage: boolean;
  readerNoMargins: boolean;
  readerZoom: number;
  readerFontSize: number;
  readerFontFamily: "georgia" | "sans" | "verdana" | "mono";
  readerLineHeight: number;
  readerColumnWidth: "narrow" | "medium" | "wide" | "full";
  readerMargins: "none" | "narrow" | "medium" | "wide";
  autoHide: boolean;
  autoHideDelay: number; // seconds
  turnAnimation: boolean;
  readerTurnMode: "curl" | "slide" | "fade" | "none";
  // Plugins
  targetLang: string;
  enabledPlugins: string[];
  customPlugins: string[]; // URLs of ES-module plugins
}

export type SortKey =
  | "addedDesc"
  | "addedAsc"
  | "titleAsc"
  | "titleDesc"
  | "authorAsc"
  | "authorDesc"
  | "progressDesc"
  | "progressAsc";

export const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "addedDesc", label: "По времени добавления (новые)" },
  { key: "addedAsc", label: "По времени добавления (старые)" },
  { key: "titleAsc", label: "По названию (А–Я)" },
  { key: "titleDesc", label: "По названию (Я–А)" },
  { key: "authorAsc", label: "По автору (А–Я)" },
  { key: "authorDesc", label: "По автору (Я–А)" },
  { key: "progressDesc", label: "По прогрессу (больше)" },
  { key: "progressAsc", label: "По прогрессу (меньше)" },
];

const DEFAULTS: Settings = {
  coverSize: "m",
  showProgress: true,
  viewMode: "covers",
  defaultSort: "addedDesc",
  readerTheme: "light",
  readerPaging: "scroll",
  readerFit: "width",
  readerTwoPage: false,
  readerNoMargins: false,
  readerZoom: 1.5,
  readerFontSize: 18,
  readerFontFamily: "georgia",
  readerLineHeight: 1.65,
  readerColumnWidth: "medium",
  readerMargins: "medium",
  autoHide: true,
  autoHideDelay: 5,
  turnAnimation: true,
  readerTurnMode: "curl",
  targetLang: "ru",
  enabledPlugins: ["google-translate", "mymemory", "dictionary", "speech"],
  customPlugins: [],
};

const LS_KEY = "settings:v1";

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch { /* ignore */ }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}
