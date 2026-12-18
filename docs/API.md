# ISRA API

Base URL: `http://localhost:4000` locally, the Render URL on staging. All bodies are JSON.

## Conventions

- **Auth**: admin endpoints need `Authorization: Bearer <jwt>`. Tokens last 7 days.
  - Each admin endpoint needs one **permission**, named in its heading (for example
    _permission `events`_). Permissions: `pages`, `events`, `articles`, `courses`, `people`,
    `media`, `forms`, `donations`, `donors`, `funds`, `navigation`, `settings`,
    `analytics`.
  - A user has one **role**, which is a list of permissions. Built-in roles: `admin` (Super
    admin: every permission, plus users and roles), `content-manager` (pages, events, articles,
    courses, people, media, forms, navigation), `moderator` (events, forms, media) and
    `finance-manager` (donations, donors, funds). The super admin can add custom roles.
  - The legacy role `editor` is read as `content-manager` (`npm run migrate:roles` rewrites it).
  - Permissions are read from the database on every request, never from the token, so a changed
    role applies at once. _super admin_ means role `admin` only.
  - _donor_ endpoints need a donor token from `/api/donor/login` or `/api/donor/verify`
    (30 days). A donor token gets `401` on every staff route, and a staff token gets `401` on
    every donor route. Tokens never go in a URL.
- **Errors**: always `{ "error": "message" }` with the right status code.
  `400` validation, `401` no or bad token, `403` missing permission, `404` not found, `409`
  conflict (duplicate, page has children, record still in use), `429` rate limited, `503` a
  service is not configured. A few `409`s carry extra fields beside `error` (noted below).
- **Documents**: every document has `id` (string). `_id`, `__v`, `passwordHash` and the donor
  code fields (`codeHash`, `codePurpose`, `codeExpiresAt`, `codeAttempts`) never leave the API.
  Dates are ISO strings. Every document has `createdAt` and `updatedAt`.
- **Lists**: `{ items, total, page, pages }`. Query `?page=` (from 1) and `?limit=` (max 100).
  Default page size is 12 on public lists and 20 on admin lists. Exceptions are noted below.
- **Single resources** are wrapped by name: `{ page }`, `{ event }`, `{ article }`, `{ course }`,
  `{ person }`, `{ media }`, `{ form }`, `{ fund }`, `{ donation }`, `{ redirect }`, `{ user }`,
  `{ navigation }`, `{ settings }`, `{ category }`, `{ submission }`, `{ donor }`.
- **Create** returns `201`, everything else `200`. **Delete** returns `{ "ok": true }`.
- **Update (`PUT`)** takes the same fields as create, all optional; only the fields sent change.
  An object field that is sent (for example `seo`) replaces the whole object.
- **Slugs** are generated server side from the title or name when not sent, lowercased, and made
  unique (`talk`, `talk-2`, ...).
- **Images and files** (`image`, `cover`, `pdf`, `photo`, `logo`, `gallery[]`) are URL strings,
  normally the `url` of a Media record.
- **`seo`** on pages, events and articles:
  `{ metaTitle, metaDescription, canonical, ogImage, noindex }` (strings, `noindex` boolean).
- **Money** is integer cents. Currency is `aud`.
- **Rate limits**: login (20 failed attempts per 15 minutes), form submit and donation checkout
  (20 per 10 minutes each), per IP. Donor accounts, each counted on its own: register (10 per
  hour), login (20 failed per 15 minutes), verify and reset password (20 per 15 minutes), resend
  code and forgot password (5 per 15 minutes).

## Health

For the Calcite Watch uptime monitor. Public, no rate limit, no login, `Cache-Control: no-store`.
Only these exact paths exist; anything else under `/health` is a 404.

- `GET /health` (also `/api/health`) → `200 { "ok": true }`. Liveness: never touches the database.
- `GET /health/ready` (also `/api/health/ready`) → `200 { "status": "ok", "mongo": "ok" }` when
  MongoDB is connected and answers a ping within 2 seconds, otherwise
  `503 { "status": "degraded", "mongo": "fail" | "timeout" | "down" }` (`down`: not connected).

## Auth

### `POST /api/auth/login`

```json
{ "email": "admin@isra.local", "password": "..." }
```

→ `200`

```json
{
  "token": "<jwt>",
  "user": {
    "id": "...",
    "name": "Ada",
    "email": "ada@x.org",
    "role": "admin",
    "roleName": "Super admin",
    "superAdmin": true,
    "permissions": ["pages", "events", "..."]
  }
}
```

The CMS uses `permissions` to show only the screens the user may open. The API checks every
request on its own.

`401 { "error": "Invalid email or password" }` on a wrong login.

### `GET /api/auth/me` (any logged in user)

→ `{ "user": { "id", "name", "email", "role", "roleName", "superAdmin", "permissions" } }`

## Donor accounts

Donors are a separate collection from staff users and can never reach the CMS. A donor signs up,
confirms the email with a 6 digit code, and signs in to the donor portal. Codes are stored hashed,
expire after 15 minutes, allow 5 attempts, and only one code (purpose `verify` or `reset`) is live
at a time; a new code replaces the old one.

`donor` (what a donor sees about their own account):

```json
{
  "id": "...",
  "firstName": "Amina",
  "lastName": "Rahman",
  "email": "amina@x.org",
  "phone": "",
  "address": { "street": "", "suburb": "", "state": "", "postcode": "", "country": "Australia" },
  "emailVerified": true,
  "emailVerifiedAt": "...",
  "createdAt": "..."
}
```

| Method | Path                         | Auth   | Body                                                               | Response                 |
| ------ | ---------------------------- | ------ | ------------------------------------------------------------------ | ------------------------ |
| POST   | `/api/donor/register`        | public | `{ firstName, lastName, email, password, phone?, recaptchaToken }` | `201 { email, message }` |
| POST   | `/api/donor/verify`          | public | `{ email, code }`                                                  | `{ token, donor }`       |
| POST   | `/api/donor/resend-code`     | public | `{ email }`                                                        | `{ message }`            |
| POST   | `/api/donor/login`           | public | `{ email, password }`                                              | `{ token, donor }`       |
| POST   | `/api/donor/forgot-password` | public | `{ email, recaptchaToken }`                                        | `{ message }`            |
| POST   | `/api/donor/reset-password`  | public | `{ email, code, password }`                                        | `{ ok: true, message }`  |
| GET    | `/api/donor/me`              | donor  |                                                                    | `{ donor }`              |
| PATCH  | `/api/donor/me`              | donor  | any of `firstName`, `lastName`, `phone`, `address.{...}`           | `{ donor }`              |
| POST   | `/api/donor/me/password`     | donor  | `{ currentPassword, newPassword }`                                 | `{ token, donor }`       |

- **register**: passwords need 8 or more characters. reCAPTCHA is checked when the secret is set.
  Emails a `verify` code and returns no token. `409` when a verified account already has the
  email. If an unverified account has it, the names, phone and password are replaced, earlier
  sessions are signed out and a new code is sent.
- **verify**: sets `emailVerifiedAt` and signs the donor in. `400 { "error": "That code is not right or has expired" }`
  for a wrong, used, expired or exhausted code, or an unknown email.
