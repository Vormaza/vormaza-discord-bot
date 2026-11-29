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

// Downloads images from Discord's CDN. Images that fail to load or aren't a supported format are skipped.
async function loadImageBlocks(attachments) {
  const results = await Promise.allSettled(
    attachments.map(async (attachment) => {
      const response = await fetch(attachment.url);
      if (!response.ok) throw new Error(`Image download failed (${response.status})`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const mediaType = sniffImageType(buffer);
      if (!mediaType) throw new Error('Unsupported image format');
      return {
        type: 'image',
        source: { type: 'base64', media_type: mediaType, data: buffer.toString('base64') },
      };
    }),
  );
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

module.exports = { getImageAttachments, loadImageBlocks, sniffImageType };
