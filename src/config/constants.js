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
  // CMS access. Each permission opens one area of the CMS (one or more sidebar tabs). A role is
  // a list of permissions; the super admin ('admin') has them all and is the only role that can
  // manage users and roles. Built-in roles live here; custom roles are Role documents.
  SUPER_ADMIN_ROLE: 'admin',
  PERMISSIONS: [
    'pages',
    'events',
    'articles',
    'courses',
    'people',
    'media',
    'forms',
    'donations',
    'donors',
    'funds',
    'navigation',
    'settings',
    'analytics',
  ],
  BUILT_IN_ROLES: [
    {
      key: 'admin',
      name: 'Super admin',
      description: 'Everything, including CMS users and roles.',
      permissions: 'all',
    },
    {
      key: 'content-manager',
      name: 'Content manager',
      description: 'Pages, records, media, forms and the menus.',
      permissions: [
        'pages',
        'events',
        'articles',
        'courses',
        'people',
        'media',
        'forms',
        'navigation',
      ],
    },
    {
      key: 'moderator',
      name: 'Moderator',
      description: 'Events, forms and their submissions.',
      permissions: ['events', 'forms', 'media'],
    },
    {
      key: 'finance-manager',
      name: 'Finance manager',
      description: 'Donations, monthly gifts, donors and funds.',
      permissions: ['donations', 'donors', 'funds'],
    },
  ],
  // Roles from before custom roles, read as the role that replaced them.
  LEGACY_ROLES: { editor: 'content-manager' },

  // Donor accounts (a separate collection from staff users)
  DONOR_JWT_EXPIRES_IN: '30d',
  DONOR_TOKEN_TYPE: 'donor',
  DONOR_CODE_LENGTH: 6,
  DONOR_CODE_TTL_MS: 15 * 60 * 1000,
  DONOR_CODE_MAX_ATTEMPTS: 5,
  DONOR_CODE_PURPOSES: ['verify', 'reset'],
  DEFAULT_COUNTRY: 'Australia',
  DONOR_PAGE_SIZE: 10,
  DONOR_RECENT_GIFTS: 5,
  // Where Stripe's customer portal (update card) returns to.
  DONOR_MONTHLY_PATH: '/donor/monthly',

  // Dates on receipts, statements and dashboards are Sydney dates.
  TIME_ZONE: 'Australia/Sydney',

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
  // Copies of a draft kept before a restore or a revert replaces it.
  MAX_BACKUPS_PER_PAGE: 10,
  REVISION_KINDS: ['published', 'backup'],
  // Pages that are the layout of every record page of a kind (ISRA-Frontend lib/recordPage.tsx).
  // They cannot be deleted, hidden or moved: every course, event or article page would go with them.
  RECORD_TEMPLATES: {
    '/study/course-detail': 'course',
    '/whats-on/event-detail-variant-2': 'event',
    '/research/article-detail': 'article',
    '/research/publication-detail': 'publication',
  },
  // Block props filled in from CMS records when a page is drawn (resolveData in the frontend).
  // They are left out when telling whether a draft differs from the live page.
  RESOLVED_PROPS: {
    ArticleList: ['articles'],
    CourseFinder: ['courses'],
    CourseRows: ['courses'],
    // groups is read from the layout tree; a real change of card counts changes the tree itself.
    DesignSection: ['forms', 'feeds', 'record', 'groups'],
    Donate: ['funds'],
    EventCalendar: ['events', 'start'],
    EventList: ['events'],
    Faq: ['ld'],
    FeaturedEvent: ['event'],
    FormBlock: ['definition'],
    PeopleGrid: ['people'],
    PublicationList: ['publications'],
  },
  MAX_SEARCH_TEXT_LENGTH: 100000,

  // Records
  RECORD_STATUSES: ['draft', 'published'],
  EVENT_LOCATIONS: ['sydney', 'melbourne', 'online'],
  ARTICLE_TYPES: ['article', 'publication', 'journal'],
  COURSE_KINDS: ['university', 'program'],
  COURSE_STATUSES: ['published', 'draft'],
  // The designs a part of a course page section can take, each drawn once in the Figma course
  // template (Study > Course detail): text, a ticked feature list, the subject table, the key
  // dates table, questions that open, numbered steps, people, grey cards, a quote, the dark
  // picture card with a button, and a row of buttons.
  COURSE_PART_DESIGNS: [
    'text',
    'features',
    'table',
    'dates',
    'accordion',
    'steps',
    'people',
    'cards',
    'quote',
    'card',
    'buttons',
  ],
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
  // How long the presigned link to view a file lasts (routes/mediaFiles.js). The browser and
  // Next.js cache the file itself for less than that.
  FILE_LINK_EXPIRES_SECONDS: 3600,
  FILE_LINK_CACHE_SECONDS: 3000,
  DEFAULT_MEDIA_FOLDER: 'uploads',

  // Donations
  CURRENCY: 'aud',
  DONATION_FREQUENCIES: ['one_off', 'monthly'],
  DONATION_STATUSES: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
  // Monthly gifts only; empty for one off gifts. Set to active when the first payment succeeds.
  SUBSCRIPTION_STATUSES: ['active', 'paused', 'past_due', 'cancelled'],
  // Who cancelled a monthly gift.
  CANCELLED_BY: ['donor', 'staff', 'stripe'],
  DASHBOARD_MONTHS: 12,
  DASHBOARD_LATEST: 10,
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
    // The site's own engagement tracker: page views and clicks from one browser.
    track: { windowMs: 60 * 1000, limit: 120 },
    // Donor accounts. Login counts failed attempts only, like the staff login.
    donorRegister: { windowMs: 60 * 60 * 1000, limit: 10 },
    donorLogin: { windowMs: 15 * 60 * 1000, limit: 20 },
    donorVerify: { windowMs: 15 * 60 * 1000, limit: 20 },
    donorResendCode: { windowMs: 15 * 60 * 1000, limit: 5 },
    donorForgotPassword: { windowMs: 15 * 60 * 1000, limit: 5 },
    donorResetPassword: { windowMs: 15 * 60 * 1000, limit: 20 },
  },

  // Engagement tracker (routes/analytics.js). No cookies: a visitor is a hash of the address,
  // the browser and the Sydney day, so the same person counts once a day. Raw events expire
  // after about 13 months.
  ANALYTICS_EVENT_TYPES: ['pageview', 'cta', 'download', 'outbound'],
  ANALYTICS_DEVICES: ['mobile', 'tablet', 'desktop'],
  ANALYTICS_RETENTION_DAYS: 400,
  ANALYTICS_TOP: 10,
  // Never tracked: the CMS, the donor portal, editor previews and the API.
  ANALYTICS_SKIP_PATHS: /^\/(admin|donor|cms-preview|api)(\/|$)/,
  ANALYTICS_BOT_AGENTS:
    /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|curl|wget|python|axios|node-fetch|httpclient/i,
  // Pages that count as the donate page in the giving funnel.
  ANALYTICS_DONATE_PATH: /(^|\/)donate($|[/-])/,
  // What a form's submissions count as on the analytics dashboard. A form with no group of its
  // own uses FORM_GROUP_DEFAULTS by key, and any other form counts as a general enquiry.
  FORM_GROUPS: [
    'study',
    'program',
    'school',
    'event',
    'giving',
    'volunteer',
    'newsletter',
    'general',
  ],
  FORM_GROUP_DEFAULTS: {
    'find-a-course': 'study',
    'undergraduate-courses': 'study',
    'community-programs': 'program',
    'new-to-islam-support': 'program',
    'community-talks': 'program',
    'book-a-community-talk': 'program',
    'society-and-culture': 'school',
    'student-workshops': 'school',
    'speaker-requests': 'school',
    'teacher-in-service': 'school',
    'islamic-education-services': 'school',
    'school-services-enquiry': 'school',
    'event-detail': 'event',
    'event-detail-variant-2': 'event',
    pledge: 'giving',
    'make-a-pledge': 'giving',
    'sponsor-a-program': 'giving',
    volunteer: 'volunteer',
    'isra-childrens-library': 'volunteer',
    newsletter: 'newsletter',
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
  // Readiness check (/health/ready): how long the database ping may take.
  HEALTH_DB_PING_TIMEOUT_MS: 2000,
  // Calcite Watch (the team's uptime monitor): payment results, never donor details.
  CALCITE_WATCH_EVENT_URL: 'https://calcite-watch.calcite-watch.workers.dev/event',
  CALCITE_WATCH_PROJECT: 'isra',
  CALCITE_WATCH_TIMEOUT_MS: 3000,

  // Search
  SEARCH_MIN_LENGTH: 2,
  SEARCH_PER_TYPE: 25,
  SEARCH_SUMMARY_LENGTH: 180,

  // Site defaults (editable later in Site Settings)
  DEFAULT_EMAIL_FROM_NAME: 'ISRA Academy',
  SITE_NAME: 'ISRA Academy',
  BRAND_COLOR: '#C22032',
};
