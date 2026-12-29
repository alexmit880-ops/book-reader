/**
 * DJVU rendering via djvu-rs (pure-Rust WebAssembly decoder, MIT).
 * Pages are rendered to RGBA pixels at a target DPI and drawn to canvas.
 */

let initPromise: Promise<unknown> | null = null;

export async function loadDjvuDocument(buf: ArrayBuffer): Promise<any> {
  const mod: any = await import("djvu-rs");
  if (!initPromise) initPromise = mod.default();
  await initPromise;
  return mod.WasmDocument.from_bytes(new Uint8Array(buf));
}

/** Render one DjVu page (0-based) to a canvas, applying extra rotation (0/90/180/270). */
export function renderDjvuPageToCanvas(doc: any, index0: number, targetDpi: number, rotation: number): HTMLCanvasElement {
  const page = doc.page(index0);
  const w = page.width_at(targetDpi);
  const h = page.height_at(targetDpi);
  const pixels = page.render(targetDpi);
  const tmp = document.createElement("canvas");
  tmp.width = w;
  tmp.height = h;
  tmp.getContext("2d")!.putImageData(new ImageData(pixels, w, h), 0, 0);

  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 0) return tmp;

  const swap = rot === 90 || rot === 270;
  const out = document.createElement("canvas");
  out.width = swap ? h : w;
  out.height = swap ? w : h;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(tmp, -w / 2, -h / 2);
  return out;
}

/** Page size in CSS points (72 DPI units), before user rotation. */
export function djvuPageBaseSize(doc: any, index0: number): { width: number; height: number } {
  const page = doc.page(index0);
  return { width: page.width_at(72), height: page.height_at(72) };
}

export function djvuPageText(doc: any, index0: number): string | undefined {
  try {
    return doc.page(index0).text();
  } catch {
    return undefined;
  }
}
