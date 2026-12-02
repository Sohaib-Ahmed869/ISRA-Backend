// Non secret settings live here or in CMS Site Settings, never in .env.
const MB = 1024 * 1024;

module.exports = {
  DEFAULT_PORT: 4000,
  // Public resolvers used only when the machine's own DNS cannot do SRV lookups (see db.js).
  FALLBACK_DNS_SERVERS: ['8.8.8.8', '1.1.1.1'],
  LOCAL_FRONTEND_URL: 'http://localhost:3000',

  // Auth
  JWT_EXPIRES_IN: '7d',
  BCRYPT_ROUNDS: 12,
  MIN_PASSWORD_LENGTH: 8,
  ROLES: ['admin', 'editor'],

  // Pagination
  PUBLIC_PAGE_SIZE: 12,
  ADMIN_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,

  // Pages
  PAGE_AREAS: [
    'global',
    'study',
    'community-programs',
    'community',
    'for-schools',
    'whats-on',
    'research',
    'about',
    'support',
  ],
  PAGE_STATUSES: ['draft', 'published'],
  HEADER_STYLES: ['transparent', 'solid'],
  HOME_SLUG: 'home',
  MAX_REVISIONS_PER_PAGE: 20,
  MAX_SEARCH_TEXT_LENGTH: 100000,

  // Records
  RECORD_STATUSES: ['draft', 'published'],
  EVENT_LOCATIONS: ['sydney', 'melbourne', 'online'],
  ARTICLE_TYPES: ['article', 'publication', 'journal'],
  COURSE_KINDS: ['university', 'program'],
  PERSON_GROUPS: ['research', 'board', 'staff'],
  NAVIGATION_KEYS: ['header', 'footer', 'bottomBar'],
  NAVIGATION_MAX_DEPTH: 4,
  FORM_FIELD_TYPES: ['text', 'email', 'phone', 'select', 'checkbox', 'textarea', 'date'],
  FORM_FIELD_WIDTHS: ['full', 'half'],
  EMAIL_STATUSES: ['pending', 'sent', 'failed', 'skipped'],
  REDIRECT_STATUS_CODES: [301, 302],

  // Public paths on the frontend
  PUBLIC_PATHS: {
    event: (slug) => `/events/${slug}`,
    article: (slug) => `/research/articles/${slug}`,
    publication: (slug) => `/research/publications/${slug}`,
  },

  // Uploads
  MAX_IMAGE_BYTES: 5 * MB,
  MAX_FILE_BYTES: 25 * MB,
  ALLOWED_UPLOAD_MIME_TYPES: [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/avif',
    'image/gif',
    'image/svg+xml',
    'application/pdf',
    'video/mp4',
    'video/webm',
  ],
  PRESIGN_EXPIRES_SECONDS: 300,
  DEFAULT_MEDIA_FOLDER: 'uploads',

  // Donations
  CURRENCY: 'aud',
  DONATION_FREQUENCIES: ['one_off', 'monthly'],
  DONATION_STATUSES: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
  DONATION_MIN_CENTS: 100,
  DONATION_MAX_CENTS: 100000000,
  RECEIPT_PREFIX: 'ISRA',
  DONATE_SUCCESS_PATH: '/donate/thank-you',
  DONATE_CANCEL_PATH: '/support/donate',
  STRIPE_TEST_KEY_PREFIX: 'sk_test_',

  // Rate limits
  RATE_LIMITS: {
    login: { windowMs: 15 * 60 * 1000, limit: 20 },
    formSubmit: { windowMs: 10 * 60 * 1000, limit: 20 },
    donationCheckout: { windowMs: 10 * 60 * 1000, limit: 20 },
  },

  // Integrations
  RECAPTCHA_VERIFY_URL: 'https://www.google.com/recaptcha/api/siteverify',
  REVALIDATE_ENDPOINT: '/api/revalidate',
  REVALIDATE_TIMEOUT_MS: 5000,
  REVALIDATE_TAGS: {
    pages: 'pages',
    events: 'events',
    articles: 'articles',
    courses: 'courses',
    people: 'people',
    navigation: 'navigation',
    settings: 'settings',
    redirects: 'redirects',
    funds: 'funds',
    forms: 'forms',
  },

  // Search
  SEARCH_MIN_LENGTH: 2,
  SEARCH_PER_TYPE: 25,
  SEARCH_SUMMARY_LENGTH: 180,

  // Site defaults (editable later in Site Settings)
  DEFAULT_EMAIL_FROM_NAME: 'ISRA Academy',
  SITE_NAME: 'ISRA Academy',
  BRAND_COLOR: '#C22032',
};
