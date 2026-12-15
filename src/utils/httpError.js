class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    // Extra fields sent beside `error` (for example who changed a page first on a 409).
    if (details) this.details = details;
  }
}

function createError(status, message, details) {
  return new HttpError(status, message, details);
}

module.exports = { HttpError, createError };
