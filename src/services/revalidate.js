const {
  REVALIDATE_ENDPOINT,
  REVALIDATE_TIMEOUT_MS,
  REVALIDATE_TAGS,
} = require('../config/constants');

const pageTag = (fullPath) => `page:${fullPath}`;

// Tells the frontend which cache tags and paths to regenerate.
// A no-op when REVALIDATE_SECRET or FRONTEND_URL is unset. Failures are logged, never thrown.
async function revalidate({ tags = [], paths = [] } = {}) {
  const secret = process.env.REVALIDATE_SECRET;
  const frontendUrl = process.env.FRONTEND_URL;
  const body = {
    tags: [...new Set(tags.filter(Boolean))],
    paths: [...new Set(paths.filter(Boolean))],
  };
  if (!secret || !frontendUrl) return { skipped: true };
  if (!body.tags.length && !body.paths.length) return { skipped: true };

  try {
    const res = await fetch(`${frontendUrl.replace(/\/+$/, '')}${REVALIDATE_ENDPOINT}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-revalidate-secret': secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REVALIDATE_TIMEOUT_MS),
    });
    if (!res.ok) console.error(`Revalidate failed with status ${res.status}`);
    return { ok: res.ok };
  } catch (err) {
    console.error('Revalidate failed:', err.message);
    return { ok: false };
  }
}

// Revalidate one or more pages: their own tags and paths plus the shared "pages" tag.
function revalidatePages(fullPaths, extraTags = []) {
  const paths = [].concat(fullPaths).filter(Boolean);
  return revalidate({
    tags: [...paths.map(pageTag), REVALIDATE_TAGS.pages, ...extraTags],
    paths,
  });
}

module.exports = { revalidate, revalidatePages, pageTag, TAGS: REVALIDATE_TAGS };
