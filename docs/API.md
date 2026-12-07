# ISRA API

Base URL: `http://localhost:4000` locally, the Render URL on staging. All bodies are JSON.

## Conventions

- **Auth**: admin endpoints need `Authorization: Bearer <jwt>`. Tokens last 7 days.
  - _editor+_ means role `editor` or `admin`. _admin_ means `admin` only.
  - Editors cannot manage users, settings, navigation or redirects.
  - _donor_ endpoints need a donor token from `/api/donor/login` or `/api/donor/verify`
    (30 days). A donor token gets `401` on every staff route, and a staff token gets `401` on
    every donor route. Tokens never go in a URL.
- **Errors**: always `{ "error": "message" }` with the right status code.
  `400` validation, `401` no or bad token, `403` wrong role, `404` not found, `409` conflict
  (duplicate, page has children), `429` rate limited, `503` a service is not configured.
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

`GET /health` (also `/api/health`) → `{ "status": "ok", "db": "connected", "uptime": 12 }`

## Auth

### `POST /api/auth/login`

```json
{ "email": "admin@isra.local", "password": "..." }
```

→ `200`

```json
{ "token": "<jwt>", "user": { "id": "...", "name": "Ada", "email": "ada@x.org", "role": "admin" } }
```

`401 { "error": "Invalid email or password" }` on a wrong login.

### `GET /api/auth/me` (any logged in user)

→ `{ "user": { "id", "name", "email", "role" } }`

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

## Users (admin)

| Method | Path                   | Body                                       | Response                        |
| ------ | ---------------------- | ------------------------------------------ | ------------------------------- |
| GET    | `/api/admin/users`     | query `search`, `role`, `page`, `limit`    | `{ items, total, page, pages }` |
| GET    | `/api/admin/users/:id` |                                            | `{ user }`                      |
| POST   | `/api/admin/users`     | `{ name, email, password, role? }`         | `201 { user }`                  |
| PUT    | `/api/admin/users/:id` | any of `name`, `email`, `password`, `role` | `{ user }`                      |
| DELETE | `/api/admin/users/:id` |                                            | `{ ok: true }`                  |

`user`: `{ id, name, email, role: "admin"|"editor", lastLoginAt, createdAt, updatedAt }`.
`role` defaults to `editor`. Passwords need 8 or more characters. `409` when the email is taken,
when deleting yourself, or when removing or demoting the last admin.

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

### Admin (editor+)

| Method | Path                                    | Body / query                                                       | Response                        |
| ------ | --------------------------------------- | ------------------------------------------------------------------ | ------------------------------- |
| GET    | `/api/pages`                            | query `search`, `area`, `status`, `parent`, `page`, `limit`        | `{ items, total, page, pages }` |
| GET    | `/api/pages/tree`                       |                                                                    | `{ items }` (nested)            |
| GET    | `/api/pages/:id`                        |                                                                    | `{ page }`                      |
| POST   | `/api/pages`                            | `{ title, slug?, parent?, area?, draftData?, seo?, headerStyle? }` | `201 { page }`                  |
| PUT    | `/api/pages/:id`                        | same fields, all optional                                          | `{ page }`                      |
| DELETE | `/api/pages/:id`                        |                                                                    | `{ ok: true }`                  |
| POST   | `/api/pages/:id/publish`                | optional `{ label }`                                               | `{ page }`                      |
| POST   | `/api/pages/:id/unpublish`              |                                                                    | `{ page }`                      |
| POST   | `/api/pages/:id/duplicate`              |                                                                    | `201 { page }`                  |
| GET    | `/api/pages/:id/revisions`              |                                                                    | `{ items }`                     |
| POST   | `/api/pages/:id/revisions/:rev/restore` |                                                                    | `{ page }`                      |

- **List** items have no `draftData` / `publishedData`, and `updatedBy` is `{ id, name }` (or
  `null`). Sorted by `fullPath`. `parent=<id>` lists children; `parent=root` lists top level pages.
  `search` matches title, slug and path.
- **Tree**: `{ items: [{ id, title, slug, fullPath, status, parent, children: [...] }] }`.
- **`GET /:id`** returns the full page with `draftData` and `publishedData`.
- **PUT** saves the draft and settings. It never publishes and creates no revision. Title, seo and
  header style of an already published page are live straight away; its content is not.
- **Slug or parent change**: `fullPath` is rebuilt for the page and every descendant. For each of
  those pages that is published, a `301` redirect from the old path to the new path is created.
  Redirect chains are collapsed. `400` when a page is moved under itself or one of its descendants.
- **DELETE** answers `409` when the page has children.
- **Publish** copies `draftData` to `publishedData`, sets `status: "published"` and `publishedAt`,
  and records a revision. The last 20 revisions per page are kept.
- **Unpublish** sets `status: "draft"`; `publishedData` is kept for the next publish.
- **Duplicate** creates a draft with title `"<title> (copy)"`, slug `<slug>-copy`, same parent,
  area, seo, header style and draft content.