- **resend-code**: sends a new `verify` code only to an unverified account. Same `message`
  whatever the email.
- **login**: unverified donors can sign in (`emailVerified: false`); the portal asks them to
  verify, and earlier gifts are not linked until they do. `401 { "error": "Invalid email or password" }`
  for a wrong password or an unknown email alike.
- **forgot-password**: emails a `reset` code if the account exists. Same `message`, and the same
  speed, whether or not it does.
- **reset-password**: sets the new password, signs out every session, and marks the email as
  verified (the code proves the donor owns it). The donor then signs in. `400` as for verify.
- **PATCH me**: only name, phone and address change; anything else sent (email, password, ...) is
  ignored. Only the address fields sent change.
- **me/password**: `400` when `currentPassword` is wrong (not `401`, so the donor stays signed
  in). Every other session is signed out; the response carries a fresh token.

### Donor giving (donor)

Every donor endpoint reads only the signed in donor's gifts (`donorAccount` is the donor). Asking
for a record that is not the donor's own gives `404`, the same as one that does not exist.
Responses are sent with `Cache-Control: no-store`.

Gifts are linked to an account only once its email is verified: on verify (and on a password
reset, which also verifies) every earlier gift with that email is linked, monthly gifts
included, and the account picks up a Stripe customer id from them; every gift paid later with
that email is linked when it is paid.

All totals come from one helper (`services/giving.js`) over paid payments: the first payment of
each paid gift plus every renewal, with refunded payments and unpaid gifts left out.

