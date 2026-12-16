const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { LOCAL_FRONTEND_URL } = require('./config/constants');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const healthRouter = require('./routes/health');
const webhooksRouter = require('./routes/webhooks');
const authRouter = require('./routes/auth');
const donorRouter = require('./routes/donor');
const usersRouter = require('./routes/users');
const rolesRouter = require('./routes/roles');
const pagesRouter = require('./routes/pages');
const events = require('./routes/events');
const eventCategories = require('./routes/eventCategories');
const articles = require('./routes/articles');
const courses = require('./routes/courses');
const people = require('./routes/people');
const mediaRouter = require('./routes/media');
const mediaFilesRouter = require('./routes/mediaFiles');
const navigation = require('./routes/navigation');
const settings = require('./routes/settings');
const forms = require('./routes/forms');
const funds = require('./routes/funds');
const donations = require('./routes/donations');
const adminDonors = require('./routes/adminDonors');
const adminMonthly = require('./routes/adminMonthly');
const redirects = require('./routes/redirects');
const searchRouter = require('./routes/search');
const sitemapRouter = require('./routes/sitemap');
const analytics = require('./routes/analytics');

const app = express();

app.set('trust proxy', 1);
app.use(helmet());
app.use(
  cors({
    // A browser's Origin never ends in '/', so a FRONTEND_URL saved with one must not block it.
    origin: (process.env.FRONTEND_URL || LOCAL_FRONTEND_URL).replace(/\/+$/, ''),
    allowedHeaders: ['Authorization', 'Content-Type'],
  }),
);

// Stripe needs the raw body for its signature check, so this router (which applies
// express.raw() itself) is mounted before express.json().
app.use('/api/webhooks', webhooksRouter);

app.use(express.json({ limit: '2mb' }));

app.use('/health', healthRouter);
app.use('/api/health', healthRouter);

// Public and mixed routers
app.use('/api/auth', authRouter);
app.use('/api/donor', donorRouter);
app.use('/api/pages', pagesRouter);
app.use('/api/events', events.publicRouter);
app.use('/api/event-categories', eventCategories.publicRouter);
app.use('/api/articles', articles.publicRouter);
app.use('/api/courses', courses.publicRouter);
app.use('/api/people', people.publicRouter);
// Public file addresses first: the media router below is editor only.
app.use('/api/media/file', mediaFilesRouter);
app.use('/api/media', mediaRouter);
app.use('/api/navigation', navigation.publicRouter);
app.use('/api/settings', settings.publicRouter);
app.use('/api/forms', forms.publicRouter);
app.use('/api/funds', funds.publicRouter);
app.use('/api/donations', donations.publicRouter);
app.use('/api/redirects', redirects.publicRouter);
app.use('/api/search', searchRouter);
app.use('/api/sitemap', sitemapRouter);
app.use('/api/track', analytics.publicRouter);

// Admin routers (JWT)
app.use('/api/admin/users', usersRouter);
app.use('/api/admin/roles', rolesRouter);
app.use('/api/admin/events', events.adminRouter);
app.use('/api/admin/event-categories', eventCategories.adminRouter);
app.use('/api/admin/articles', articles.adminRouter);
app.use('/api/admin/courses', courses.adminRouter);
app.use('/api/admin/people', people.adminRouter);
app.use('/api/admin/navigation', navigation.adminRouter);
app.use('/api/admin/settings', settings.adminRouter);
app.use('/api/admin/forms', forms.adminRouter);
app.use('/api/admin/submissions', forms.submissionsRouter);
app.use('/api/admin/funds', funds.adminRouter);
app.use('/api/admin/donations', donations.adminRouter);
app.use('/api/admin/donors', adminDonors);
app.use('/api/admin/monthly', adminMonthly);
app.use('/api/admin/redirects', redirects.adminRouter);
app.use('/api/admin/analytics', analytics.adminRouter);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
