const sharp = require('sharp');

// Photos uploaded to the media library are stored as WebP, no wider than the largest size the
// site ever shows, so pages load them quickly (client feedback, 13 Dec). GIF (may move) and SVG
// (drawn, not a photo) are kept as they are.
const CONVERTS = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
const MAX_WIDTH = 2560;
const QUALITY = 82;

const webpName = (filename) => `${filename.replace(/\.[^./\\]*$/, '')}.webp`;

/**
 * The upload as a WebP image, turned upright from its camera orientation and scaled down to
 * MAX_WIDTH. Returns null for a type that stays as it is. A WebP that would only grow is kept.
 */
async function toWebp(body, mimeType) {
  if (!CONVERTS.has(mimeType)) return null;
  const { data, info } = await sharp(body, { failOn: 'error' })
    .rotate()
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  if (mimeType === 'image/webp' && data.length >= body.length) {
    const meta = await sharp(body).metadata();
    if (meta.width <= MAX_WIDTH) return { body, width: meta.width, height: meta.height };
  }
  return { body: data, width: info.width, height: info.height };
}

module.exports = { toWebp, webpName, MAX_WIDTH };
