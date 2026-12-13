// One-off: turns the photos already in the media library into WebP, the way new uploads are
// stored (src/services/webp.js). Each file is replaced under the same key, so every page, event
// and article that points at it keeps working; only its type, size and dimensions change.
//
//   node scripts/convertMediaToWebp.js           dry run: lists what would change, writes nothing
//   node scripts/convertMediaToWebp.js --apply   converts and records the new details
//
// Uses MONGODB_URI and the AWS variables from .env. Safe to run twice: a file already stored as
// WebP is skipped, and so is a photo that WebP would not make smaller. Before a file is replaced
// its original is kept in the same private bucket under originals/<key> (never served: the
// file route only serves keys in the media library), so any picture can be put back.
require('dotenv').config({ quiet: true });

const { GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { connectDb } = require('../src/config/db');
const { getS3 } = require('../src/config/s3');
const Media = require('../src/models/Media');
const { toWebp } = require('../src/services/webp');

const APPLY = process.argv.includes('--apply');
const PHOTOS = ['image/jpeg', 'image/png', 'image/avif', 'image/webp'];
const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;

async function main() {
  const s3 = getS3();
  if (!s3) throw new Error('The AWS variables are not set');
  await connectDb();

  const items = await Media.find({ mimeType: { $in: PHOTOS } }).sort({ createdAt: 1 });
  let before = 0;
  let after = 0;
  let changed = 0;
  for (const media of items) {
    const object = await s3.client.send(
      new GetObjectCommand({ Bucket: s3.bucket, Key: media.key }),
    );
    const body = Buffer.from(await object.Body.transformToByteArray());
    const webp = await toWebp(body, object.ContentType || media.mimeType);
    // Not a photo, already WebP and no larger than needed, or not smaller as WebP.
    if (!webp || webp.body === body || webp.body.length >= body.length) continue;
    before += body.length;
    after += webp.body.length;
    changed += 1;
    console.log(
      `${media.key}: ${media.mimeType} ${kb(body.length)} -> image/webp ${kb(webp.body.length)} ` +
        `(${webp.width}x${webp.height})`,
    );
    if (!APPLY) continue;
    await s3.client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: `originals/${media.key}`,
        ContentType: object.ContentType || media.mimeType,
        Body: body,
      }),
    );
    await s3.client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: media.key,
        ContentType: 'image/webp',
        Body: webp.body,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    media.mimeType = 'image/webp';
    media.size = webp.body.length;
    media.width = webp.width;
    media.height = webp.height;
    await media.save();
  }
  console.log(
    `${changed} of ${items.length} photos ${APPLY ? 'converted' : 'would be converted'}: ` +
      `${kb(before)} -> ${kb(after)}.${APPLY ? '' : ' Run again with --apply to write.'}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