`payment` (one row per payment; a monthly gift's renewals are rows of their own):

```json
{
  "donationId": "...",
  "invoice": null,
  "renewal": false,
  "paidAt": "...",
  "amount": 5000,
  "currency": "aud",
  "frequency": "one_off",
  "receiptNumber": "ISRA-20261208-1A2B3C",
  "status": "paid",
  "funds": [{ "fund": "<fund id>", "name": "General Fund", "amount": 5000 }]
}
```

`invoice` is the Stripe invoice id of a renewal (use it as `?invoice=` for its receipt). `status`
is `paid` or `refunded` (refunded rows appear in history but never in totals).

`gift` (a monthly gift):

```json
{
  "id": "...",
  "funds": [{ "fund": "<fund id>", "name": "Zakat", "amount": 2000 }],
  "amount": 2000,
  "currency": "aud",
  "status": "active",
  "startedAt": "...",
  "nextPaymentAt": "...",
  "lastPaidAt": "...",
  "totalPaid": 6000,
  "payments": 3,
  "cancelledAt": null
}
```

`status`: `active` | `paused` | `past_due` | `cancelled`. A monthly gift that was started but
never paid is never listed.

| Method | Path                                   | Response                                                        |
| ------ | -------------------------------------- | --------------------------------------------------------------- |
| GET    | `/api/donor/summary`                   | `{ summary }`                                                   |
| GET    | `/api/donor/donations?fy=&fund=&page=` | `{ items: [payment], total, page, pages, filters }`             |
| GET    | `/api/donor/monthly`                   | `{ items: [gift] }`                                             |
| POST   | `/api/donor/monthly/:id/pause`         | `{ gift }`                                                      |
| POST   | `/api/donor/monthly/:id/resume`        | `{ gift }`                                                      |
| POST   | `/api/donor/monthly/:id/cancel`        | `{ gift }`                                                      |
| POST   | `/api/donor/billing-portal`            | `{ url }` (body `{ donationId? }`)                              |
| GET    | `/api/donor/receipts/:donationId`      | receipt PDF (`?invoice=<id>` for a renewal)                     |
| GET    | `/api/donor/statements/:fy`            | statement PDF for the financial year, `fy` written as `2025-26` |

- **summary**:
  `{ totalGiven, paymentCount, givenThisFinancialYear, financialYear: "2026-27", activeMonthlyGifts, lastGiftAt, recent: [payment] (latest 5), financialYears: [{ fy, total, count }] }`.
  `financialYears` lists only years with gifts, newest first.
- **donations**: newest first, 10 per page. `fy` filters to one financial year (`400` if it is
  not like `2025-26`), `fund` to gifts that include that fund. `filters` is
  `{ financialYears: ["2026-27", ...], funds: [{ id, name }] }` for the filter menus.
- **pause** sets Stripe `pause_collection: { behavior: "void" }`; **resume** clears it;
  **cancel** ends the Stripe subscription now. Each updates the gift and emails the donor a
  confirmation. Only the call that actually changes the status sends that email, so Stripe's
  webhook arriving afterwards sends nothing more. `409` when the change does not apply (pausing
  a paused gift, resuming an active one, anything on a cancelled or one off gift), `502` when
  Stripe refuses, `503` when Stripe is not configured.
- **billing-portal** returns a Stripe customer portal link that only updates the card and comes
  back to `/donor/monthly`. `409` when the donor has no Stripe customer yet.
- **receipts** and **statements** download as `application/pdf` attachments with
  `Cache-Control: no-store`. The browser fetches them with the `Authorization` header and saves
  the file; a token never goes in a URL. Refunded payments have no receipt (`404`) and are left
  out of statements. Financial years run 1 July to 30 June in Sydney time.

## Users (super admin)

| Method | Path                           | Body                                       | Response                        |
| ------ | ------------------------------ | ------------------------------------------ | ------------------------------- |
| GET    | `/api/admin/users`             | query `search`, `role`, `page`, `limit`    | `{ items, total, page, pages }` |
| GET    | `/api/admin/users/:id`         |                                            | `{ user }`                      |
| POST   | `/api/admin/users`             | `{ name, email, password, role? }`         | `201 { user }`                  |
| PUT    | `/api/admin/users/:id`         | any of `name`, `email`, `password`, `role` | `{ user }`                      |
| DELETE | `/api/admin/users/:id`         |                                            | `{ ok: true }`                  |
| POST   | `/api/admin/users/:id/revoke`  | `{ reason? }`                              | `{ user }`                      |
| POST   | `/api/admin/users/:id/restore` |                                            | `{ user }`                      |

`user`: `{ id, name, email, role, roleName, status, revokedAt, revokedBy: { id, name } | null, revokeReason, lastLoginAt, createdAt, updatedAt }`. `status` is `active` or `revoked`; the list takes `?status=`. `role` is a
role key (built in or custom) and defaults to `content-manager`; `400` for a role that does not
exist. `?role=content-manager` also finds legacy `editor` users. Passwords need 8 or more
characters. `409` when the email is taken, when deleting yourself, or when removing or demoting
the last super admin.

- **Revoke** takes CMS access away without deleting the account: login answers `403` ("no longer
  has access") after a correct password, and every open session gets `401` on its next request.
  `409` when revoking yourself, an account already revoked, or the last super admin with access.
  **Restore** gives access back.
- A password set by the super admin for someone else ends that person's open sessions.

## Roles (super admin)

| Method | Path                   | Body                                        | Response                 |
| ------ | ---------------------- | ------------------------------------------- | ------------------------ |
| GET    | `/api/admin/roles`     |                                             | `{ items, permissions }` |
| POST   | `/api/admin/roles`     | `{ name, description?, permissions }`       | `201 { role }`           |
| PUT    | `/api/admin/roles/:id` | any of `name`, `description`, `permissions` | `{ role }`               |
| DELETE | `/api/admin/roles/:id` |                                             | `{ ok: true }`           |

- `items`: the four built-in roles first (`builtIn: true`, no `id`, read only), then custom roles
  by name. Each: `{ id?, key, name, description, permissions, builtIn, users }` where `users` is
  how many users hold it. `permissions` (top level) lists every permission name.
- A custom role's `key` is made from its name and never clashes with a built-in key
  (`moderator-2`). `permissions` needs at least one valid permission; users and roles can never
  be granted.
- **DELETE** answers `409` while users hold the role.

## Pages

Page fields:

```json
{
  "id": "...",
  "title": "Our Story",
  "slug": "our-story",
  "fullPath": "/about/our-story",
  "parent": "<page id>",
  "area": "about",
  "status": "draft",
  "draftData": { "content": [], "root": { "props": {} }, "zones": {} },
  "publishedData": null,
  "seo": {
    "metaTitle": "",
    "metaDescription": "",
    "canonical": "",
    "ogImage": "",
    "noindex": false
  },
  "headerStyle": "solid",
  "publishedAt": null,
  "draftChanged": false,
  "updatedBy": "<user id>",
  "createdAt": "...",
  "updatedAt": "..."
}
```

- `area`: `global` (default), `study`, `community-programs`, `community`, `for-schools`,
  `whats-on`, `research`, `about`, `support`.
- `status`: `draft` | `published`. `headerStyle`: `transparent` | `solid` (default).
- `parent` is a page id or `null`.
- `fullPath` always starts with `/`. A root page with slug `home` is `/`. Every other page is
  `parent.fullPath + "/" + slug`.
- `publishedData` is `null` until the first publish.
- `draftChanged` is `true` when the saved draft would change the live page. Props blocks fill in
  from CMS records (course lists, form definitions, ...) are not counted.
- Admin responses also carry `template` (`course`, `event`, `article`, `publication` or `null`:
  the page is the layout of every record page of that kind) and `shownByCourse`
  (`{ id, title }` or `null`: a published course is drawn at this address instead of the page).

### `GET /api/pages/by-path?path=/about/our-story` (public)

Published pages only. A missing leading slash or a trailing slash is tolerated.

```json
{
  "page": {
    "id": "...",
    "title": "Our Story",
    "slug": "our-story",
    "fullPath": "/about/our-story",
    "area": "about",
    "headerStyle": "solid",
    "data": { "content": [], "root": { "props": {} }, "zones": {} },
    "seo": {
      "metaTitle": "",
      "metaDescription": "",
      "canonical": "",
      "ogImage": "",
      "noindex": false
    },
    "publishedAt": "2026-12-02T03:00:00.000Z",
    "updatedAt": "2026-12-02T03:00:00.000Z",
    "breadcrumbs": [
      { "title": "About ISRA", "path": "/about" },
      { "title": "Our Story", "path": "/about/our-story" }
    ]
  }
}
```

`data` is `publishedData`. `breadcrumbs` run from the top level ancestor down to the page itself
(no "Home" entry is added). `404 { error }` when the page does not exist or is not published.

### Admin (permission `pages`; the list and tree also `navigation` or `courses`)

| Method | Path                                    | Body / query                                                        | Response                        |
| ------ | --------------------------------------- | ------------------------------------------------------------------- | ------------------------------- |
| GET    | `/api/pages`                            | query `search`, `area`, `status`, `parent`, `sort`, `page`, `limit` | `{ items, total, page, pages }` |
| GET    | `/api/pages/tree`                       |                                                                     | `{ items }` (nested)            |
| GET    | `/api/pages/:id`                        |                                                                     | `{ page }`                      |
| POST   | `/api/pages`                            | `{ title, slug?, parent?, area?, draftData?, seo?, headerStyle? }`  | `201 { page }`                  |
| PUT    | `/api/pages/:id`                        | same fields, all optional, plus `baseUpdatedAt?`, `force?`          | `{ page }`                      |
| DELETE | `/api/pages/:id`                        |                                                                     | `{ ok: true }`                  |
| POST   | `/api/pages/:id/publish`                | optional `{ label }`                                                | `{ page }`                      |
| POST   | `/api/pages/:id/unpublish`              |                                                                     | `{ page }`                      |
| POST   | `/api/pages/:id/duplicate`              |                                                                     | `201 { page }`                  |
| GET    | `/api/pages/:id/revisions`              |                                                                     | `{ items }`                     |
| GET    | `/api/pages/:id/revisions/:rev`         |                                                                     | `{ revision }` (with `data`)    |
| POST   | `/api/pages/:id/revisions/:rev/restore` |                                                                     | `{ page }`                      |
| POST   | `/api/pages/:id/revert`                 |                                                                     | `{ page }`                      |

- **List** items have no `draftData` / `publishedData`, and `updatedBy` is `{ id, name }` (or
  `null`). Sorted by `fullPath`, or most recently saved first with `sort=updated`. `parent=<id>` lists children; `parent=root` lists top level pages.
  `search` matches title, slug and path.
- **Tree**: `{ items: [{ id, title, slug, fullPath, status, parent, children: [...] }] }`.
- **`GET /:id`** returns the full page with `draftData` and `publishedData`.
- **PUT** saves the draft and settings. It never publishes and creates no revision. Title, seo and
  header style of an already published page are live straight away; its content is not.
- **Conflicts**: send `baseUpdatedAt` (the page's `updatedAt` when the editor loaded or last saved
  it). When the page was saved since, the answer is
  `409 { error, conflict: { updatedAt, updatedBy } }`; send `force: true` to save anyway.
- **Slug or parent change**: `fullPath` is rebuilt for the page and every descendant. For each of
  those pages that is published, a `301` redirect from the old path to the new path is created.
  Redirect chains are collapsed. `400` when a page is moved under itself or one of its descendants.
- **DELETE** answers `409` when the page has children.
- **Record layouts** (`template` set) answer `409` to delete, unpublish and any slug or parent
  change. Their content saves and publishes as usual.
- **Publish** copies `draftData` to `publishedData`, sets `status: "published"` and `publishedAt`,
  and records a revision. The last 20 revisions per page are kept.
- **Unpublish** sets `status: "draft"`; `publishedData` is kept for the next publish.
- **Duplicate** creates a draft with title `"<title> (copy)"`, slug `<slug>-copy`, same parent,
  area, seo, header style and draft content.
- **Revisions**: `{ items: [{ id, page, kind, label, createdBy: { id, name } | null, createdAt }] }`,
  newest first, without the data. `kind` is `published` (recorded on publish, last 20 kept) or
  `backup` (a draft kept before a restore or revert replaced it, last 10 kept).
- **Restore** copies the revision into `draftData` only, after keeping the current draft as a
  `backup` revision. Publish to make it live.
- **Revert** replaces the draft with the live page (after the same backup). `409` for a page that
  was never published.

## Events

Event fields:

```json
{
  "id": "...",
  "title": "Open Day",
  "slug": "open-day",
  "summary": "",
  "body": "<p>Rich text HTML</p>",
  "startAt": "2026-12-20T00:00:00.000Z",
  "endAt": null,
  "allDay": false,
  "location": "sydney",
  "venue": "",
  "address": "",
  "category": { "id": "...", "name": "Community", "slug": "community" },
  "image": "",
  "gallery": [],
  "audience": [],
  "speakers": [],
  "speakersIntro": "",
  "speakerNotes": [],
  "whenNote": "",
  "reminderOption": "",
  "cardLabel": "",
  "whoFor": "",
  "howToTakePart": "",
  "joiningIn": "",
  "accessibility": "",
  "registrationHeading": "",
  "registrationText": "",
  "priceLabel": "",
  "registrationUrl": "",
  "featured": false,
  "status": "draft",
  "seo": {}
}
```

`location`: `sydney` | `melbourne` | `online`. `status`: `draft` (default) | `published`.
`category` is populated in responses and is an id (or `null`) in request bodies.
`audience` and `speakers` are short labels (up to 12 of 60 characters, and 20 of 80); the
site's event list filters offer the labels that published events use.
The event page fields are plain text (up to 600 characters; `registrationHeading` up to 120):
`speakersIntro` is the line above the speakers; `whoFor`, `howToTakePart`, `joiningIn` and
`accessibility` fill the "Plan your visit" cards of the same names; `registrationHeading` and
`registrationText` head the registration form. An empty field leaves its part off the page.
The speaker cards show the People records whose names match `speakers`; `speakerNotes` (up to
20 of 300 characters, in the order of `speakers`) is what each one does at this event and
replaces their short bio on the card. `whenNote` (up to 200) replaces the dates on the When
card. `reminderOption` (up to 200) is the words of an extra tick box on the registration form
("Send me the Friday reminder with the running total"); empty leaves the box off.
`cardLabel` (up to 60) is the word on the event's card in lists ("Annual Conference",
"Symposium"); empty shows the category's name.

### Public

- `GET /api/events?when=&location=&category=&month=&featured=&search=&page=&limit=`
  → `{ items, total, page, pages }`. Published events only, without `body`.
  - `when=upcoming`: not finished yet, soonest first. `when=past`: finished, newest first.
    An event with no `endAt` finishes at `startAt` (24 hours later when `allDay`).
  - `location`: `sydney` | `melbourne` | `online`.
  - `category`: category slug or id.
  - `month=2026-12`: events that overlap that month (UTC).
  - `featured=true`.
  - `search`: matches title, summary, venue and speakers.
- `GET /api/events/:slug` → `{ event }` (with `body`). `404` if missing or not published.
- `GET /api/event-categories` → `{ items: [{ id, name, slug, order }] }` ordered by `order`.

### Admin (permission `events`)

- CRUD on `/api/admin/events` → `{ event }`. Body: the fields above; `title` and `startAt` are
  required on create. The list takes the public filters plus `status`.
- A new `slug` on a published event adds a `301` from `/events/<old>` to `/events/<new>`, and
  every Featured event block pointing at the old slug (drafts and live pages) follows it.
- CRUD on `/api/admin/event-categories` → `{ category }`. Body `{ name, slug?, order? }`.
  Deleting a category clears it from its events.

## Articles, publications and journals

```json
{
  "id": "...",
  "type": "article",
  "title": "...",
  "slug": "...",
  "excerpt": "",
  "body": "<p>Rich text HTML</p>",
  "authors": ["Dr A"],
  "cover": "",
  "pdf": "",
  "kind": "",
  "pages": null,
  "findings": [],
  "whyAsked": "",
  "whoStudied": "",
  "limits": "",
  "publishedAt": "2026-12-01T00:00:00.000Z",
  "categories": ["Society"],
  "featured": false,
  "seo": {}
}
```

`type`: `article` (default) | `publication` | `journal`. There is no status field: a record is
public when `publishedAt` is set and not in the future. `publishedAt` defaults to now on create;
send `null` to keep a draft.
The publication page fields (all optional; an empty one leaves its part off the page): `kind`
(up to 80, the pill such as "Research report"), `pages` (whole number or `null`), `findings`
(up to 12 of 600, the numbered At a glance list), and `whyAsked`, `whoStudied`, `limits` (up
to 1200 each, the three answers under "Why this work matters"). The page's Read online and
Download PDF buttons use `pdf`.

- `GET /api/articles?type=&category=&featured=&search=&page=&limit=` (public)
  → `{ items, total, page, pages }` newest first, without `body`. `type` accepts one value or a
  comma list (`type=publication,journal`). `category` matches ignoring case.
- `GET /api/articles/:slug` (public) → `{ article }`.
- CRUD on `/api/admin/articles` (permission `articles`) → `{ article }`. `title` required on create.

## Courses

```json
{
  "id": "...",
  "kind": "university",
  "status": "published",
  "title": "...",
  "slug": "...",
  "level": "Undergraduate",
  "discipline": "",
  "studyMode": "",
  "location": "",
  "audience": "",
  "duration": "",
  "summary": "",
  "image": "",
  "hoverImage": "",
  "pagePath": "/study/undergraduate-courses/<slug>",
  "order": 0,
  "eyebrow": "University course",
  "intakeNote": "Applications open for Session 1",
  "facts": [{ "label": "Duration", "value": "Minimum 0.5 years
Maximum 1 year" }],
  "sections": [
    {
      "title": "Overview",
      "label": "Why this course",
      "heading": "Build the foundations before deciding how far you want to take them.",
      "intro": "<p>...</p>",
      "image": "/media/f/....webp",
      "parts": [
        {
          "design": "features",
          "heading": "",
          "text": "",
          "image": "",
          "caption": "",
          "items": [{ "title": "Broad foundation", "text": "<p>...</p>", "image": "" }],
          "buttons": [{ "label": "Explore Scholarships", "url": "/donate/scholarships" }]
        }
      ],
      "body": ""
    }
  ],
  "faqs": [{ "question": "...", "answer": "<p>...</p>" }],
  "closingHeading": "",
  "closingText": "",
  "closingImage": ""
}
```

`kind`: `university` (default) | `program`. `status`: `published` (default) | `draft`; drafts are
never returned by the public endpoints. `pagePath` is the address of the course's page; left
empty, a university course gets one under its level (`/study/undergraduate-courses/<slug>`,
`/study/postgraduate-courses/<slug>`, `/study/research-degrees/<slug>`, else
`/study/find-a-course/<slug>`). The frontend draws that page from the record with the course
template page (`/study/course-detail`): `image` is its banner, `facts` the key facts bar,
`sections` the side list and its parts, `faqs` the questions. `hoverImage` is the picture
behind the course's row in Find a Course. `closingHeading`, `closingText` and `closingImage` fill
the closing section near the end of the page; a course without a `closingHeading` has none.

A section is a name in the side list (`title`), the small red label over its heading (`label`,
the name when empty), `heading`, `intro`, a picture beside them (`image`) and its `parts`. Each
part is drawn in one of the Figma course template's designs (`design`, constants
`COURSE_PART_DESIGNS`): `text` (heading and rich text), `features` (ticked list, two columns),
`table` (the subject table, from the HTML table in `text`), `dates` (the key dates table, same),
`accordion` (questions that open: `items[].title` and `.text`), `steps` (numbered steps),
`people` (`items[].title` name, `.text` role, `.image` photo), `cards` (grey cards with an
icon), `quote` (`text` the quote, `heading` the name, `caption` the role, `image` the photo),
`card` (the dark picture card: `heading`, `text`, `image`, `buttons`) and `buttons` (a row of
outline buttons). A section saved before parts existed keeps its rich text in `body` and is
drawn as before.

