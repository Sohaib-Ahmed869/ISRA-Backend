const Redirect = require('../models/Redirect');

// "about/" -> "/about". The home page stays "/".
function normalizePath(path) {
  let out = String(path || '').trim();
  if (!out.startsWith('/')) out = `/${out}`;
  out = out.replace(/\/{2,}/g, '/');
  if (out.length > 1) out = out.replace(/\/+$/, '');
  return out || '/';
}

// Records a 301 from a path a published page used to live at.
// Keeps the list free of chains (a -> b -> c) and loops (a -> b while b -> a).
async function addPathRedirect(fromPath, toPath) {
  const from = normalizePath(fromPath);
  const to = normalizePath(toPath);
  if (from === to) return null;

  // A page lives at `to` now, so nothing may redirect away from it.
  await Redirect.deleteMany({ from: to });
  // Anything that pointed at the old path should go straight to the new one.
  await Redirect.updateMany({ to: from }, { $set: { to } });

  return Redirect.findOneAndUpdate(
    { from },
    { $set: { to, statusCode: 301 }, $setOnInsert: { hits: 0 } },
    { upsert: true, returnDocument: 'after' },
  );
}

module.exports = { normalizePath, addPathRedirect };
