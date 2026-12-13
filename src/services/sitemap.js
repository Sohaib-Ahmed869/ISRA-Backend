const Page = require('../models/Page');
const Event = require('../models/Event');
const Article = require('../models/Article');
const Course = require('../models/Course');
const { PUBLIC_PATHS } = require('../config/constants');

function articlePath(article) {
  return article.type === 'article'
    ? PUBLIC_PATHS.article(article.slug)
    : PUBLIC_PATHS.publication(article.slug);
}

// Articles are public once publishedAt is set and not in the future.
function publishedArticleFilter() {
  return { publishedAt: { $ne: null, $lte: new Date() } };
}

// Every public URL with its last change date. Records marked noindex are left out.
async function buildSitemap() {
  const indexable = { 'seo.noindex': { $ne: true } };
  const [pages, events, articles, courses] = await Promise.all([
    Page.find({ status: 'published', ...indexable })
      .select('fullPath updatedAt')
      .sort({ fullPath: 1 })
      .lean(),
    Event.find({ status: 'published', ...indexable })
      .select('slug updatedAt')
      .sort({ startAt: -1 })
      .lean(),
    Article.find({ ...publishedArticleFilter(), ...indexable })
      .select('slug type updatedAt')
      .sort({ publishedAt: -1 })
      .lean(),
    Course.find({ status: 'published', pagePath: { $ne: '' } })
      .select('pagePath updatedAt')
      .sort({ order: 1 })
      .lean(),
  ]);
  // A course page drawn from its record (lib/recordPage.tsx) may share its address with a CMS
  // page made before courses had pages of their own: listed once.
  const pagePaths = new Set(pages.map((page) => page.fullPath));

  return [
    ...pages.map((page) => ({ path: page.fullPath, updatedAt: page.updatedAt })),
    ...events.map((event) => ({
      path: PUBLIC_PATHS.event(event.slug),
      updatedAt: event.updatedAt,
    })),
    ...articles.map((article) => ({ path: articlePath(article), updatedAt: article.updatedAt })),
    ...courses
      .filter((course) => !pagePaths.has(course.pagePath))
      .map((course) => ({ path: course.pagePath, updatedAt: course.updatedAt })),
  ];
}

module.exports = { buildSitemap, articlePath, publishedArticleFilter };
