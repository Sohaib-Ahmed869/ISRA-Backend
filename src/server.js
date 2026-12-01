require('dotenv').config({ quiet: true });

const app = require('./app');
const { connectDb } = require('./config/db');
const { DEFAULT_PORT } = require('./config/constants');

const port = process.env.PORT || DEFAULT_PORT;

async function start() {
  try {
    await connectDb();
    console.log('MongoDB connected');
  } catch (err) {
    // Keep serving /health so the deploy stays observable; it reports the db state.
    console.error('MongoDB connection failed:', err.message);
  }
  app.listen(port, () => console.log(`ISRA API listening on port ${port}`));
}

start();
