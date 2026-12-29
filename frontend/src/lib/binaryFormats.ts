import JSZip from "jszip";

export interface ArchiveEntry {
  name: string;
  data: Blob;
}

const IMAGE_EXTS = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];

export function isImageName(name: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.includes(ext);
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** CBZ = ZIP archive of images. */
export async function zipImageEntries(buf: ArrayBuffer): Promise<ArchiveEntry[]> {
  const zip = await JSZip.loadAsync(buf);
  const entries: ArchiveEntry[] = [];
  for (const [name, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (!isImageName(name)) continue;
    entries.push({ name, data: await file.async("blob") });
  }
  return entries.sort((a, b) => naturalCompare(a.name, b.name));
}

/** Minimal TAR reader for CBT (regular files, ustar prefix). */
export function tarImageEntries(buf: ArrayBuffer): ArchiveEntry[] {
  const bytes = new Uint8Array(buf);
  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries: ArchiveEntry[] = [];
  let offset = 0;
  const readStr = (start: number, len: number): string => {
    const slice = bytes.subarray(start, start + len);
    const nul = slice.indexOf(0);
    return dec.decode(nul >= 0 ? slice.subarray(0, nul) : slice).trim();
  };
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    let name = readStr(offset, 100);
    const sizeRaw = readStr(offset + 124, 12);
    const size = parseInt(sizeRaw || "0", 8) || 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const magic = readStr(offset + 257, 6);
    if (magic.startsWith("ustar")) {
      const prefix = readStr(offset + 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    const dataStart = offset + 512;
    if ((typeFlag === "0" || typeFlag === "\0" || typeFlag === "") && size > 0 && isImageName(name)) {
      const data = bytes.slice(dataStart, dataStart + size);
      entries.push({ name, data: new Blob([data as BlobPart]) });
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries.sort((a, b) => naturalCompare(a.name, b.name));
}

function paragraphsFromXml(xmlText: string, paraTag: string, textTag: string): string[] {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const paras = doc.getElementsByTagName(paraTag);
  const out: string[] = [];
  for (let i = 0; i < paras.length; i++) {
    const texts = paras[i].getElementsByTagName(textTag);
    const parts: string[] = [];
    for (let j = 0; j < texts.length; j++) {
      const t = texts[j].textContent ?? "";
      if (t) parts.push(t);
    }
    const p = parts.join("").trim();
    if (p) out.push(p);
  }
  return out;
}

/** DOCX -> paragraph texts. */
export async function docxParagraphs(buf: ArrayBuffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml")?.async("text");
  if (!xml) throw new Error("word/document.xml не найден в DOCX");
  return paragraphsFromXml(xml, "w:p", "w:t");
}

/** PPTX -> one text block per slide. */
export async function pptxSlides(buf: ArrayBuffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => naturalCompare(a, b));
  const slides: string[] = [];
  for (const name of names) {
    const xml = await zip.file(name)?.async("text");
    if (!xml) continue;
    const paras = paragraphsFromXml(xml, "a:p", "a:t");
    slides.push(paras.length ? paras.join("\n") : "");
  }
  return slides;
}

/** Very small RTF text extractor: paragraphs, \par, \tab, \'xx (cp1251), \uN. */
export function rtfToParagraphs(rtf: string): string[] {
  const SKIP_DEST = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
    "header", "footer", "headerl", "headerr", "footerl", "footerr",
    "footnote", "annotation", "generator", "datastore", "themedata",
    "colorschememapping", "latentstyles", "listtable", "listoverridetable",
  ]);
  const cp1251 = new TextDecoder("windows-1251");
  const out: string[] = [];
  let cur = "";
  let skipDepth = 0; // >0 while inside a skipped destination group
  let ucSkip = 1; // characters to skip after \uN
  let i = 0;
  const flush = () => {
    const t = cur.replace(/[ \t]+/g, " ").trim();
    if (t) out.push(t);
    cur = "";
  };
  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === "{") {
      if (skipDepth > 0) skipDepth++;
      i++;
      // peek destination control word
      const m = /^\\([a-zA-Z]+)/.exec(rtf.slice(i));
      if (m && SKIP_DEST.has(m[1]) && skipDepth === 0) skipDepth = 1;
      continue;
    }
    if (ch === "}") {
      if (skipDepth > 0) skipDepth--;
      i++;
      continue;
    }
    if (ch === "\\") {
      const rest = rtf.slice(i + 1);
      if (rest.startsWith("'")) {
        const hex = rest.slice(1, 3);
        if (!skipDepth && /^[0-9a-fA-F]{2}$/.test(hex)) {
          cur += cp1251.decode(new Uint8Array([parseInt(hex, 16)]));
        }
        i += 4;
        continue;
      }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rest);
      if (m) {
        const word = m[1];
        const num = m[2] !== undefined ? parseInt(m[2], 10) : undefined;
        if (!skipDepth) {
          if (word === "par" || word === "pard") flush();
          else if (word === "tab") cur += " ";
          else if (word === "uc" && num !== undefined) ucSkip = num;
          else if (word === "u" && num !== undefined) {
            cur += String.fromCharCode(num < 0 ? num + 65536 : num);
            i += 1 + m[0].length + ucSkip;
            continue;
          }
        } else if (SKIP_DEST.has(word)) {
          // nested destination marker inside skipped group; depth already handled by braces
        }
        i += 1 + m[0].length;
        continue;
      }
      // escaped char like \{ \\ \}
      if (!skipDepth && rest[0]) cur += rest[0];
      i += 2;
      continue;
    }
    if (ch === "\r" || ch === "\n") { i++; continue; }
    if (skipDepth === 0) cur += ch;
    i++;
  }
  flush();
  return out;
}

