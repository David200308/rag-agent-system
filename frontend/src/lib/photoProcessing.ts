/**
 * Client-side photo processing for Travel memories.
 *
 * The server never decodes untrusted image data. Instead the browser turns each upload into
 * plain JPEG thumb/preview renditions: decoding happens here (natively, via libheif-wasm for
 * HEIC, or from the JPEG preview embedded in RAW files), and re-encoding through a canvas
 * drops all metadata — EXIF, GPS location, camera serials — from what gets displayed.
 */

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const STANDARD_EXT = new Set(["jpg", "jpeg", "png"]);
const HEIF_EXT = new Set(["heic", "heif"]);
export const RAW_EXT = new Set(["dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"]);
export const PHOTO_EXT = new Set([...STANDARD_EXT, ...HEIF_EXT, ...RAW_EXT]);
export const VIDEO_EXT = new Set(["mov"]);

export const PHOTO_ACCEPT =
  "image/jpeg,image/png,image/heic,image/heif,video/quicktime," +
  [...PHOTO_EXT, ...VIDEO_EXT].map((e) => `.${e}`).join(",");

export function extOf(name: string) {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

const baseOf = (name: string) => {
  const i = name.lastIndexOf(".");
  return (i >= 0 ? name.slice(0, i) : name).toLowerCase();
};

// ── Live Photo pairing ─────────────────────────────────────────────────────────

export interface UploadItem { photo: File; video?: File }

/**
 * A Live Photo exported from Apple Photos arrives as two files sharing a name
 * (IMG_1234.HEIC + IMG_1234.MOV). Pair them; a lone .mov is rejected.
 */
export function pairLivePhotos(files: File[]): { items: UploadItem[]; problems: string[] } {
  const problems: string[] = [];
  const videos = new Map<string, File>();
  const photos: File[] = [];

  for (const f of files) {
    const ext = extOf(f.name);
    if (f.size === 0) { problems.push(`${f.name}: empty file`); continue; }
    if (f.size > MAX_PHOTO_BYTES) { problems.push(`${f.name}: larger than 8 MB`); continue; }
    if (VIDEO_EXT.has(ext)) videos.set(baseOf(f.name), f);
    else if (PHOTO_EXT.has(ext)) photos.push(f);
    else problems.push(`${f.name}: only JPEG, PNG, HEIC/HEIF, RAW/DNG photos (and Live Photo .mov)`);
  }

  const items = photos.map((photo) => {
    const key = baseOf(photo.name);
    const video = videos.get(key);
    videos.delete(key);
    return { photo, video };
  });
  for (const v of videos.values()) {
    problems.push(`${v.name}: a Live Photo video needs its photo (same file name) in the same upload`);
  }
  return { items, problems };
}

// ── Decoding ───────────────────────────────────────────────────────────────────

async function decode(file: File): Promise<ImageBitmap | null> {
  const ext = extOf(file.name);
  try {
    if (RAW_EXT.has(ext)) {
      const jpeg = await extractEmbeddedJpeg(file);
      return jpeg ? await createImageBitmap(jpeg, { imageOrientation: "from-image" }) : null;
    }
    try {
      // Native first — Safari decodes HEIC itself.
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) {
      if (!HEIF_EXT.has(ext)) throw e;
      const { heicTo } = await import("heic-to/next");   // ~libheif wasm, loaded only when needed
      return await heicTo({ blob: file, type: "bitmap" });
    }
  } catch {
    return null;
  }
}

/**
 * Most RAW formats (DNG, CR2/CR3, NEF, ARW, RAF, ORF, RW2) embed a full-size baseline JPEG
 * preview. Walk every JPEG start marker, parse its segment structure to find where it really
 * ends, and keep the largest one a browser can decode (baseline/progressive DCT only — the
 * lossless-JPEG raw sensor data is skipped).
 */
export async function extractEmbeddedJpeg(file: Blob): Promise<Blob | null> {
  const b = new Uint8Array(await file.arrayBuffer());
  let best: { start: number; end: number; area: number } | null = null;
  let candidates = 0;

  for (let i = 0; i + 3 < b.length && candidates < 64; i++) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8 || b[i + 2] !== 0xff) continue;
    candidates++;
    const parsed = parseJpeg(b, i);
    if (parsed && (!best || parsed.area > best.area)) best = { start: i, ...parsed };
    if (parsed) i = parsed.end - 1;   // skip past this image (and any thumbnail nested in it)
  }
  return best ? new Blob([b.slice(best.start, best.end)], { type: "image/jpeg" }) : null;
}

function parseJpeg(b: Uint8Array, start: number): { end: number; area: number } | null {
  let p = start + 2;
  let area = 0;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1]!;
    if (marker === 0xff) { p++; continue; }                     // fill byte
    if (marker === 0xd9) return area ? { end: p + 2, area } : null;
    if (marker >= 0xd0 && marker <= 0xd7) { p += 2; continue; }  // RST, no length
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (len < 2) return null;
    if (marker === 0xc3 || (marker >= 0xc5 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc)) {
      return null;                                               // lossless/hierarchical: not browser-decodable
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const h = (b[p + 5]! << 8) | b[p + 6]!;
      const w = (b[p + 7]! << 8) | b[p + 8]!;
      area = w * h;
    }
    p += 2 + len;
    if (marker === 0xda) {
      // Entropy-coded data: runs until a marker that isn't a stuffed 0x00 or an RST.
      while (p + 1 < b.length) {
        if (b[p] === 0xff && b[p + 1] !== 0x00 && !(b[p + 1]! >= 0xd0 && b[p + 1]! <= 0xd7)) break;
        p++;
      }
    }
  }
  return null;
}

// ── Rendering ──────────────────────────────────────────────────────────────────

async function toJpeg(bitmap: ImageBitmap, maxSide: number, maxBytes: number):
  Promise<{ blob: Blob; width: number; height: number } | null> {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";                 // PNG transparency → white, not black
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);

  for (const q of [0.85, 0.72, 0.6]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", q));
    if (blob && blob.size <= maxBytes) return { blob, width, height };
  }
  return null;
}

export interface Renditions {
  thumb?: Blob;
  preview?: Blob;
  /** Dimensions of the decoded source image (after orientation). */
  width?: number;
  height?: number;
}

/** Thumb (≤ 480 px, ≤ 500 KB) and preview (≤ 2048 px, ≤ 3 MB). Empty if the browser can't decode it. */
export async function makeRenditions(file: File): Promise<Renditions> {
  const bitmap = await decode(file);
  if (!bitmap) return {};
  try {
    const [thumb, preview] = [
      await toJpeg(bitmap, 480, 500 * 1024),
      await toJpeg(bitmap, 2048, 3 * 1024 * 1024),
    ];
    return { thumb: thumb?.blob, preview: preview?.blob, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}
