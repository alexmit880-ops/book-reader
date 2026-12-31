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

let archiveInitDone = false;

/** CBR/CB7 (RAR/7z) via libarchive WASM in a web worker. */
export async function archiveImageEntries(buf: ArrayBuffer): Promise<ArchiveEntry[]> {
  const { Archive } = await import("libarchive.js");
  if (!archiveInitDone) {
    Archive.init({ workerUrl: `${import.meta.env.BASE_URL}worker-bundle.js` });
    archiveInitDone = true;
  }
  const archive = await Archive.open(new File([buf], "archive.bin"));
  const obj = await archive.getFilesObject();
  const entries: ArchiveEntry[] = [];
  const walk = async (node: Record<string, unknown>, prefix: string): Promise<void> => {
    for (const [name, val] of Object.entries(node)) {
      const path = prefix ? `${prefix}/${name}` : name;
      const candidate = val as { extract?: () => Promise<Blob> };
      if (candidate && typeof candidate.extract === "function") {
        if (isImageName(path)) entries.push({ name: path, data: await candidate.extract() });
      } else if (val && typeof val === "object") {
        await walk(val as Record<string, unknown>, path);
      }
    }
  };
  await walk(obj, "");
  return entries.sort((a, b) => naturalCompare(a.name, b.name));
}

/** Legacy binary DOC (OLE/CFB + Word piece table) -> paragraph texts. */
export async function docParagraphs(buf: ArrayBuffer): Promise<string[]> {
  const CFB = (await import("cfb")).default;
  const cfb = CFB.read(new Uint8Array(buf), { type: "array" });
  const find = (suffix: string): Uint8Array | undefined => {
    const raw = cfb.FileIndex.find((e) => e.name.endsWith(suffix))?.content as any;
    if (!raw) return undefined;
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  };
  const wd = find("WordDocument");
  if (!wd) throw new Error("WordDocument stream not found in DOC");
  const u16 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8)) >>> 0;
  const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const flags = u16(wd, 10);
  const table = find(flags & 0x0200 ? "1Table" : "0Table") ?? find("1Table") ?? find("0Table");
  if (!table) throw new Error("Table stream not found in DOC");
  const cslw = u16(wd, 62);
  const rgStart = 32 + 2 + 28 + 2 + cslw * 4 + 2;
  const fcClx = u32(wd, rgStart + 33 * 8);
  const lcbClx = u32(wd, rgStart + 33 * 8 + 4);
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let acp: number[] | null = null;
  let pcds: number[] | null = null;
  let pos = 0;
  while (pos < clx.length) {
    const t = clx[pos];
    if (t === 0x01) {
      pos += 1 + 2 + u16(clx, pos + 1);
    } else if (t === 0x02) {
      const lcb = u32(clx, pos + 1);
      const plc = clx.subarray(pos + 5, pos + 5 + lcb);
      const n = Math.floor((lcb - 4) / 12);
      acp = Array.from({ length: n + 1 }, (_, i) => u32(plc, i * 4));
      pcds = Array.from({ length: n }, (_, i) => u32(plc, (n + 1) * 4 + i * 8 + 2));
      break;
    } else break;
  }
  if (!acp || !pcds) return [];
  const dec1251 = new TextDecoder("windows-1251");
  const dec16 = new TextDecoder("utf-16le");
  let text = "";
  for (let i = 0; i < pcds.length; i++) {
    const chars = acp[i + 1] - acp[i];
    const fcval = pcds[i];
    const fc = fcval & 0x3fffffff;
    text += fcval & 0x40000000
      ? dec1251.decode(wd.subarray(fc / 2, fc / 2 + chars))
      : dec16.decode(wd.subarray(fc, fc + chars * 2));
  }
  return text
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, "")
    .split(/\r|\n|\u000c/)
    .map((s) => s.replace(/\t+/g, " ").trim())
    .filter(Boolean);
}

/** Page-like images embedded in a DOC's Data stream (scanned books). */
export async function docPageImages(buf: ArrayBuffer): Promise<ArchiveEntry[]> {
  const CFB = (await import("cfb")).default;
  const cfb = CFB.read(new Uint8Array(buf), { type: "array" });
  const raw = cfb.FileIndex.find((e) => e.name.endsWith("Data"))?.content as any;
  if (!raw) return [];
  const data: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const found: { start: number; end: number; ext: string; type: string }[] = [];
  const findFrom = (sig: number[], from: number): number => {
    let i = data.indexOf(sig[0], from);
    while (i >= 0 && i + sig.length <= data.length) {
      let ok = true;
      for (let k = 1; k < sig.length; k++) {
        if (data[i + k] !== sig[k]) { ok = false; break; }
      }
      if (ok) return i;
      i = data.indexOf(sig[0], i + 1);
    }
    return -1;
  };
  // PNG pages: walk chunks to IEND, keep plausibly page-sized images
  let pos = 0;
  while (true) {
    const i = findFrom([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pos);
    if (i < 0) break;
    let p = i + 8;
    let w = 0;
    let end = -1;
    while (p + 8 <= data.length) {
      const len = dv.getUint32(p);
      const typ = String.fromCharCode(data[p + 4], data[p + 5], data[p + 6], data[p + 7]);
      if (typ === "IHDR" && len >= 8) w = dv.getUint32(p + 8);
      p += 12 + len;
      if (typ === "IEND") { end = p; break; }
      if (len > data.length) break;
    }
    if (end > i && w >= 800) found.push({ start: i, end, ext: "png", type: "image/png" });
    pos = end > i ? end : i + 1;
  }
  // JPEG photos: SOI..EOI segments of plausible size
  pos = 0;
  while (true) {
    const i = findFrom([0xff, 0xd8, 0xff], pos);
    if (i < 0) break;
    let j = data.indexOf(0xff, i + 2);
    let end = -1;
    while (j >= 0 && j + 1 < data.length) {
      if (data[j + 1] === 0xd9) { end = j + 2; break; }
      j = data.indexOf(0xff, j + 1);
    }
    if (end > i && end - i > 20000) found.push({ start: i, end, ext: "jpg", type: "image/jpeg" });
    pos = end > i ? end : i + 1;
  }
  found.sort((a, b) => a.start - b.start);
  return found.map((f, idx) => ({
    name: `p${idx}.${f.ext}`,
    data: new Blob([data.subarray(f.start, f.end) as BlobPart], { type: f.type }),
  }));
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
