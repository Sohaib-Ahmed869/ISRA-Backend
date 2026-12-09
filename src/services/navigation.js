const Page = require('../models/Page');

// The site path a menu link points to, or '' for an outside link, an email or a bare anchor.
function linkPath(url) {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '';
  const path = url.split('#')[0].split('?')[0].replace(/\/+$/, '');
  return path || '/';
}

/** The full paths of CMS pages that are not published (hidden from the site). */
async function hiddenPagePaths() {
  const pages = await Page.find({ status: { $ne: 'published' } })
    .select('fullPath')
    .lean();
  return new Set(pages.map((page) => page.fullPath));
}

// A menu without the links to hidden pages. A link to a hidden page goes, with everything
// under it; a heading whose own link is hidden stays while it still has links under it (a
// mega menu column, a top menu), and a promo button to a hidden page is dropped.
function withoutHidden(items, hidden) {
  const out = [];
  for (const item of items ?? []) {
    const children = withoutHidden(item.children, hidden);
    const ownHidden = hidden.has(linkPath(item.url));
    if (ownHidden && !children.length) continue;
    const cta = item.cta && hidden.has(linkPath(item.cta.url)) ? { label: '', url: '' } : item.cta;
    out.push({ ...item, children, cta });
  }
  return out;
}

module.exports = { hiddenPagePaths, withoutHidden, linkPath };
