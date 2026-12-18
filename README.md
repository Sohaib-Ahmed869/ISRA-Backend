# ISRA-Backend

Express and MongoDB API for the ISRA Academy website and CMS. It stores the Puck page JSON and all
structured content, serves public read endpoints without auth and admin endpoints behind JWT, and
tells the frontend to regenerate pages on every publish.

- API reference: [docs/API.md](docs/API.md)
- Structure, rules and conventions: [CLAUDE.md](CLAUDE.md)

## Run locally without any credentials

```
npm install
npm run dev:memory
```

This starts an in-memory MongoDB (data is kept in `.data/`, which is git ignored), seeds a dev
admin and the sample content from `scripts/seed/`, and serves the API on http://localhost:4000.

- Dev login: `admin@isra.local` / `isra-local-admin`
- Delete the `.data/` folder to start again from an empty database.
- For local testing only. S3 uploads, email and Stripe answer as "not configured" until their
  variables are set (see the table at the end of `docs/API.md`).

## Run against a real database

1. Copy `.env.example` to `.env` and fill in the values shared by the PM. Never commit `.env`.
2. `npm install`
3. Create the first admin. The two values are read from the shell only, not from `.env`:
   - PowerShell: `$env:SEED_ADMIN_EMAIL='you@example.com'; $env:SEED_ADMIN_PASSWORD='<password>'; npm run seed:admin`
   - bash: `SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='<password>' npm run seed:admin`
4. Optional: `npm run seed:content` loads `scripts/seed/*.json` (navigation, settings, funds,
   event categories, forms, starter pages). It upserts by path, slug or key, so it is safe to run
   twice. Keys present in the JSON overwrite what is stored; a page without `data` in the JSON
   keeps the content editors built.
5. `npm run dev` then open http://localhost:4000/health

## Commands

| Command                | What it does                                                                    |
| ---------------------- | ------------------------------------------------------------------------------- |
| `npm run dev`          | Start with file watching on port 4000                                           |
| `npm run dev:memory`   | Start with an in-memory MongoDB, dev admin and sample content                   |
| `npm start`            | Production start (Render)                                                       |
| `npm test`             | Run the test suite (in-memory MongoDB, no credentials needed)                   |
| `npm run lint`         | ESLint                                                                          |
| `npm run format`       | Prettier write (`npm run format:check` to only check)                           |
| `npm run seed:admin`   | Create or reset the first admin from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` |
| `npm run seed:content` | Upsert content from `scripts/seed/*.json`                                       |

## Environment

The variable names are in `.env.example`. Only credentials and `FRONTEND_URL` live there;
everything else (SMTP host and port, currency, upload limits, page sizes, rate limits) is in
`src/config/constants.js` or in CMS Site Settings.

## Stripe webhooks locally

```
stripe login
stripe listen --forward-to localhost:4000/api/webhooks/stripe
```

Copy the `whsec_` value it prints into `STRIPE_WEBHOOK_SECRET` in your local `.env`.

## Calcite Watch

The team's uptime monitor checks the staging API and site, and the Stripe webhook reports payment
results to it. Project id `isra`. Staging only for now (alerts go to Slack only) until launch. The
API is on the Render free plan, so the first check after it sleeps can be slow (cold start).

| Check                                          | Expect         |
| ---------------------------------------------- | -------------- |
| https://isra-backend.onrender.com/health       | `"ok":true`    |
| https://isra-backend.onrender.com/health/ready | `"mongo":"ok"` |
| https://isra-frontend.vercel.app               | `200`          |

Payment results (`payment_ok`, `payment_failed`, `webhook_failed`) are posted to Calcite Watch
by `src/services/calciteWatch.js` when `CALCITE_WATCH_TOKEN` is set in the Render dashboard
(unset = off). Only the event type and a short Stripe code are sent, never donor details or
amounts.

- [ ] /health and /health/ready built, outside rate limits and login
- [ ] Payment results posted to /event
- [ ] Details sent to Azka
- [ ] Project shows green on the dashboard
- [ ] Fire drill done with Azka
- [ ] At launch: tell Azka the production domain the same day