`intro`, `body`, part `text`, item `text` and `faqs[].answer` are HTML, cleaned on save
(`services/richText.js`): headings, paragraphs, lists, tables, quotes, links and images only.
Empty facts, sections, parts, list entries, buttons and questions are dropped. At most 30 of
each.

- `GET /api/courses?kind=&level=&mode=&location=&discipline=&audience=&path=&search=` (public)
  → `{ items, total, page, pages }`, published courses only, ordered by `order` then title.
  `mode` filters `studyMode`, `path` matches `pagePath` exactly. Text filters match the
  whole value ignoring case. **Default page size is 100** (the frontend shows them all); `page`
  and `limit` still work.
- `GET /api/courses/:slug` (public) → `{ course }`; `404` for a draft.
- CRUD on `/api/admin/courses` (permission `courses`) → `{ course }`. `title` required on create. The admin
  list also takes `status`. A published course whose `pagePath` changes keeps its old address
  working with a `301` to the new one.

## People

`{ id, name, role, position, group, photo, shortBio, bio, teaches, order }`. `position`: job
title, shown in the About the author box of the articles they wrote. `group`: `research` |
`board` | `staff` (default). `teaches`: what a researcher teaches, short labels (up to 20 of
80 characters); the site's researcher list filters by them ("Teaches on") and by `role`
("Research area"). `search` matches `name`, `role` and `teaches`.

