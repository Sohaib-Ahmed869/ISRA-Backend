const { Router } = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const Media = require('../models/Media');
const { getS3, publicUrl } = require('../config/s3');
const { requireEditor } = require('../middleware/auth');
const { validate, validateIdParam, optionalText, z } = require('../middleware/validate');
const { serialize } = require('../utils/serialize');
const { parsePaging, paged, searchFilter } = require('../utils/paginate');
const { createError } = require('../utils/httpError');
const { slugify } = require('../services/slugify');
const {
  ADMIN_PAGE_SIZE,
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_IMAGE_BYTES,
  MAX_FILE_BYTES,
  PRESIGN_EXPIRES_SECONDS,
  DEFAULT_MEDIA_FOLDER,
} = require('../config/constants');

const router = Router();
router.use(requireEditor);
router.param('id', validateIdParam);

const MB = 1024 * 1024;

const fileFields = {
  mimeType: z.enum(ALLOWED_UPLOAD_MIME_TYPES, { error: 'This file type is not allowed' }),
  size: z.number().int().positive(),
  folder: optionalText,
};

const presignSchema = z.object({ filename: z.string().trim().min(1), ...fileFields });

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

// Step 1: the browser asks for a presigned PUT url, then uploads straight to S3.
router.post('/presign', validate(presignSchema), async (req, res) => {
  const { filename, mimeType, size } = req.body;
  assertSize(mimeType, size);
  const s3 = getS3();
  if (!s3) throw createError(503, 'Media storage is not configured');

  const key = buildKey(cleanFolder(req.body.folder), filename);
  const command = new PutObjectCommand({ Bucket: s3.bucket, Key: key, ContentType: mimeType });
  const uploadUrl = await getSignedUrl(s3.client, command, {
    expiresIn: PRESIGN_EXPIRES_SECONDS,
  });
  res.json({ uploadUrl, key, url: publicUrl(s3, key) });
});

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

router.put('/:id', validate(updateSchema), async (req, res) => {
  const media = await load(req.params.id);
  if (req.body.alt !== undefined) media.alt = req.body.alt;
  if (req.body.folder !== undefined) media.folder = cleanFolder(req.body.folder);
  await media.save();
  res.json({ media: serialize(media) });
});

router.delete('/:id', async (req, res) => {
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
