const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { LOCAL_FRONTEND_URL } = require('./config/constants');
const healthRouter = require('./routes/health');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();

app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || LOCAL_FRONTEND_URL }));

// The Stripe webhook route (day 6) must be mounted here, before express.json(), with express.raw().
app.use(express.json({ limit: '2mb' }));

app.use('/health', healthRouter);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
