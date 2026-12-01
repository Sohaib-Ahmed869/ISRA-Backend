const mongoose = require('mongoose');

const STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];

async function connectDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set');
  }
  await mongoose.connect(uri);
}

function dbState() {
  return STATES[mongoose.connection.readyState] || 'unknown';
}

module.exports = { connectDb, dbState };