- **Revisions**: `{ items: [{ id, page, label, createdBy: { id, name } | null, createdAt }] }`,
  newest first, without the data.
- **Restore** copies the revision into `draftData` only. Publish to make it live.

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
  "priceLabel": "",
  "registrationUrl": "",
  "featured": false,
  "status": "draft",
  "seo": {}
}
```

`location`: `sydney` | `melbourne` | `online`. `status`: `draft` (default) | `published`.
`category` is populated in responses and is an id (or `null`) in request bodies.

### Public

- `GET /api/events?when=&location=&category=&month=&featured=&search=&page=&limit=`
  → `{ items, total, page, pages }`. Published events only, without `body`.
  - `when=upcoming`: not finished yet, soonest first. `when=past`: finished, newest first.
    An event with no `endAt` finishes at `startAt` (24 hours later when `allDay`).
  - `location`: `sydney` | `melbourne` | `online`.
  - `category`: category slug or id.
  - `month=2026-12`: events that overlap that month (UTC).
  - `featured=true`.
- `GET /api/events/:slug` → `{ event }` (with `body`). `404` if missing or not published.
- `GET /api/event-categories` → `{ items: [{ id, name, slug, order }] }` ordered by `order`.

### Admin (editor+)

- CRUD on `/api/admin/events` → `{ event }`. Body: the fields above; `title` and `startAt` are
  required on create. The list takes the public filters plus `status`.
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
  "publishedAt": "2026-12-01T00:00:00.000Z",
  "categories": ["Society"],
  "featured": false,
  "seo": {}
}
```

`type`: `article` (default) | `publication` | `journal`. There is no status field: a record is
public when `publishedAt` is set and not in the future. `publishedAt` defaults to now on create;
send `null` to keep a draft.

- `GET /api/articles?type=&category=&featured=&search=&page=&limit=` (public)
  → `{ items, total, page, pages }` newest first, without `body`. `type` accepts one value or a
  comma list (`type=publication,journal`). `category` matches ignoring case.
- `GET /api/articles/:slug` (public) → `{ article }`.
- CRUD on `/api/admin/articles` (editor+) → `{ article }`. `title` required on create.

## Courses

```json
{
  "id": "...",
  "kind": "university",
  "title": "...",
  "slug": "...",
  "level": "",
  "discipline": "",
  "studyMode": "",
  "location": "",
  "audience": "",
  "duration": "",
  "summary": "",
  "image": "",
  "pagePath": "/study/bachelor-of-islamic-studies",
  "order": 0
}
```

`kind`: `university` (default) | `program`. `pagePath` is the CMS page with the full detail.

- `GET /api/courses?kind=&level=&mode=&location=&discipline=&audience=&search=` (public)
  → `{ items, total, page, pages }` ordered by `order` then title. `mode` filters `studyMode`.
  Text filters match the whole value ignoring case. **Default page size is 100** (the frontend
  shows them all); `page` and `limit` still work.
- `GET /api/courses/:slug` (public) → `{ course }`.
- CRUD on `/api/admin/courses` (editor+) → `{ course }`. `title` required on create.

## People

`{ id, name, role, group, photo, shortBio, bio, order }`. `group`: `research` | `board` |
`staff` (default).

- `GET /api/people?group=&search=` (public) → `{ items, total, page, pages }` ordered by `order`
  then name. **Default page size is 100.**
- CRUD on `/api/admin/people` (editor+) → `{ person }`. `name` required on create.

## Media (editor+)

Uploads go from the browser straight to S3.

1. `POST /api/media/presign`

   ```json
   { "filename": "hero.jpg", "mimeType": "image/jpeg", "size": 123456, "folder": "pages/home" }
   ```

   → `{ "uploadUrl": "https://...signed", "key": "pages/home/1764-ab12cd34-hero.jpg", "url": "https://<bucket>.s3.<region>.amazonaws.com/pages/home/..." }`

   `400` for images over 5 MB, other files over 25 MB, or a type that is not allowed (jpeg, png,
   webp, avif, gif, svg, pdf, mp4, webm). `503 { error }` when the AWS variables are not set.

2. `PUT <uploadUrl>` from the browser with the file as the body and the header
   `Content-Type: <mimeType>` (the same value that was presigned).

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

- `GET /api/navigation/:key` (public) → `{ "navigation": { "key": "header", "items": [] } }`.
  `items` is empty until the menu is saved. `404` for an unknown key.
- `PUT /api/admin/navigation/:key` (admin) body `{ "items": [item] }` → `{ navigation }`.
  Only `label` is required per item; missing fields are stored as empty values so every item has
  the full shape.

## Settings

