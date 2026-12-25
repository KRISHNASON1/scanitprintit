# ScanItPrintIt Cloudflare deployment

Use Cloudflare Workers Free, a private R2 Standard bucket, the existing Neon Postgres database, and a request-billed Cloud Run converter. Stage the full customer flow before connecting the live domain. Confirm the R2 free allowances and Google Cloud trial or usage budget in the intended accounts. Upload and conversion traffic can incur charges once allowances or credits are exceeded.

## Production deployment

The Wrangler `production` environment serves both `scanitprintit.in` and `www.scanitprintit.in`. A Cloudflare Redirect Rule sends the bare domain to `www` before static assets are served, preserving the path and query string. Production uses `scanitprintit-production-files`, `sip-print-production` and `sip-password-production`. The pilot has a separate bucket and database.

The build publishes the prerendered pages listed in `src/lib/public-paths.json` as Cloudflare static assets. Shop, order and account routes use the Worker.

```sh
npm run cloudflare:build -- --env production
npx wrangler deploy --env production
```

Set the Cashfree server credentials and production mode on the Worker after merchant activation. Build with `NEXT_PUBLIC_CASHFREE_ENV=PRODUCTION` at the same time so the browser opens production checkout. Test a payment and refund before inviting shops to accept live orders.

Before the trial payout release, apply `scripts/sql/trial-payout-details.sql` as the database owner and add `TRIAL_PAYOUT_KEY` as a Worker secret. Use a separate key in each environment. Preserve the key across future deployments to keep existing payout details readable.

Before publishing the Salesmen tab and `/sales`, apply `scripts/sql/salesmen.sql` followed by `scripts/sql/sales-login.sql` as the database owner. These add four tables without rewriting shop or billing records. Sales logins use the existing `AgentLoginAttempt` table from `scripts/sql/trial-contact.sql` and start disabled until an admin creates credentials. The tab counts shops with an active paid subscription and records one commission per shop after a manual transfer.

Before deploying generated sales logins, rerun `scripts/sql/sales-login.sql` to add the nullable encrypted password column. Set `SALES_CREDENTIALS_KEY` on the server to a dedicated 32-byte random key encoded as 64 hex characters. For the Worker, pipe `openssl rand -hex 32` to `npx wrangler secret put SALES_CREDENTIALS_KEY` when provisioning the key for the first time. Keep the same key across releases. Losing or replacing it requires generating new passwords for accounts whose credentials you need to reveal again. Existing hash-only accounts can still sign in and gain TXT download after an admin generates a replacement password.


## Protection and health checks

- Turn on **Always Use HTTPS** for `scanitprintit.in` in Cloudflare under SSL/TLS → Edge Certificates. The Worker redirects its own pages to HTTPS, but static pages such as `/` and `/pricing` are served before it runs.
- `PUBLIC_REQUESTS` in `wrangler.jsonc` stops floods before they reach the database: 600 uploads, orders, sign-ins, QR scans and similar requests a minute per network. Sign-in and pairing limits are separate and are counted in `AgentLoginAttempt`.
- Website sessions are checked against the database on every request. Changing a password signs that account out everywhere on the website. Paired PCs stay signed in; remove them from the app's device list.
- Run `scripts/sql/health-check.sql` in the Neon SQL Editor after a database change or a suspected leak. It is read-only and lists what needs attention.
- `node scripts/admin-password-sql.mjs` prints a new admin password and the SQL that sets it.
- After a suspected leak, replace the Neon role password, `JWT_SECRET`, `CRON_SECRET`, the storage and Cashfree keys and the admin password. Keep `TRIAL_PAYOUT_KEY` and `SALES_CREDENTIALS_KEY` unless they leaked too: saved payout details and sales passwords cannot be read without them.

## Cloudflare staging

1. Sign in with Wrangler and verify the account. Create a private staging bucket. Keep public access disabled and restrict the S3 credentials to this bucket. Apply `infra/r2-cors.json` with the exact staging origin added and set a one-day expiry rule for the `print-jobs/` prefix. That rule covers abandoned uploads. The app deletes completed print files directly.
2. Configure the Worker’s secrets using the names in `.env.example`. Use a staging database and Cashfree sandbox credentials for the first full test. Put the production credentials on the permanent deployment only after staging passes. Use the existing JWT key and Cashfree callback address at cutover to preserve sessions and verify existing payments.
3. With Node 24, run `npm run cloudflare:build`, then `npx wrangler deploy --dry-run`. Deploy the permanent staging Worker with `npx wrangler deploy`. Use account secrets for `CRON_SECRET` and file storage. Temporary preview accounts can be used to check public pages without credentials and may lack cron and R2 access.

## Cloud Run staging

Stage `infra/print-processor` and copy `public/logo-full.png` into the temporary build context. Deploy the source-built Cloud Run service in `asia-south1`. Use the second-generation Linux environment, request-based billing, zero minimum instances, concurrency 1, and an initial maximum of 2 instances. Start with 1 vCPU and 2 GiB. Use a dedicated service identity and a random secret of at least 32 bytes. The service renders branded QR posters and prepares print files. It checks the bearer credential before reading the request body and accepts signed object URLs only from its configured R2 account and bucket. Store the same credential as `PRINT_PROCESSOR_SECRET` on the Worker and set `PRINT_PROCESSOR_URL` to the service URL. Pass only the R2 account ID and bucket name to Cloud Run. The converter uses short-lived signed links and requires no R2 key or database access.

Verify a real document reaches the isolated Linux converter. Verify conversion, storage and retry behavior using PDF, image, modern and legacy Office fixtures from staging. Measure billing and check that uploaded documents and their URLs are absent from application logs.

Deploy a separate password service using `Dockerfile.password` as the Dockerfile in its build context. Give it its own `PASSWORD_SERVICE_SECRET` and zero minimum instances. The separate service keeps password hashing off the free Worker’s CPU budget and away from the document parser. Set `PASSWORD_SERVICE_URL` and the matching secret on the Worker. Verify the existing password hash formats and test new account creation before moving the domain.

## Release and rollback

- Test the installed Windows app and new pilot build, admin and shop sign-in with existing bcrypt hashes, shop QR link, 100 MB browser upload, payment callback retries, download, physical printing and immediate deletion. Check that the account can run the cleanup trigger and that the Free Worker stays inside its per-request CPU limit on signed-in routes.
- Keep the same domain, session key, database and payment callback. Allow current uploads to finish during the cutover window. Keep a Vercel rollback deployment that understands both R2 and Vercel Blob references so an order accepted just before rollback remains printable. Keep the legacy installer origin available for the existing update URLs.
- Onboard the first 10 shops, measure a working week, then add the next 10 after reviewing request volume, Neon wake time and conversion charges.