- `GET /api/people?group=&search=` (public) → `{ items, total, page, pages }` ordered by `order`
  then name. **Default page size is 100.**
- CRUD on `/api/admin/people` (permission `people`) → `{ person }`. `name` required on create.

## Media (any staff member; `PUT` and `DELETE` need permission `media`)

The bucket is private: the browser never talks to S3, so the bucket needs no CORS rule and no
public access. Files are uploaded through this API and served through it.

1. `POST /api/media/upload?filename=hero.jpg&folder=pages/home` with the file itself as the body
   and its type as `Content-Type` (for example `image/jpeg`).

   → `{ "key": "pages/home/1764-ab12cd34-hero.webp", "url": "https://<api>/api/media/file/pages/home/1764-ab12cd34-hero.webp", "size": 123456, "mimeType": "image/webp", "width": 2560, "height": 1707 }`

   Photos (jpeg, png, webp, avif) are stored as WebP at quality 82, turned upright and scaled
   down to 2560px wide at most, so the key ends in `.webp` and `size`, `mimeType`, `width` and
   `height` describe the stored file; record those in step 3. GIF, SVG and other files are
   stored as they are (`width` and `height` are `null`). Every object is stored with
   `Cache-Control: public, max-age=31536000, immutable` (keys are never reused).

   `400` for a missing file name, an empty file, an image that cannot be read, images over 5 MB,
   other files over 25 MB, or a type that is not allowed (jpeg, png, webp, avif, gif, svg, pdf,
   mp4, webm). `503 { error }` when the AWS variables are not set.

2. `GET /api/media/file/<key>` (public) is the permanent address of a library file. It answers
   `302` to a presigned link on the bucket that lasts an hour (`Cache-Control: public,
max-age=3000`, `Cross-Origin-Resource-Policy: cross-origin`). `404` for a key that is not in
   the media library, so other files in the bucket are never reachable. `503` without the AWS
   variables.

3. `POST /api/media`

   ```json
   {
     "key": "...",
     "url": "...",
     "alt": "",
     "width": 1600,
     "height": 900,
     "mimeType": "image/jpeg",
     "size": 123456,
     "folder": "pages/home"
   }
   ```

   → `201 { media }`

`media`: `{ id, key, url, alt, width, height, mimeType, size, folder, uploadedBy, createdAt, updatedAt }`.
`folder` defaults to `uploads`.

- `GET /api/media?search=&folder=&type=&page=&limit=` → `{ items, total, page, pages, folders }`.
  `type=image` or `type=file`. `folders` lists every folder in use.
- `GET /api/media/:id` → `{ media }`
- `PUT /api/media/:id` `{ alt?, folder? }` → `{ media }`
- `DELETE /api/media/:id` → `{ ok: true }` (also deletes the S3 object when S3 is configured)

## Navigation

Keys: `header`, `footer`, `bottomBar`. Item shape (the same at every level):

```json
{
  "label": "Study",
  "url": "/study",
  "children": [],
  "image": "",
  "cta": { "label": "", "url": "" },
  "description": ""
}
```

- `GET /api/navigation/:key` (public) → `{ "navigation": { "key": "header", "items": [] } }`. Links to hidden (unpublished) pages are left out: a link to one goes with everything under it, a heading keeps its other links, and a promo button to one is dropped. Publishing, unpublishing or deleting a page revalidates `navigation`.
  `items` is empty until the menu is saved. `404` for an unknown key.
- `GET /api/admin/navigation/:key` (permission `navigation`) → the whole stored menu for the editor, links to hidden pages included and marked `"hidden": true` (the mark is not saved back).
- `PUT /api/admin/navigation/:key` (permission `navigation`) body `{ "items": [item] }` → `{ navigation }`.
  Only `label` is required per item; missing fields are stored as empty values so every item has
  the full shape.

## Settings

- `GET /api/settings` (public) → `{ settings }`. Created with defaults on first read.
- `GET /api/admin/settings` (permission `settings`) → `{ settings }` including the two internal fields.
- `PUT /api/admin/settings` (permission `settings`) → `{ settings }`. Send only the fields to change.

```json
{
  "id": "...",
  "logo": "",
  "contact": { "email": "", "phone": "", "address": "" },
  "campuses": [{ "name": "", "address": "", "email": "", "phone": "", "mapUrl": "" }],
  "socials": [{ "platform": "", "url": "" }],
  "utilityLinks": [{ "label": "", "url": "" }],
  "defaultSeo": {
    "metaTitle": "",
    "metaDescription": "",
    "canonical": "",
    "ogImage": "",
    "noindex": false
  },
  "ga4Id": "",
  "searchConsoleTag": "",
  "announcement": { "enabled": false, "text": "", "linkLabel": "", "linkUrl": "" },
  "footerNote": "",
  "newsletterHeading": "",
  "emailFromName": "ISRA Academy",
  "defaultNotificationEmail": "",
  "receipts": { "legalName": "", "abn": "", "address": "", "taxStatement": "" }
}
```

`emailFromName`, `defaultNotificationEmail` and `receipts` are only in the admin response.
`receipts` is printed on donation receipts and statements (`address` may have line breaks);
blank fields are left off.

