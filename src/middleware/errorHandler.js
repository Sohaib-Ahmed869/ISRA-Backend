// Single error handler: every error leaves the API as { error } with the right status code, plus
// the details a deliberate HttpError carries.
function notFound(req, res) {
  res.status(404).json({ error: 'Not found' });
}

function zodMessage(err) {
  const issue = err.issues[0];
  const path = issue.path.join('.');
  return path ? `${path}: ${issue.message}` : issue.message;
}

function normalise(err) {
  if (err.name === 'ZodError' && Array.isArray(err.issues)) {
    return { status: 400, message: zodMessage(err) };
  }
  if (err.name === 'ValidationError' && err.errors) {
    const first = Object.values(err.errors)[0];
    return { status: 400, message: first ? first.message : 'Validation failed' };
  }
  if (err.name === 'CastError') {
    return { status: 400, message: `Invalid value for ${err.path}` };
  }
  if (err.code === 11000) {
    const field = Object.keys(err.keyPattern || err.keyValue || {})[0] || 'value';
    return { status: 409, message: `That ${field} is already in use` };
  }
  if (err.type === 'entity.parse.failed') {
    return { status: 400, message: 'Invalid JSON body' };
  }
  if (err.type === 'entity.too.large') {
    return { status: 413, message: 'Request body is too large' };
  }
  return { status: err.status || err.statusCode || 500, message: err.message };
}

function errorHandler(err, req, res, _next) {
  const { status, message } = normalise(err);
  if (status >= 500 && err.name !== 'HttpError') {
    console.error(`${req.method} ${req.originalUrl} failed:`, err.message);
  }
  // Deliberate 5xx errors (for example 503 when a service is not configured) keep their message.
  const safe = status < 500 || err.name === 'HttpError';
  const details = err.name === 'HttpError' && err.details ? err.details : {};
  res.status(status).json({ ...details, error: safe ? message : 'Something went wrong' });
}

module.exports = { notFound, errorHandler };