- `GET /api/settings` (public) → `{ settings }`. Created with defaults on first read.
- `GET /api/admin/settings` (admin) → `{ settings }` including the two internal fields.
- `PUT /api/admin/settings` (admin) → `{ settings }`. Send only the fields to change.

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
  "defaultNotificationEmail": ""
}
```

`emailFromName` and `defaultNotificationEmail` are only in the admin response.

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

### Admin (editor+)

- CRUD on `/api/admin/forms` → `{ form }`.
  Body `{ key?, name, fields?, recipients?, successMessage?, sendConfirmation? }`.
  `key` is generated from `name` when not sent. `sendConfirmation: true` also emails the person
  who submitted (needs an `email` field). Deleting a form deletes its submissions.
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
- CRUD on `/api/admin/funds` (editor+) → `{ fund }`. Body `{ name, slug?, description?, image?, active?, order? }`.
  List query `search`, `active=true|false`.

### `POST /api/donations/checkout` (public)

```json
{
  "donor": { "name": "Fatima Noor", "email": "f@x.org", "phone": "0400 000 000" },
  "items": [{ "fund": "<fund id>", "amount": 5000 }],
  "frequency": "one_off",
  "returnPath": "/support/donate"
}
```

→ `{ "url": "https://checkout.stripe.com/..." }`. Redirect the browser there.

- `amount` is integer cents, minimum 100. `frequency`: `one_off` | `monthly`. `phone` is optional.
- `returnPath` is optional: the page Stripe returns to when the donor cancels (default
  `/support/donate`). Success always returns to
  `FRONTEND_URL/donate/thank-you?session_id=<session id>`.
- `400` for a bad body, an unknown fund or an inactive fund. `503 { error }` when
  `STRIPE_SECRET_KEY` is not set. `502` when Stripe cannot create the session.

### `GET /api/donations/session/:id` (public)

Called by the thank you page with the `session_id` from the URL. If the donation is still pending
the session is checked with Stripe and recorded when paid (same result as the webhook, safe to
call repeatedly).

```json
{
  "donation": {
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
paid. `404` for an unknown session id.

### `POST /api/webhooks/stripe` (Stripe only)

Raw body, verified with `STRIPE_WEBHOOK_SECRET`. → `{ "received": true }`. `400` on a bad
signature, `503` when Stripe is not configured. Events handled:

| Event                                                                    | Effect                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | pending → `paid`, receipt number, receipt email        |
| `checkout.session.expired`, `checkout.session.async_payment_failed`      | pending → `failed`                                     |
| `invoice.paid`                                                           | monthly renewal stored once per invoice, receipt email |
| `invoice.payment_failed`                                                 | logged only                                            |
| `customer.subscription.deleted`                                          | → `cancelled`                                          |
| `charge.refunded` (fully refunded)                                       | → `refunded`                                           |

### Admin (editor+)

- `GET /api/admin/donations?status=&frequency=&from=&to=&search=&page=&limit=`
  → `{ items, total, page, pages, testMode }`. `from` / `to` are dates on `createdAt`
  (`2026-12-08` as `to` includes the whole day). `testMode` is `true` while the Stripe key is a
  test key or not set.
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

Donor portal fields (filled in from the next build steps):

- `donorAccount`: id of the donor account the gift belongs to, or `null` for a guest gift.
- `subscriptionStatus`: monthly gifts only, `active` | `paused` | `past_due` | `cancelled`;
  `null` for one off gifts.
- `nextPaymentAt`: the Stripe subscription's current period end.
- `renewals[].receiptNumber` and `renewals[].emailStatus`: each monthly payment's own receipt.

## Redirects

- `GET /api/redirects` (public) → `{ "items": [{ "from": "/old", "to": "/new", "statusCode": 301 }] }`
  (the whole list, no paging).
- `POST /api/redirects/hit` (public, optional) `{ "from": "/old" }` → `{ ok: true }`. Adds one to
  the redirect's `hits` so the admin can see which redirects are still used.
- CRUD on `/api/admin/redirects` (admin) → `{ redirect }`. Body `{ from, to, statusCode? }`.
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
| AWS variables                        | `POST /api/media/presign` → `503 { error }`                                                                                                                                                 |
| `SMTP_USER` / `SMTP_PASS`            | emails are logged and skipped, `emailStatus: "skipped"`. On a developer machine (not production, `FRONTEND_URL` unset or localhost) donor verify and reset codes are printed to the console |
| `STRIPE_SECRET_KEY`                  | checkout → `503 { error }`; session lookup shows stored state                                                                                                                               |
| `STRIPE_WEBHOOK_SECRET`              | webhook → `503 { error }`                                                                                                                                                                   |
| `RECAPTCHA_SECRET_KEY`               | reCAPTCHA check is skipped                                                                                                                                                                  |
| `REVALIDATE_SECRET` / `FRONTEND_URL` | revalidation is skipped; CORS falls back to `http://localhost:3000`                                                                                                                         |
| `JWT_SECRET`                         | login and every authenticated request → `503 { error }`                                                                                                                                     |
