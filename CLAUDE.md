# ISRA-Backend

Express API for the ISRA Academy website and CMS. Stores Puck page JSON and all structured content, serves public read endpoints without auth and admin endpoints behind JWT, and tells the frontend to regenerate pages on every publish. It never renders HTML.

Main reference: `../docs/ISRA Developer Handover Brief.pdf` (Section 3 for this repo, Section 7 for the day by day plan). Scope source of truth: `../docs/ISRA Feature Scope Document (Team Copy).pdf`. If something is in neither document, ask before building it.

## Stack

- Node.js LTS, Express 5, Mongoose 9, MongoDB Atlas, CommonJS modules
- JWT auth, AWS SDK for S3 (presigned uploads), Stripe (test mode only), Nodemailer with Gmail SMTP
- Staging on Render; branch `main` deploys automatically
- Frontend lives in `../ISRA-Frontend` (Next.js, Vercel)

## Commands

- `npm run dev` start with file watching on port 4000
- `npm start` production start (Render)
- `npm run lint` ESLint
- `npm run format` / `npm run format:check` Prettier
- `npm run seed:admin` seed the first admin user (added on day 2)

## Structure

```
src/
  server.js          loads env, connects to Mongo, listens
  app.js             express app: middleware, routes, error handler
  config/            db.js, constants.js, later s3.js, email.js, stripe.js
  middleware/        errorHandler.js, later auth.js (requireAdmin, requireEditor), validate.js
  models/            one file per model (Page, PageRevision, Event, ...)
  routes/            one router per model, plus auth, uploads, donations, webhooks, search, sitemap
  services/          revalidate.js, slugify.js, sitemap.js, mailer.js
scripts/             seedAdmin.js, seedContent.js
```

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
