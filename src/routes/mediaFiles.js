const { Router } = require('express');
const { GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const Media = require('../models/Media');
const { getS3 } = require('../config/s3');
const { createError } = require('../utils/httpError');
const { FILE_LINK_EXPIRES_SECONDS, FILE_LINK_CACHE_SECONDS } = require('../config/constants');

// Public: /api/media/file/<key>, the permanent address of a file in the media library.
// The bucket is private, so this answers with a redirect to a short lived presigned link.
// Only files recorded in the media library are served: the bucket may hold other files that
// must never be reachable through this API.
const router = Router();

router.get('/*key', async (req, res) => {
  const key = [].concat(req.params.key).join('/');
  const s3 = getS3();
  if (!s3) throw createError(503, 'Media storage is not configured');
  if (!(await Media.exists({ key }))) throw createError(404, 'File not found');

  const link = await getSignedUrl(
    s3.client,
    new GetObjectCommand({ Bucket: s3.bucket, Key: key }),
    { expiresIn: FILE_LINK_EXPIRES_SECONDS },
  );
  // Cached for less time than the link lasts, so a cached redirect never points at a dead link.
  res.set('Cache-Control', `public, max-age=${FILE_LINK_CACHE_SECONDS}`);
  // Pages on the website (another origin) show these files.
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.redirect(302, link);
});

module.exports = router;
