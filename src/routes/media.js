const express = require('express');

const { Router } = express;
const crypto = require('node:crypto');
const path = require('node:path');
const { PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const Media = require('../models/Media');
const { getS3, fileUrl } = require('../config/s3');
const { requireStaff, allow } = require('../middleware/auth');
const { validate, validateIdParam, optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { slugify } = require('../services/slugify');
const { toWebp, webpName } = require('../services/webp');
const {
  ADMIN_PAGE_SIZE,
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_IMAGE_BYTES,
  MAX_FILE_BYTES,
  DEFAULT_MEDIA_FOLDER,
} = require('../config/constants');

const router = Router();
// Every editing screen picks and uploads pictures, so any staff member can list and add media.
// Changing or deleting library entries needs the media permission.
router.use(requireStaff);
router.param('id', validateIdParam);

const MB = 1024 * 1024;

const fileFields = {
  mimeType: z.enum(ALLOWED_UPLOAD_MIME_TYPES, { error: 'This file type is not allowed' }),
  size: z.number().int().positive(),
  folder: optionalText,
};

const createSchema = z.object({
  key: z.string().trim().min(1),
  url: z.string().trim().min(1),
  alt: optionalText,
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  ...fileFields,
});

const updateSchema = z.object({ alt: optionalText, folder: optionalText });

// Images are capped at 5 MB, other files (PDF, video) at the general limit.
function assertSize(mimeType, size) {
  const isImage = mimeType.startsWith('image/');
  const max = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (size > max) {
    throw createError(400, `${isImage ? 'Images' : 'Files'} must be ${max / MB} MB or smaller`);
  }
}

const cleanFolder = (folder) =>
  String(folder || DEFAULT_MEDIA_FOLDER)
    .split('/')
    .map(slugify)
    .filter(Boolean)
    .join('/') || DEFAULT_MEDIA_FOLDER;

function buildKey(folder, filename) {
  const ext = path
    .extname(filename)
    .toLowerCase()
    .replace(/[^.a-z0-9]/g, '');
  const base = slugify(path.basename(filename, path.extname(filename))) || 'file';
  return `${folder}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${ext}`;
}

async function load(id) {
  const media = await Media.findById(id);
  if (!media) throw createError(404, 'media not found');
  return media;
}

// Step 1: the browser sends the file to this API, which stores it in the (private) bucket.
// The browser never talks to S3, so the bucket needs no CORS rule and no public access.
// Body: the file itself, with its type as Content-Type. Query: filename, folder.
router.post(
  '/upload',
  express.raw({ type: () => true, limit: MAX_FILE_BYTES }),
  async (req, res) => {
    const mimeType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const filename = String(req.query.filename || '').trim();
    if (!filename) throw createError(400, 'The file name is missing');
    if (!ALLOWED_UPLOAD_MIME_TYPES.includes(mimeType)) {
      throw createError(400, 'This file type is not allowed');
    }
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!body.length) throw createError(400, 'The file is empty');
    assertSize(mimeType, body.length);
    const s3 = getS3();
    if (!s3) throw createError(503, 'Media storage is not configured');

    // Photos are stored as WebP (services/webp.js); the reply says what was stored.
    let stored = { body, mimeType, filename };
    if (mimeType.startsWith('image/')) {
      let webp;
      try {
        webp = await toWebp(body, mimeType);
      } catch {
        throw createError(400, 'This image could not be read');
      }
      if (webp) {
        stored = { ...webp, mimeType: 'image/webp', filename: webpName(filename) };
      }
    }

    const key = buildKey(cleanFolder(req.query.folder), stored.filename);
    await s3.client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: key,
        ContentType: stored.mimeType,
        Body: stored.body,
        // Every upload gets a key of its own and is never changed, so it may be kept for a year.
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    const base = `${req.protocol}://${req.get('host')}`;
    res.json({
      key,
      url: fileUrl(base, key),
      size: stored.body.length,
      mimeType: stored.mimeType,
      width: stored.width ?? null,
      height: stored.height ?? null,
    });
  },
);

// Step 2: after the upload succeeded, record the Media document.
router.post('/', validate(createSchema), async (req, res) => {
  assertSize(req.body.mimeType, req.body.size);
  const media = await Media.create({
    ...req.body,
    folder: cleanFolder(req.body.folder),
    uploadedBy: req.user._id,
  });
  res.status(201).json({ media: serialize(media) });
});

router.get('/', async (req, res) => {
  const paging = parsePaging(req.query, ADMIN_PAGE_SIZE);
  const filter = searchFilter(req.query.search, ['key', 'alt']) || {};
  if (req.query.folder) filter.folder = cleanFolder(req.query.folder);
  if (req.query.type === 'image') filter.mimeType = /^image\//;
  if (req.query.type === 'file') filter.mimeType = { $not: /^image\// };

  const [items, total, folders] = await Promise.all([
    Media.find(filter).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit),
    Media.countDocuments(filter),
    Media.distinct('folder'),
  ]);
  res.json({ ...paged(serialize(items), total, paging), folders: folders.sort() });
});

router.get('/:id', async (req, res) => {
  res.json({ media: serialize(await load(req.params.id)) });
});

router.put('/:id', allow('media'), validate(updateSchema), async (req, res) => {
  const media = await load(req.params.id);
  if (req.body.alt !== undefined) media.alt = req.body.alt;
  if (req.body.folder !== undefined) media.folder = cleanFolder(req.body.folder);
  await media.save();
  res.json({ media: serialize(media) });
});

router.delete('/:id', allow('media'), async (req, res) => {
  const media = await load(req.params.id);
  const s3 = getS3();
  if (s3) {
    try {
      await s3.client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: media.key }));
    } catch (err) {
      // The library entry is still removed; an orphaned object can be cleaned up in S3.
      console.error('S3 delete failed:', err.message);
    }
  }
  await media.deleteOne();
  res.json({ ok: true });
});

module.exports = router;
