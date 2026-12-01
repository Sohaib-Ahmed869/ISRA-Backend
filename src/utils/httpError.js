class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function createError(status, message) {
  return new HttpError(status, message);
}

module.exports = { HttpError, createError };
