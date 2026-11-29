// Turn Discord image attachments into Claude image blocks
const { MAX_IMAGES, MAX_IMAGE_BYTES } = require('./config');

const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

function getImageAttachments(...messages) {
  return messages
    .filter(Boolean)
    .flatMap((m) => [...m.attachments.values()])
    .filter((a) => {
      const type = a.contentType?.split(';')[0];
      return SUPPORTED_IMAGE_TYPES.includes(type) && a.size <= MAX_IMAGE_BYTES;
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

async function shrinkIfNeeded(buffer, mediaType) {
  const { loadImage, createCanvas } = require('@napi-rs/canvas');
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

// Downloads images from Discord's CDN. Images that fail to load or aren't a supported format are skipped.
async function loadImageBlocks(attachments) {
  const results = await Promise.allSettled(
    attachments.map(async (attachment) => {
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
    }),
  );
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

module.exports = { getImageAttachments, loadImageBlocks, sniffImageType };
