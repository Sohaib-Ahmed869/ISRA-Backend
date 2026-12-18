# ISRA-Backend

Express API for the ISRA Academy website and CMS. Stores Puck page JSON and all structured content, serves public read endpoints without auth and admin endpoints behind JWT, and tells the frontend to regenerate pages on every publish. It never renders HTML.

Main reference: `../docs/ISRA Developer Handover Brief.pdf` (Section 3 for this repo, Section 7 for the day by day plan). Scope source of truth: `../docs/ISRA Feature Scope Document (Team Copy).pdf`. If something is in neither document, ask before building it.

## Stack

- Node.js LTS, Express 5, Mongoose 9, MongoDB Atlas, CommonJS modules
- JWT auth, AWS SDK for S3 (presigned uploads), Stripe (test mode only), Nodemailer with Gmail SMTP
- Staging on Render; branch `main` deploys automatically
- Frontend lives in `../ISRA-Frontend` (Next.js, Vercel)

## Commands

- `npm run dev` start with file watching on port 4000 (needs `.env` with `MONGODB_URI` and `JWT_SECRET`)
- `npm run dev:memory` local end to end testing with no credentials: in-memory MongoDB kept under `.data/`, seeds the dev admin `admin@isra.local` / `isra-local-admin` and the sample content, port 4000. Local only.
- `npm start` production start (Render)
- `npm test` node:test + supertest against an in-memory MongoDB (no credentials, no network calls to S3, Stripe, Gmail or Google)
- `npm run lint` ESLint
- `npm run format` / `npm run format:check` Prettier
- `npm run seed:admin` create or reset the first admin; reads `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from the shell at run time only (never put them in `.env`)
- `npm run seed:content` upsert content from `scripts/seed/*.json` (safe to run twice)

API reference: `docs/API.md`. Keep it in step with every endpoint change.

## Structure

```
src/
  server.js          loads env, connects to Mongo, listens
  app.js             express app: middleware, Stripe webhook (before express.json), routes, error handler
  config/            db.js, constants.js (all non secret settings), s3.js, email.js, stripe.js
  middleware/        errorHandler.js, auth.js (requireAuth, requirePermission, allow, requireStaff, requireAdmin), validate.js (zod), rateLimit.js
  models/            one file per model (Page, PageRevision, Event, ...), seo.js shared sub-schema
  routes/            one router per model, plus auth, users, media, donations, webhooks, search, sitemap; crud.js is the shared admin CRUD factory
  services/          pages.js (paths, publish, revisions), roles.js, references.js (where pages use records), redirects.js, slugify.js, puckText.js, revalidate.js, sitemap.js, mailer.js, recaptcha.js, donations.js, calciteWatch.js (uptime monitor payment events)
  utils/             httpError.js (createError), serialize.js, paginate.js, csv.js
scripts/             seedAdmin.js, seedContent.js, devMemory.js, seed/*.json
test/                *.test.js plus helpers.js
docs/API.md          every endpoint with request and response shapes
```

## Code conventions

- Throw `createError(status, message)` from `utils/httpError.js`. Express 5 forwards rejected promises, so handlers are plain `async` functions with no wrapper.
- Every response document goes through `serialize()` (`id` instead of `_id`, no `__v`, no `passwordHash`).
- Lists return `{ items, total, page, pages }` via `parsePaging` and `paged` in `utils/paginate.js`.
- Validate request bodies with zod through `validate(schema)`. Do not put defaults in zod schemas that are reused with `.partial()` for updates; defaults belong in the Mongoose schema.
- New simple record types use `crudRouter` from `routes/crud.js`.
- Anything that needs a credential must degrade when its env var is missing (S3 and Stripe answer 503, email is skipped, reCAPTCHA and revalidate are skipped). Tests stub the client through `setStripeClient` and `setTransport`.

## Backend rules

- Errors go through the single handler in `middleware/errorHandler.js` and leave as `{ error }` with the right status code. Throw an error with a `status` property; do not send error responses from routes.
- Slugs are generated server side, lowercase and unique per parent. When a slug or parent changes, rebuild `fullPath` for the page and all children and create a 301 redirect from the old path.
- Every publish, unpublish, delete and record save calls `services/revalidate.js`.
- Uploads go from the browser to S3 with a presigned URL; reject images over 5 MB.
- Rate limit login, form submit and donation checkout. Verify reCAPTCHA on every public form.
- Money is stored in integer cents; currency AUD is a config constant.
- Mount the Stripe webhook route before `express.json()` with `express.raw()`.
- A failed email never fails the request: log it, save `emailStatus`, return success.
- Seed scripts must be safe to run twice (upsert by slug).
- Use the latest stable version of every package and pin exact versions in `package.json`.

## Security rules (always)

- Every credential lives only in `.env` on the developer machine and in the Render dashboard. Never write a credential in code, commit it, print it in logs or ask for it in chat.
- `.env.example` holds the variable names with empty values, exactly the list in the brief. Keep it up to date.
- Env is minimal: credentials plus `FRONTEND_URL`. SMTP host and port, currency, upload limits, sender name and similar settings live in `src/config/` or CMS Site Settings.
- Run `git status` before every commit and stop if any env file or secret appears.
- If a secret is ever committed, tell the PM straight away so it can be rotated.

## Working rules

- One module per task. Commit as soon as it works. Commit messages describe the change, for example `feat(pages): add publish endpoint`.
- Work on short lived feature branches and merge the same day.
- After every change run `npm run lint`, then check the endpoint locally.
- Do not write code until the developer has approved the plan for the task.
