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

// Downloads images from Discord's CDN. Images that fail to load are skipped.
async function loadImageBlocks(attachments) {
  const results = await Promise.allSettled(
    attachments.map(async (attachment) => {
      const response = await fetch(attachment.url);
      if (!response.ok) throw new Error(`Image download failed (${response.status})`);
      const data = Buffer.from(await response.arrayBuffer()).toString('base64');
      return {
        type: 'image',
        source: { type: 'base64', media_type: attachment.contentType.split(';')[0], data },
      };
    }),
  );
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

module.exports = { getImageAttachments, loadImageBlocks };