/** Decode a text book buffer honouring BOM / XML encoding declaration, defaulting to windows-1251 for legacy RU files. */
export function decodeTextBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  // Look for an XML/HTML encoding declaration in the first bytes (ASCII-safe scan)
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 512));
  const m = /encoding\s*=\s*["']([^"']+)["']/i.exec(head) || /charset\s*=\s*([^\s;"']+)/i.exec(head);
  if (m) {
    const label = m[1].toLowerCase();
    const norm = label.includes("1251") ? "windows-1251"
      : label.includes("1252") ? "windows-1252"
      : label.includes("koi8") ? "koi8-r"
      : label.includes("8859-5") ? "iso-8859-5"
      : label.includes("utf-16") ? "utf-16le"
      : label.includes("utf-8") ? "utf-8"
      : label;
    try {
      return new TextDecoder(norm).decode(bytes);
    } catch { /* fall through */ }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

function decodeQuotedPrintable(text: string): string {
  const bytes: number[] = [];
  const cleaned = text.replace(/=\r?\n/g, "");
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === "=" && /^[0-9a-fA-F]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

/** Minimal MHTML: extract and decode the first text/html part. */
export function mhtmlToHtml(text: string): string {
  const parts = text.split(/^-{2,}[\w'()+,.-/=]{1,}.*?-{2,}\s*$/m);
  for (const raw of parts) {
    const sep = raw.indexOf("\r\n\r\n") >= 0 ? raw.indexOf("\r\n\r\n") : raw.indexOf("\n\n");
    if (sep < 0) continue;
    const headers = raw.slice(0, sep).toLowerCase();
    if (!headers.includes("content-type: text/html")) continue;
    const body = raw.slice(raw.indexOf("\n", sep) + 1).replace(/^\r?\n/, "");
    if (headers.includes("base64")) {
      try {
        const bin = atob(body.replace(/\s/g, ""));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      } catch { /* fallthrough */ }
    }
    if (headers.includes("quoted-printable")) return decodeQuotedPrintable(body);
    return body;
  }
  // Fallback: treat whole file as HTML if it looks like it
  return text.includes("<html") || text.includes("<body") ? text : "";
}
