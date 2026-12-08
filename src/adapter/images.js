// Images sent with a prompt: what cairn accepts, checked before anything is sent (E2, PLAN-2026-12-07). Pure: no I/O,
// no SDK import, so the mapper (which the browser may import) and the server share it.
//
//   checkImages(list?) -> [{ mediaType, base64 }]     throws ImageRefused, with a reason in words
//   imageBlocks(images) -> SDK content blocks         { type: "image", source: { type: "base64", media_type, data } }
//   describeImages(images) -> [{ mediaType, bytes }]  what a `prompt` event and state item carry: never the bytes
//   base64Bytes(data) -> number                       the size an image decodes to
//
// The limits are the ones Claude Code's own binary holds (docs/sdk-findings.md, fourth spike, 1): it takes a user
// message with image blocks, re-encodes each image and refuses one it cannot bring under `maxBase64Size`
// (5 MiB, 5242880) at 2000x2000 px. cairn does not decode or resize anything, so the size limit is the only one it
// can check; a picture that is too large in pixels is shrunk by Claude Code itself (the spike sent a 1500x1250 PNG
// of 7.5 MB base64, which came back as a 486 KB JPEG). A limit of cairn's own is marked below.

/** The binary's `maxBase64Size`: the most one image may be, in base64 characters. */
export const MAX_IMAGE_BASE64 = 5 * 1024 * 1024;

/** cairn's own bound (not the SDK's): images in one prompt. */
export const MAX_IMAGES = 5;

/** cairn's own bound (not the SDK's): all of a prompt's images together, so a request body stays bounded (see server.js). */
export const MAX_TOTAL_IMAGE_BASE64 = 15 * 1024 * 1024;

/** The types the API takes. Claude Code re-encodes whatever it is given (a BMP came back as a PNG), but cairn offers only these. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** A prompt's images were refused. `tooLarge`: refused for size (a server answers 413). The message says why. */
export class ImageRefused extends Error {
  constructor(message, { tooLarge = false } = {}) {
    super(message);
    this.name = "ImageRefused";
    this.tooLarge = tooLarge;
  }
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const mib = (n) => `${Math.round((n / 1024 / 1024) * 10) / 10} MiB`;
const shown = (v) => (typeof v === "string" ? JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}...` : v) : typeof v);

/** The size `data` decodes to, in bytes (worked out from its length: nothing is decoded here). */
export function base64Bytes(data) {
  if (typeof data !== "string" || !data) return 0;
  const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
}

/** Checks a prompt's images; returns them as `[{ mediaType, base64 }]` (copies). Throws ImageRefused. No images is fine. */
export function checkImages(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new ImageRefused("images must be a list of { mediaType, base64 }");
  if (list.length > MAX_IMAGES) throw new ImageRefused(`a prompt may have at most ${MAX_IMAGES} images, not ${list.length}`);
  let total = 0;
  const out = list.map((image, i) => {
    const n = `image ${i + 1}`;
    if (!image || typeof image !== "object" || Array.isArray(image)) throw new ImageRefused(`${n} must be an object { mediaType, base64 }`);
    const { mediaType, base64 } = image;
    if (typeof mediaType !== "string" || !IMAGE_TYPES.includes(mediaType)) {
      throw new ImageRefused(`${n} has a type cairn cannot send (${shown(mediaType)}); the types are ${IMAGE_TYPES.join(", ")}`);
    }
    if (typeof base64 !== "string" || !base64) throw new ImageRefused(`${n} has no data (its base64 is empty)`);
    if (base64.length > MAX_IMAGE_BASE64) throw new ImageRefused(`${n} is too large: ${mib(base64.length)} of base64, over the limit of ${mib(MAX_IMAGE_BASE64)}`, { tooLarge: true });
    if (base64.length % 4 !== 0 || !BASE64.test(base64)) throw new ImageRefused(`${n} is not valid base64 (send the bare data, not a data: URL)`);
    total += base64.length;
    if (total > MAX_TOTAL_IMAGE_BASE64) throw new ImageRefused(`the images together are over the limit of ${mib(MAX_TOTAL_IMAGE_BASE64)}`, { tooLarge: true });
    return { mediaType, base64 };
  });
  return out;
}

/** The content blocks Claude Code takes: one per image, to come before the text block. */
export function imageBlocks(images) {
  return images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.base64 } }));
}

/** What events and the state say of images: the type and the size, never the bytes. */
export function describeImages(images) {
  return images.map((i) => ({ mediaType: i.mediaType, bytes: base64Bytes(i.base64) }));
}
