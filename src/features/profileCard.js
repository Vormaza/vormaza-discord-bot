// Draws the /profil card as a PNG (canvas). Text uses the bundled Poppins font (OFL, assets/fonts).
// Emoji can't be drawn without an emoji font, so the card uses shapes and colors instead.
const path = require('node:path');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');

const FONT_DIR = path.join(__dirname, '..', '..', 'assets', 'fonts');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Poppins-Regular.ttf'), 'Poppins');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Poppins-SemiBold.ttf'), 'Poppins SemiBold');
GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Poppins-Bold.ttf'), 'Poppins Bold');

const WIDTH = 1000;
const HEIGHT = 580;
const PAD = 40;
const COLORS = {
  background: '#16181d',
  panel: '#20232b',
  text: '#f2f3f5',
  muted: '#9aa0ab',
  track: '#2c303a',
};
const TIER_COLORS = ['#cd7f32', '#c0c7d1', '#f1c40f']; // Perunggu, Perak, Emas
const DEFAULT_ACCENT = '#5865f2';

// Drop characters the font can't draw (emoji, symbols) so names don't show empty boxes
function cleanText(text) {
  const cleaned = String(text ?? '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️]/gu, '')
    .replace(/[^\p{L}\p{N}\p{P}\p{Zs}\p{Sc}+=<>^`|~]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'Member';
}

// Shrinks text to fit `maxWidth`, adding "…" if it still doesn't fit at the minimum size
function fitText(ctx, text, maxWidth, font, size, minSize) {
  let current = size;
  ctx.font = `${current}px "${font}"`;
  while (ctx.measureText(text).width > maxWidth && current > minSize) {
    current -= 2;
    ctx.font = `${current}px "${font}"`;
  }
  let result = text;
  while (ctx.measureText(result).width > maxWidth && result.length > 1) result = `${result.slice(0, -2)}…`;
  return result;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

async function loadAvatar(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return await loadImage(Buffer.from(await response.arrayBuffer()));
  } catch {
    return null;
  }
}

/**
 * @param {object} card
 * @param {string} card.name
 * @param {string} card.subtitle  e.g. "Gabung 12 Mar 2021 • 3 tahun 2 bulan"
 * @param {string|null} card.roleName
 * @param {string} card.avatarUrl  PNG avatar URL
 * @param {string|null} card.accent  hex color
 * @param {{label: string, value: string}[]} card.stats  up to 5
 * @param {{label: string, ratio: number}} card.progress  weekly bar, ratio 0..1
 * @param {{name: string, tier: number}[]} card.badges
 */
async function renderProfileCard(card) {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');
  const accent = card.accent || DEFAULT_ACCENT;

  // Background with a soft accent glow in the corner
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const glow = ctx.createRadialGradient(140, 120, 20, 140, 120, 520);
  glow.addColorStop(0, `${accent}55`);
  glow.addColorStop(1, `${accent}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, WIDTH, 6);

  // Avatar with an accent ring
  const avatarSize = 168;
  const ax = PAD;
  const ay = PAD + 10;
  ctx.beginPath();
  ctx.arc(ax + avatarSize / 2, ay + avatarSize / 2, avatarSize / 2 + 6, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  const avatar = await loadAvatar(card.avatarUrl);
  ctx.save();
  ctx.beginPath();
  ctx.arc(ax + avatarSize / 2, ay + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
  ctx.clip();
  if (avatar) {
    ctx.drawImage(avatar, ax, ay, avatarSize, avatarSize);
  } else {
    ctx.fillStyle = COLORS.panel;
    ctx.fillRect(ax, ay, avatarSize, avatarSize);
  }
  ctx.restore();

  // Name, role, membership
  const tx = ax + avatarSize + 36;
  const textWidth = WIDTH - tx - PAD;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = COLORS.text;
  const name = fitText(ctx, cleanText(card.name), textWidth, 'Poppins Bold', 46, 28);
  ctx.fillText(name, tx, ay + 58);

  let lineY = ay + 98;
  if (card.roleName) {
    ctx.font = '20px "Poppins SemiBold"';
    const role = fitText(ctx, cleanText(card.roleName), textWidth - 40, 'Poppins SemiBold', 20, 16);
    const roleWidth = ctx.measureText(role).width + 32;
    roundRect(ctx, tx, lineY - 24, roleWidth, 34, 17);
    ctx.fillStyle = `${accent}33`;
    ctx.fill();
    ctx.fillStyle = COLORS.text;
    ctx.fillText(role, tx + 16, lineY);
    lineY += 44;
  }
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(fitText(ctx, card.subtitle, textWidth, 'Poppins', 20, 15), tx, lineY);

  // Stat boxes
  const statsY = ay + avatarSize + 36;
  const gap = 14;
  const stats = card.stats.slice(0, 5);
  const boxWidth = (WIDTH - PAD * 2 - gap * (stats.length - 1)) / stats.length;
  stats.forEach((stat, i) => {
    const x = PAD + i * (boxWidth + gap);
    roundRect(ctx, x, statsY, boxWidth, 92, 16);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.fillStyle = COLORS.text;
    ctx.fillText(fitText(ctx, stat.value, boxWidth - 32, 'Poppins Bold', 30, 18), x + 16, statsY + 46);
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(fitText(ctx, stat.label, boxWidth - 32, 'Poppins', 16, 12), x + 16, statsY + 74);
  });

  // Weekly progress bar
  const barY = statsY + 128;
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(fitText(ctx, card.progress.label, WIDTH - PAD * 2, 'Poppins SemiBold', 17, 13), PAD, barY);
  roundRect(ctx, PAD, barY + 12, WIDTH - PAD * 2, 14, 7);
  ctx.fillStyle = COLORS.track;
  ctx.fill();
  const ratio = Math.max(0, Math.min(1, card.progress.ratio || 0));
  if (ratio > 0) {
    roundRect(ctx, PAD, barY + 12, Math.max(14, (WIDTH - PAD * 2) * ratio), 14, 7);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  // Badges as pills with a tier-colored dot
  let bx = PAD;
  let by = barY + 52;
  let row = 0;
  ctx.font = '16px "Poppins SemiBold"';
  if (!card.badges.length) {
    ctx.fillStyle = COLORS.muted;
    ctx.fillText('Belum ada lencana. Cek progresnya di /lencana', PAD, by + 26);
  }
  for (const badge of card.badges) {
    const width = ctx.measureText(badge.name).width + 50;
    if (bx + width > WIDTH - PAD) {
      if (row === 1) break; // two rows at most
      row += 1;
      bx = PAD;
      by += 48;
    }
    roundRect(ctx, bx, by, width, 38, 19);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(bx + 20, by + 19, 7, 0, Math.PI * 2);
    ctx.fillStyle = TIER_COLORS[badge.tier];
    ctx.fill();
    ctx.fillStyle = COLORS.text;
    ctx.fillText(badge.name, bx + 36, by + 25);
    bx += width + 10;
  }

  ctx.font = '14px "Poppins"';
  ctx.fillStyle = COLORS.muted;
  ctx.textAlign = 'right';
  ctx.fillText(fitText(ctx, cleanText(card.serverName ?? ''), 400, 'Poppins', 14, 12), WIDTH - PAD, HEIGHT - 18);

  return canvas.encode('png');
}

module.exports = { renderProfileCard, cleanText };
