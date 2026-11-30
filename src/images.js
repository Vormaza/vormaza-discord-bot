// Turn Discord image attachments into Claude image blocks
const { MAX_IMAGES, MAX_IMAGE_BYTES } = require('./config');

const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_PIXELS = 40 * 1000 * 1000; // ~40 megapixels: decoding uses ~4 bytes per pixel

// Sticker formats Claude can see (Discord StickerFormatType: 1 PNG, 2 APNG, 4 GIF; 3 Lottie is vector JSON)
const STICKER_TYPES = { 1: 'image/png', 2: 'image/png', 4: 'image/gif' };

function stickerImages(message) {
  return [...(message.stickers?.values() ?? [])]
    .filter((s) => STICKER_TYPES[s.format] && s.url)
    .map((s) => ({ url: s.url, contentType: STICKER_TYPES[s.format], size: 0, sticker: true }));
}

function getImageAttachments(...messages) {
  return messages
    .filter(Boolean)
    .flatMap((m) => [...m.attachments.values(), ...stickerImages(m)])
    .filter((a) => {
      const type = a.contentType?.split(';')[0];
      // Discord reports the dimensions: a tiny file can still be a 16000x16000 image that eats gigabytes when decoded
      const tooManyPixels = a.width && a.height && a.width * a.height > MAX_PIXELS;
      return SUPPORTED_IMAGE_TYPES.includes(type) && a.size <= MAX_IMAGE_BYTES && !tooManyPixels;
    })
    .slice(0, MAX_IMAGES);
}

// The real type from the file's first bytes. Discord's label can be wrong (a PNG named .webp),
// and Claude rejects an image whose label doesn't match its content.
function sniffImageType(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// Claude reads images up to ~1568 px on the long side and rejects anything over 5 MB of base64 (~3.75 MB raw),
// so bigger images are scaled down to a JPEG first. That also keeps requests small and cheap.
const MAX_SIDE = 1568;
const MAX_SEND_BYTES = 3.5 * 1024 * 1024;

// Width and height from the file header, without decoding: { width, height } or null if unknown
function readDimensions(buffer, mediaType) {
  try {
    if (mediaType === 'image/png') return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    if (mediaType === 'image/gif') return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
    if (mediaType === 'image/webp') {
      const chunk = buffer.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const [b0, b1, b2, b3] = buffer.subarray(21, 25);
        return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
      }
      return null;
    }
    if (mediaType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buffer.length) {
        if (buffer[i] !== 0xff) return null;
        const marker = buffer[i + 1];
        if (marker === 0xff) { i += 1; continue; }
        if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) { i += 2; continue; }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: buffer.readUInt16BE(i + 7), height: buffer.readUInt16BE(i + 5) };
        }
        i += 2 + buffer.readUInt16BE(i + 2);
      }
    }
  } catch {
    // truncated or odd header
  }
  return null;
}

async function shrinkIfNeeded(buffer, mediaType) {
  const { loadImage, createCanvas } = require('@napi-rs/canvas');
  // Never decode an image whose size we can't read or that is huge (memory); small files can still go as they are
  const dims = readDimensions(buffer, mediaType);
  if (!dims || !dims.width || !dims.height || dims.width * dims.height > MAX_PIXELS) {
    const sendable = dims && dims.width * dims.height <= MAX_PIXELS && buffer.length <= MAX_SEND_BYTES;
    return sendable || (!dims && buffer.length <= MAX_SEND_BYTES) ? { buffer, mediaType } : null;
  }
  let image;
  try {
    image = await loadImage(buffer);
  } catch {
    return buffer.length <= MAX_SEND_BYTES ? { buffer, mediaType } : null;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  if (scale === 1 && buffer.length <= MAX_SEND_BYTES) return { buffer, mediaType };
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const jpeg = await canvas.encode('jpeg', 85);
  return jpeg.length <= MAX_SEND_BYTES ? { buffer: jpeg, mediaType: 'image/jpeg' } : null;
}

// Downloads images from Discord's CDN, one at a time (only one decoded image in memory at once).
// Images that fail to load, are too big, or aren't a supported format are skipped.
async function loadImageBlocks(attachments) {
  const results = [];
  for (const attachment of attachments) {
    results.push(await (async () => {
      const response = await fetch(attachment.url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`Image download failed (${response.status})`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const sniffed = sniffImageType(buffer);
      if (!sniffed) throw new Error('Unsupported image format');
      const ready = await shrinkIfNeeded(buffer, sniffed);
      if (!ready) throw new Error('Image too large');
      return {
        type: 'image',
        source: { type: 'base64', media_type: ready.mediaType, data: ready.buffer.toString('base64') },
      };
    })().catch(() => null));
  }
  return results.filter(Boolean);
}

module.exports = { getImageAttachments, loadImageBlocks, sniffImageType, readDimensions };