## Forms

Field shape:

```json
{
  "name": "email",
  "label": "Email",
  "type": "email",
  "required": true,
  "options": [],
  "placeholder": "",
  "width": "full"
}
```

`type`: `text` | `email` | `phone` | `select` | `checkbox` | `textarea` | `date`.
`width`: `full` | `half`. `name` uses letters, numbers and underscores and is unique in the form.

A form also has `group`, what its submissions count as on the analytics dashboard: `study` |
`program` | `school` | `event` | `giving` | `volunteer` | `newsletter` | `general`, or `""` to use
the default for its key (`FORM_GROUP_DEFAULTS` in `src/config/constants.js`; any other key counts
as `general`).

### Public

- `GET /api/forms/:key` → `{ "form": { "key", "name", "fields", "successMessage" } }` (no recipients).
- `POST /api/forms/:key/submit`

  ```json
  {
    "data": { "name": "Aisha", "email": "a@x.org" },
    "pagePath": "/contact",
    "recaptchaToken": "..."
  }
  ```

  → `{ "ok": true, "message": "<form.successMessage>" }`

  Values are checked against the form's fields (required, email, select option, date); unknown
  keys are dropped. `400 { error }` names the first problem, for example `"Email is required"`.
  reCAPTCHA is verified when `RECAPTCHA_SECRET_KEY` is set (then `recaptchaToken` is required)
  and skipped otherwise. The notification email goes to the form's `recipients`, or to Site
  Settings `defaultNotificationEmail` when the form has none. A failed email never fails the
  request; the result is stored as `emailStatus` on the submission.

### Admin (permission `forms`)

- CRUD on `/api/admin/forms` → `{ form }`.
  Body `{ key?, name, fields?, recipients?, successMessage?, sendConfirmation? }`.
  `key` is generated from `name` when not sent. `sendConfirmation: true` also emails the person
  who submitted (needs an `email` field). Deleting a form deletes its submissions.
- While a page uses a form (a Form block, or a design section's layout, in the draft or the live
  version), its `key` cannot change and it cannot be deleted: `409` naming the pages.
- `GET /api/admin/forms/:id/usage` → `{ pages: [{ id, title, fullPath, status, draft, live }] }`.
- `GET /api/admin/forms/options` (permission `forms` or `pages`) → `{ items: [{ id, key, name }] }`
  for the Form block picker in the page editor.
- Saving a form regenerates the `forms` tag and the live pages that use it.
- `GET /api/admin/submissions?form=&search=&read=&page=&limit=`
  → `{ items, total, page, pages, unread }`. `form` is a form key or id. `read=true|false`.

  ```json
  {
    "id": "...",
    "form": { "id": "...", "key": "contact", "name": "Contact" },
    "data": { "name": "Aisha", "email": "a@x.org" },
    "pagePath": "/contact",
    "ip": "203.0.113.5",
    "emailStatus": "sent",
    "read": false,
    "createdAt": "..."
  }
  ```

  `emailStatus`: `pending` | `sent` | `failed` | `skipped` (SMTP not configured or no recipient).

- `GET /api/admin/submissions/export?form=&search=&read=` → `text/csv` download. Columns:
  Submitted, Form, Page, one column per field, Email status, Read.
- `GET /api/admin/submissions/:id` → `{ submission }`
- `PATCH /api/admin/submissions/:id` `{ "read": true }` → `{ submission }`
- `DELETE /api/admin/submissions/:id` → `{ ok: true }`

## Donations

### Funds

`{ id, name, slug, description, image, active, order }`

- `GET /api/funds` (public) → `{ items }` active funds ordered by `order` then name (no paging).
- CRUD on `/api/admin/funds` (permission `funds`) → `{ fund }`. Body `{ name, slug?, description?, image?, active?, order? }`.
  List query `search`, `active=true|false`.

### `POST /api/donations/checkout` (public)

```json
{
  "donor": {
    "name": "Fatima Noor",
    "email": "f@x.org",
    "phone": "0400 000 000",
    "country": "Australia"
  },
  "inMemoryOf": "",
  "items": [{ "fund": "<fund id>", "amount": 5000 }],
  "frequency": "one_off",
  "returnPath": "/support/donate"
}
```

→ `{ "url": "https://checkout.stripe.com/..." }`. Redirect the browser there.

- `amount` is integer cents, minimum 100. `frequency`: `one_off` | `monthly`. `phone` and `country` are optional.
- `inMemoryOf` is optional (up to 120 characters): the name the gift is given in memory of. It is
  saved on the donation, printed on the receipt PDF and email, and exported in the CSV.
- `returnPath` is optional: the page Stripe returns to when the donor cancels (default
  `/support/donate`). Success always returns to
  `FRONTEND_URL/donate/thank-you?session_id=<session id>`.
- `400` for a bad body, an unknown fund or an inactive fund. `503 { error }` when
  `STRIPE_SECRET_KEY` is not set. `502` when Stripe cannot create the session.
- **Signed in donor** (optional `Authorization: Bearer <donor token>`): the gift is linked to the
  account (`donorAccount`), the account email is used whatever the form sent, and the session is
  created for the donor's Stripe customer, which is created on the first signed in gift and saved
  on the account. A missing, invalid or staff token is ignored and the gift goes through as a
  guest gift.

### `GET /api/donations/session/:id` (public)

Called by the thank you page with the `session_id` from the URL. If the donation is still pending
the session is checked with Stripe and recorded when paid (same result as the webhook, safe to
call repeatedly).

```json
{
  "donation": {
    "email": "f@x.org",
    "account": "none",
    "status": "paid",
    "total": 7550,
    "currency": "aud",
    "receiptNumber": "ISRA-20261208-1A2B3C",
    "frequency": "one_off",
    "items": [{ "fund": "<fund id>", "name": "General Fund", "amount": 5000 }]
  }
}
```

