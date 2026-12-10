const { S3Client } = require('@aws-sdk/client-s3');

let client = null;
// Tests replace the client so no request reaches AWS.
let testClient = null;

function s3Config() {
  const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION, AWS_S3_BUCKET } = process.env;
  if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY || !AWS_REGION || !AWS_S3_BUCKET) return null;
  return {
    accessKeyId: AWS_ACCESS_KEY_ID,
    secretAccessKey: AWS_SECRET_ACCESS_KEY,
    region: AWS_REGION,
    bucket: AWS_S3_BUCKET,
  };
}

// Returns { client, bucket, region } or null when the AWS variables are not set.
function getS3() {
  const config = s3Config();
  if (!config) return null;
  if (testClient) return { client: testClient, bucket: config.bucket, region: config.region };
  if (!client) {
    client = new S3Client({
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  }
  return { client, bucket: config.bucket, region: config.region };
}

function setS3Client(fake) {
  testClient = fake;
}

// The bucket is private: every file is served through this API (routes/mediaFiles.js), which
// hands the browser a short lived presigned link. `base` is this API's own address.
function fileUrl(base, key) {
  const path = key.split('/').map(encodeURIComponent).join('/');
  return `${base.replace(/\/+$/, '')}/api/media/file/${path}`;
}

module.exports = { getS3, setS3Client, fileUrl };
