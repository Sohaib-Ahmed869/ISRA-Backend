// Single error handler: every error leaves the API as { error } with the right status code.
function notFound(req, res) {
  res.status(404).json({ error: 'Not found' });
}

function errorHandler(err, req, res, _next) {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    console.error(`${req.method} ${req.originalUrl} failed:`, err.message);
  }
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
}

module.exports = { notFound, errorHandler };