`status`: `pending` | `paid` | `failed` | `refunded` | `cancelled`. `receiptNumber` is `""` until
paid. `404` for an unknown session id. `account` picks the thank you page prompt: `linked` (the
gift is in an account: "View in my account"), `exists` (an account has this email: "Sign in to
see this gift") or `none` ("Create an account", with `email` filled in).

### `POST /api/webhooks/stripe` (Stripe only)

Raw body, verified with `STRIPE_WEBHOOK_SECRET`. → `{ "received": true }`. `400` on a bad
signature, `503` when Stripe is not configured. Events handled:

| Event                                                                    | Effect                                                                                                                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | pending → `paid`, receipt number, receipt email with PDF; monthly → `subscriptionStatus: active`; linked to a verified donor with that email |
| `checkout.session.expired`, `checkout.session.async_payment_failed`      | pending → `failed`                                                                                                                           |
| `invoice.paid` (first invoice)                                           | stores the payment reference and `nextPaymentAt`                                                                                             |
| `invoice.paid` (later invoices)                                          | renewal stored once per invoice with its own receipt number, receipt email with PDF, `past_due` → `active`                                   |
| `invoice.payment_failed`                                                 | renewal failed: `active` → `past_due`                                                                                                        |
| `customer.subscription.updated`                                          | `subscriptionStatus` (`paused` when `pause_collection` is set, `past_due`, `active`) and `nextPaymentAt`                                     |
| `customer.subscription.deleted`                                          | `subscriptionStatus: cancelled` (payments stay `paid`)                                                                                       |
| `charge.refunded` (fully refunded)                                       | first payment → status `refunded`; a renewal → that renewal's `refundedAt`                                                                   |

Every handler is idempotent. The thank you page and the webhook can settle the same gift in either
order; only the call that changes the status sends email. A failed PDF or email never fails a
payment (it is recorded in `emailStatus`). A monthly gift that was never paid never becomes
active. Cancelled is final.

### Admin (permission `donations`)

- `GET /api/admin/donations?status=&frequency=&account=&from=&to=&search=&page=&limit=`
  → `{ items, total, page, pages, paid: { total, payments }, testMode }`. `from` / `to` are
  Sydney days on when the gift was made (`2026-12-08` as `to` includes the whole day).
  `account`: `yes` (gifts in an account) or `guest`. `paid` is the money actually paid in the
  date range (renewals in the month they were paid, refunds left out) for the same search,
  frequency and account filters, from the same helper as the dashboard. `testMode` is `true`
  while the Stripe key is a test key or not set.
- `GET /api/admin/donations/export?...same filters` → `text/csv` download.
- `GET /api/admin/donations/:id` → `{ donation }`

```json
{
  "id": "...",
  "donor": { "name": "", "email": "", "phone": "" },
  "items": [{ "fund": "<fund id>", "name": "General Fund", "amount": 5000 }],
  "total": 5000,
  "currency": "aud",
  "frequency": "one_off",
  "status": "paid",
  "stripeSessionId": "cs_...",
  "stripePaymentIntentId": "pi_...",
  "stripeCustomerId": "cus_...",
  "stripeSubscriptionId": "",
  "receiptNumber": "ISRA-20261208-1A2B3C",
  "emailStatus": "sent",
  "livemode": false,
  "paidAt": "...",
  "donorAccount": null,
  "subscriptionStatus": null,
  "nextPaymentAt": null,
  "renewals": [
    {
      "stripeInvoiceId": "in_...",
      "amount": 5000,
      "paidAt": "...",
      "receiptNumber": "",
      "emailStatus": "pending"
    }
  ],
  "createdAt": "..."
}
```

Donor portal fields:

- `donorAccount`: id of the donor account the gift belongs to, or `null` for a guest gift.
- `subscriptionStatus`: monthly gifts only, `active` | `paused` | `past_due` | `cancelled`;
  `null` for one off gifts and for monthly gifts not paid yet.
- `nextPaymentAt`: the Stripe subscription's current period end.
- `cancelledAt`, `cancelledBy: { by: "donor" | "staff" | "stripe", userId, name }`.
- `renewals[]`: each monthly payment after the first, with its own `receiptNumber`,
  `emailStatus`, `stripePaymentIntentId` and `refundedAt` (set when refunded).

More admin endpoints. Donations, stats and monthly gifts need `donations`, donors need `donors`,
and the two receipt endpoints accept either:

| Method | Path                                       | Response                                                  |
| ------ | ------------------------------------------ | --------------------------------------------------------- |
| GET    | `/api/admin/donations/stats?from=&to=`     | `{ stats, range, testMode }`                              |
| GET    | `/api/admin/donations/:id/receipt`         | receipt PDF (`?invoice=<id>` for a renewal)               |
| POST   | `/api/admin/donations/:id/resend-receipt`  | `{ emailStatus }` (body or query `invoice` for a renewal) |
| GET    | `/api/admin/donors?search=&sort=&page=`    | `{ items: [donorRow], total, page, pages }`               |
| GET    | `/api/admin/donors/export?search=&sort=`   | `text/csv`                                                |
| GET    | `/api/admin/donors/:email`                 | `{ donor }`                                               |
| GET    | `/api/admin/donors/:email/statements/:fy`  | statement PDF                                             |
| GET    | `/api/admin/monthly?status=&search=&page=` | `{ items, total, page, pages, counts, testMode }`         |
| POST   | `/api/admin/monthly/:id/cancel`            | `{ gift }`                                                |

- **stats**: `from` / `to` are Sydney days, both optional (all time). Only paid money counts,
  refunds are out, and each renewal counts in the month it was paid.

  ```json
  {
    "totals": {
      "raised": 19500,
      "payments": 6,
      "donors": 4,
      "averageGift": 3250,
      "activeMonthlyGifts": 1,
      "monthlyIncome": 1500
    },
    "perMonth": [{ "month": "2025-07", "amount": 10000 }],
    "byFund": [{ "fund": "<fund id>", "name": "General Fund", "amount": 14500, "payments": 4 }],
    "byFrequency": { "oneOff": 15000, "monthly": 4500 },
    "latest": ["<payment row, latest 10>"]
  }
  ```

  `perMonth` is always the 12 months ending with the month of `to` (or this month).
  `activeMonthlyGifts` and `monthlyIncome` (the sum of active monthly amounts) are the current
  state, not limited to the range. `latest` rows have `donationId`, `donor`, `items`, `amount`,
  `paidAt`, `receiptNumber`, `renewal`, `invoice`, `frequency`.

- **donors**: one row per donor email, so guests appear next to accounts (an account with no
  gifts yet is listed too). `sort`: `total` (default, highest first) or `lastGift`.
  `donorRow`: `{ email, name, account: "none" | "unverified" | "verified", totalGiven, payments, activeMonthly, firstGiftAt, lastGiftAt }`.
- **donors/:email** (email URL encoded): `{ email, name, account, totals: { totalGiven, payments, firstGiftAt, lastGiftAt }, payments: [payment row with paymentStatus], monthly: [donation + totalPaid, paymentsCount, lastPaidAt], financialYears: [{ fy, total, count }] }`.
  `account` is `null` for a guest, otherwise contact details, address, `emailVerified` and
  `lastLoginAt`; never a password or code. `404` when the email has no account and no gifts.
- **monthly**: every monthly gift paid at least once. `status` filters by `subscriptionStatus`;
  `search` matches name or email. Rows are donations plus `totalPaid`, `paymentsCount` and
  `lastPaidAt`. `counts` is `{ all, active, paused, past_due, cancelled }` for the tabs.
- **monthly/:id/cancel**: ends the Stripe subscription, records
  `cancelledBy: { by: "staff", userId, name }` and emails the donor. `409` if already cancelled.

## Analytics (engagement tracker)

The site's own tracker, without cookies or personal data. A visitor is a one way hash of the
address, the browser and the Sydney day, so a person counts once a day and cannot be followed
from day to day. Only the path is kept (no query string), and only the host of a referring site.
Events expire after 400 days.

### `POST /api/track` (public, rate limited)

Sent by the public site with `navigator.sendBeacon` as `text/plain` (JSON also accepted):

```json
{ "type": "pageview", "path": "/support/donate", "referrer": "https://www.google.com/" }
{ "type": "cta", "path": "/", "label": "Enrol now", "target": "/university-courses" }
```

`type`: `pageview` | `cta` (an apply, enrol, register, book or donate link) | `download` (a file)
| `outbound` (a link to another site). Answers `204`. Nothing is stored for robots, for browsers
sending `DNT: 1` or `Sec-GPC: 1`, for `/admin`, `/donor`, `/cms-preview` and `/api` paths, or
for an `Origin` other than `FRONTEND_URL`. `400` for a body that is not a known event.

### `GET /api/admin/analytics/stats?from=&to=` (permission `analytics`)

`from` / `to` are Sydney days, both optional (all time), as on the donations dashboard.

```json
{
  "stats": {
    "traffic": {
      "visitors": 0,
      "pageviews": 0,
      "perDay": [{ "day": "2026-12-16", "visitors": 0, "pageviews": 0 }],
      "topPages": [{ "path": "/", "pageviews": 0, "visitors": 0 }],
      "referrers": [{ "host": "google.com", "visitors": 0 }],
      "devices": { "mobile": 0, "tablet": 0, "desktop": 0 }
    },
    "clicks": {
      "cta": 0,
      "download": 0,
      "outbound": 0,
      "top": [{ "type": "cta", "label": "", "target": "", "count": 0 }]
    },
    "giving": {
      "donatePageVisitors": 0,
      "checkouts": 0,
      "completed": 0,
      "raised": 0,
      "payments": 0,
      "donors": 0,
      "activeMonthlyDonors": 0,
      "perDay": [{ "day": "2026-12-16", "amount": 0 }]
    },
    "enquiries": {
      "total": 0,
      "byGroup": { "study": 0 },
      "byForm": [{ "id": "", "key": "", "name": "", "group": "study", "count": 0 }],
      "eventPages": [{ "path": "/events/x", "count": 0 }],
      "unread": 0
    }
  },
  "range": { "from": null, "to": null },
  "testMode": true
}
```

- **giving**: `checkouts` are Stripe checkouts started in the range, `completed` those of them
  that were paid. `raised` is paid money in the range in cents (refunds out), as on the donations
  dashboard. `activeMonthlyDonors` is donors with an active monthly gift now. `perDay` is paid money per
  Sydney day in cents, one row per day of the range (as `traffic.perDay`).
- **enquiries**: submissions in the range by form and by form group. `eventPages` are event
  registrations through the site's own forms, per page. `unread` is unread submissions now,
  leaving out newsletter sign ups.

## Redirects

- `GET /api/redirects` (public) → `{ "items": [{ "from": "/old", "to": "/new", "statusCode": 301 }] }`
  (the whole list, no paging).
- `POST /api/redirects/hit` (public, optional) `{ "from": "/old" }` → `{ ok: true }`. Adds one to
  the redirect's `hits` so the admin can see which redirects are still used.
- CRUD on `/api/admin/redirects` (permission `settings`) → `{ redirect }`. Body `{ from, to, statusCode? }`.
  `redirect`: `{ id, from, to, statusCode: 301|302, hits }`. `from` is a path; `to` is a path or
  a full URL. `statusCode` defaults to `301`. `409` when `from` already exists. List query `search`.

Redirects are also created automatically when a published page changes path (see Pages).

## Search

`GET /api/search?q=arabic` (public)

```json
{
  "items": [
    { "type": "page", "title": "Arabic", "path": "/study/arabic", "summary": "..." },
    { "type": "event", "title": "...", "path": "/events/<slug>", "summary": "..." },
    { "type": "article", "title": "...", "path": "/research/articles/<slug>", "summary": "..." },
    { "type": "course", "title": "...", "path": "<course.pagePath>", "summary": "..." }
  ],
  "total": 4
}
```

Searches published pages (title and the text of the published Puck content), published events,
public articles and courses. Publications and journals come back as `type: "article"` with a
`/research/publications/<slug>` path. Up to 25 results per type. A query shorter than 2
characters returns `{ items: [], total: 0 }`.

## Sitemap

`GET /api/sitemap` (public) → `{ "items": [{ "path": "/about", "updatedAt": "..." }] }`

Published pages by `fullPath`, published events as `/events/:slug`, articles as
`/research/articles/:slug`, publications and journals as `/research/publications/:slug`.
Anything marked `seo.noindex` is left out.

## Revalidation (backend → frontend)

After every publish, unpublish, delete and record save the backend calls

```
POST ${FRONTEND_URL}/api/revalidate
x-revalidate-secret: <REVALIDATE_SECRET>
Content-Type: application/json

{ "tags": ["page:/about", "pages"], "paths": ["/about"] }
```

| Change                                | Tags                                                                              | Paths                           |
| ------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------- |
| Page publish, unpublish, save, delete | `page:{fullPath}`, `pages`                                                        | the page path                   |
| Page moved (slug or parent)           | `page:{old}`, `page:{new}` for the page and each descendant, `pages`, `redirects` | old and new paths               |
| Page created or duplicated            | `pages`                                                                           |                                 |
| Event                                 | `events`                                                                          | `/events/:slug`                 |
| Event category                        | `events`                                                                          |                                 |
| Article                               | `articles`                                                                        | the article or publication path |
| Course                                | `courses`                                                                         | `pagePath` when set             |
| Person                                | `people`                                                                          |                                 |
| Navigation                            | `navigation`                                                                      |                                 |
| Settings                              | `settings`                                                                        |                                 |
| Redirect                              | `redirects`                                                                       |                                 |
| Fund                                  | `funds`                                                                           |                                 |
| Form                                  | `forms`                                                                           |                                 |

It is skipped when `REVALIDATE_SECRET` or `FRONTEND_URL` is not set. A failure is logged and never
fails the admin request.

## Running without credentials

| Missing                              | Behaviour                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS variables                        | `POST /api/media/upload` → `503 { error }`                                                                                                                                                  |
| `SMTP_USER` / `SMTP_PASS`            | emails are logged and skipped, `emailStatus: "skipped"`. On a developer machine (not production, `FRONTEND_URL` unset or localhost) donor verify and reset codes are printed to the console |
| `STRIPE_SECRET_KEY`                  | checkout → `503 { error }`; session lookup shows stored state                                                                                                                               |
| `STRIPE_WEBHOOK_SECRET`              | webhook → `503 { error }`                                                                                                                                                                   |
| `RECAPTCHA_SECRET_KEY`               | reCAPTCHA check is skipped                                                                                                                                                                  |
| `REVALIDATE_SECRET` / `FRONTEND_URL` | revalidation is skipped; CORS falls back to `http://localhost:3000`                                                                                                                         |
| `JWT_SECRET`                         | login and every authenticated request → `503 { error }`                                                                                                                                     |
| `CALCITE_WATCH_TOKEN`                | payment results are not reported to Calcite Watch                                                                                                                                           |
| `STRIPE_SECRET_KEY` (donor portal)   | pause, resume, cancel and update card → `503 { error }`                                                                                                                                     |

## Data migration for the donor portal

`npm run migrate:donor-portal` (safe to run twice) updates donations recorded before the donor
portal: paid monthly gifts with no `subscriptionStatus` become `active`, monthly gifts the old
webhook marked `cancelled` go back to `paid` with `subscriptionStatus: cancelled`, and renewals
without a receipt number get one.
