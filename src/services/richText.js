const sanitizeHtml = require('sanitize-html');

// Rich text written in the CMS (course sections and answers) is shown on the website as HTML,
// so only what the editor can produce is kept: headings, paragraphs, lists, tables, quotes,
// links and pictures. Scripts, styles and event handlers never reach a page.
const OPTIONS = {
  allowedTags: [
    'h2',
    'h3',
    'h4',
    'p',
    'br',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'a',
    'ul',
    'ol',
    'li',
    'blockquote',
    'hr',
    'img',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height'],
    th: ['colspan', 'rowspan'],
    td: ['colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowProtocolRelative: false,
  transformTags: {
    // A link that opens a new tab never gives that page a handle on this one.
    a: (tagName, attribs) => ({
      tagName,
      attribs: attribs.target === '_blank' ? { ...attribs, rel: 'noopener noreferrer' } : attribs,
    }),
  },
};

const cleanHtml = (html) => sanitizeHtml(String(html ?? ''), OPTIONS).trim();

module.exports = { cleanHtml };
