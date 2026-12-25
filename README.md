This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

Use Node.js 24, then run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Office uploads

The upload API converts Word (`.doc`, `.docx`), Excel (`.xls`, `.xlsx`), and
PowerPoint (`.ppt`, `.pptx`) to PDF before checkout. The website uses the PDF's
page count and keeps the PDF in private Vercel Blob. The QR flow uploads files
directly to Blob, up to 100 MB per file. The print agent gets a short-lived
private download URL. Older orders keep their existing Cloudinary download path.
Unclaimed Blob uploads expire automatically after one day.

A fresh Vercel Sandbox fetches the private file, then disables outbound
network access before validating or converting it. The runtime snapshot
contains LibreOffice, Poppler, Pillow, and fonts. To rebuild it, run the following from a linked project using Node.js 24:

```bash
npx vercel env run --environment preview -- node scripts/prepare-office-snapshot.mjs
```

Connect a private Vercel Blob store to the project. For the QR upload flow, set
`PRINT_FILE_SNAPSHOT_ID` to the printed ID in the project's Preview environment,
redeploy, and verify real Office uploads before updating Production and
redeploying there. The legacy multipart endpoint uses `OFFICE_SNAPSHOT_ID`.
Rebuild the snapshot periodically to pick up LibreOffice and OS updates. The setup script does not receive customer files.

## Admin payouts and billing

Open `/admin?view=payouts` as a platform admin. The register defaults to today in IST. Earned is the shop share of completed live prints on the selected day, even after a payout. Total due includes earlier unpaid prints. Orders earn the lesser of the print subtotal and customer payment, rounded per order to paise, once both paid and printed. Older PRINTED rows without a print timestamp use payment time. Sandbox, test, simulated, unverified and refunded orders are excluded.

Select a shop name or **Orders & history** in the admin payout register to see that shop’s orders, newest first. The report day filter uses verified live payment times in IST. **Download all orders CSV** exports every page for the selected shop regardless of the current filter. CSV timestamps use UTC. The file includes order IDs and payment references, so keep it private. Customer names and document details are excluded.

The admin payout register displays the full saved bank details or UPI ID inline. Verify the recipient separately if the account is missing. Clear payout freezes the eligible balance for this shop through the selected day. Check existing bank transfers and cleared funds before sending only the locked amount externally. Done records the exact amount, date and unique bank reference against those orders. It never initiates a transfer. Later prints remain due. If no transfer was sent, Combine unpaid replaces the open batch with the combined balance after confirmation. If a batch needs changing, void it in Orders & history only after confirming no money was sent. If an order is refunded after a transfer, reconcile it manually against the payout history. Use the order history to verify older payments against the configured Cashfree account before including them in a payout. Enable Cashfree’s successful refund webhook events for new refunds to appear automatically.

Assign a plan and a first due date during onboarding or from the shop’s finance page. Record each ₹300 monthly, ₹2,000 annual, or ₹5,000 lifetime payment when received. Monthly and annual plans advance from the due date, including months with fewer days. Lifetime plans close the schedule after one payment.

For existing databases, apply the additive SQL once before deploying the application version that uses it.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f scripts/sql/admin-finance.sql
```

## Self-service shop trials

Start a free trial from the Windows Agent. Enter a shop name, an Indian mobile number and, optionally, a UPI ID or bank account for future payouts. The trial runs for 24 hours and includes unlimited free prints. Select a printer, scan the shop QR, upload files and tap **Print for free**. Trial jobs go straight to the shop at ₹0. No payment gateway or payment confirmation is required.

Existing shop owners can sign in to the Windows Agent with their Shop ID (owner username) and password instead of a pairing code. Each network gets 10 sign-in attempts per Shop ID in a 15-minute window; a successful sign-in resets the count.

At expiry, new orders pause. The agent can finish existing print jobs and the shop keeps its QR and order history. To activate paid access, assign a plan and record its first payment in **Admin → Subscriptions → Manage plan**. This page also shows the shop’s contact number and can generate a pairing code for a replacement PC.

Apply `scripts/sql/shop-trials.sql`, `scripts/sql/trial-payout-details.sql` and `scripts/sql/trial-contact.sql` to an existing database before deploying.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f scripts/sql/trial-contact.sql
```

Configure `TRIAL_PAYOUT_KEY` as described in [the deployment guide](infra/MIGRATION.md).
