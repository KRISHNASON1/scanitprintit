# Printing and support diagnostics

## Microsoft Store and development releases

Use the Windows Store package workflow for customer releases.
`npm run build:windows-store` on Windows generates an AppX in
`dist/windows-store` with the reserved ScanItPrintIt identity. Upload that
package in Microsoft Partner Center. Microsoft signs the approved package and
delivers updates to Store installations.

Use the NSIS installer only for pre-release testing through
`/download/windows/dev`. After the Windows tests pass, publish the matching
development installer as a versioned GitHub prerelease and update that route.
Promote tested changes to the Store with a higher package version. Use a
dedicated test shop when comparing packages on the same laptop, since pairing
another installation rotates the shop's device token.

## Signing a public Windows release

On the Windows signing machine, connect the certificate provider's hardware or
cloud signer and make its publicly trusted code-signing certificate available
in the current user's Windows certificate store. Set `WINDOWS_SIGNING_THUMBPRINT`
to that certificate's thumbprint and `WINDOWS_SIGNING_PUBLISHER` to its verified
publisher name. Run `npm run build:windows-release` from `electron-app`.

Use the installer and update metadata from the release directory printed after
successful verification. The build requires embedded, trusted, timestamped
signatures for the installer and packaged binaries. Test installation and a
print on a clean Windows 11 PC with Smart App Control enabled before updating
the website download. The Windows trial workflow builds only for testing.

## Agent 1.1.11 — published 20 November 2026

The QR upload flow supports 100 MB files through private storage. The agent
allows a progressing transfer to run past 30 seconds, with a 30-second stall
detector and a 10-minute overall deadline. It obtains a fresh signed link before
each private file download. Existing Cloudinary jobs still use their original
download path.

The identical 100,000,000-byte PDF that timed out in the old download code
downloaded in 31.8 seconds with the update and rendered in Electron. Windows
workflow 44768907018 passed desktop tests, packaged startup, and the simulated
order flow for commit `576e87119b8d2b9867630042245aa10f6230b57f`. The packaged
checks intercepted final printer submission. The public installer SHA-256 is
`1c0793abf0253385c03afa18f544a0a78ae7eedccdc5ddc0ab9cc7a6a0895a74`.

## PDF download failure — 18 November 2026

Agent 1.1.10 claimed test4 order `9A179610` at 02:40 UTC, then failed
at `document-download` with HTTP 401 before any printer submission. The original
Cloudinary CDN URL independently returned 401 with `X-Cld-Error: deny or ACL
failure`. This is a confirmed delivery failure; the exact account restriction
behind the generic ACL header has not been inspected.

The authenticated jobs endpoint now issues 15-minute Cloudinary signed download
API URLs for original assets in this environment's `print-jobs` folder. Expiry
is capped at the file's expiry, expired files are not signed, and the response
is private/no-store. Stored source URLs remain unchanged. Existing Agent 1.1.10
understands the response; this fix requires no new installer or automatic retry.

Verification: the implemented helper downloaded the affected PDF with HTTP 200
(942,356 bytes, PDF signature). A fresh synthetic PDF was uploaded, downloaded
with identical bytes, then deleted. All 15 server tests and the production build
passed, including authentication, shop filtering, URL scope, expiry, and desktop
response compatibility. Physical Canon output remains unconfirmed. Retry the
failed order from the app while its file is still available; no new payment is
required. No customer order status was changed during this investigation.

Deployed to production as `dpl_ANUGgN2RT6sbH4eM4E37S6HmcPEk` on 18 November
2026. Vercel reports Ready with `www.scanitprintit.in` assigned. Public unauthenticated
job polling still returns 401; the website download remains Agent 1.1.10.

## Agent 1.1.10 — published 17 November 2026

The internal print page and PDF.js resources now load from the private
`scanitprintit-print://bundle/` origin. A handler reads only allowlisted packaged
resources directly from ASAR. It does not delegate to `file://` navigation, open
a local web server, expose arbitrary files, disable the renderer sandbox, or
relax CSP. The document itself still travels through the dedicated sender-checked
IPC channel. This removes the failing local-file navigation dependency; it is
not proof of the underlying cause of the laptop's generic ERR_FAILED response.

New orders wait until the actual renderer startup self-test succeeds. Failed or
pending checks show a persistent state with an explicit retry action. Completion
acknowledgements for already printed jobs continue syncing while printing is
paused. Support explicitly displays that customer orders are paused; rejected
pairing credentials now return the dashboard to pairing.

Validation before publication: 59 desktop tests; real Electron two-page PDF
render/export/render with visual inspection; real Windows executable startup,
archive preload/modules/worker, delayed navigation, real printer enumeration and
PowerShell status query, and a synthetic full order flow with final paper
submission intercepted. The synthetic order is deliberately returned again to
verify that it is acknowledged without being printed twice. Windows evidence
and the exact installer are retained as CI artifacts.

Windows run 43871637658 passed for source commit
`aeb2e4f906739cea34cd385154ee2889fdef1bf8`. The exact installer artifact was
published by run 44024009143, with its SHA-512 checked against the generated
update metadata before upload. GitHub's uploaded-asset SHA-256 matches the
publication job's digest. The unauthenticated public download returns Windows
executable bytes and the expected total size: 123,751,523 bytes.

Release: https://github.com/prince-yadav810/scanitprintit/releases/tag/agent-1.1.10
Installer SHA-256:
`17e1b034c988d96386e4ba038eecc26f7565fc55b8810a7f55af51bf73775751`.
Matching desktop source and checksums are attached. This is a prerelease pending
physical confirmation on the reported Canon laptop.

The website download points to the versioned **installed Agent**, rather than
the separate Support program. The automatic-update feed remains unchanged
pending the user's physical Canon test. Do not claim successful paper output
from rendering or CI evidence. Order 142B7145 is now NEEDS_ATTENTION with an
EXPIRED file (expiry 15 November); the next order test needs a fresh upload.

Production deployment `dpl_DzatYGBzV8VVb5GdafvHMBXTVcxi` is ready and aliased to
`www.scanitprintit.in`. Both `/download/windows` and the legacy installer URL
return 307 to the published 1.1.10 installer; `/setup` shows version 1.1.10 and
the new download link. The live diagnostic ingestion route remains available
and rejects an unauthenticated POST with 401. These were verified after promotion.

## Windows incident — 14–16 November 2026

The user confirmed manual PDF printing works on the same Windows laptop with a
Canon LBP2900. Screenshots identify Support 1.1.9, order 142B7145 queued, and a
test-page error at `document-load`: `ERR_FAILED (-2)` loading packaged
`src/renderer/print.html`. The received diagnostics reproduce this with both
Canon LBP2900 and Microsoft Print to PDF. Neither attempt reaches PRINT_SUBMIT;
the Windows queues are empty. This failure precedes the printer driver.

Support intentionally does not poll customer orders. A queued order displayed
inside Support is not evidence that an installed agent has claimed it. The
replacement for daily operation must be the installed Agent, with valid pairing
and its own selected-printer setting.

Earlier archive smoke tests ran Windows application code in macOS Electron.
They verified packaging and rendering on macOS, not Windows compatibility. The
new `.github/workflows/windows-print-validation.yml` runs the released archive
and candidate in real Windows Electron, covering navigation probes, PDF export,
discovery-before-rendering, and actual application startup. Test evidence records
runtime versions and navigation/crash events. Physical print submission remains
disabled in CI; a successful CI run cannot establish paper output on the Canon.

The print service now records navigation failures and renderer crash reason and
exit code separately, so a generic navigation rejection cannot hide a crash.
Both released 1.1.9 and the readiness candidate passed real Windows CI, including
the full executable, delayed navigation and actual Windows status queries. The
precise cause of the laptop-only navigation failure remains unproven. Version
1.1.10 changes the print resource loading route and retains independent failure
diagnostics for the required physical confirmation.

## Printer status correction — 1.1.9

The old dashboard turned the printer indicator green when its name appeared
in the installed-printer list. That is not a live connection check: an installed
driver can remain after unplugging USB. The optional health setting was saved
but did not perform monitoring.

The desktop app now reads Windows printer status every 15 seconds independently
of server dashboard requests. Offline, paused, missing-printer, and blocking
error reports are shown explicitly. Unknown and idle reports never produce a
green connected claim: drivers can report stale Idle values after disconnection.
Monitoring defaults on for new settings; existing disabled preferences show
"Printer monitoring off". Ink/toner-level claims were removed. Before submitting
a document, explicit offline/paused/blocking error reports abort with operator
attention rather than silently queueing more pages.

Validation: 47 desktop tests, real Electron checks against the packaged Windows
archive (rendering, PDF export, preload, support UI, idle/offline indication with
a hung dashboard). Physical submission is simulated in these checks. Manual PDF
printing works on the user's Windows laptop. Subsequent Windows evidence is
documented above; the earlier macOS checks did not reproduce that failure.

Both an installed-agent candidate and a standalone support executable were
built in `dist/diagnostics-1.1.9`. The public installer and automatic update feed
remain on the previously audited version until a physical Windows test and a
fresh end-to-end order validate the candidate. Support mode does not poll paid
customer orders; its test page is the intended diagnostic entry point.

Support 1.1.9 is published at:
https://github.com/prince-yadav810/scanitprintit/releases/tag/support-1.1.9-20261113
The public EXE download and GitHub asset digest were verified on 14 November.
EXE size: 122,282,866 bytes. SHA-256:
`5943e88a5594cebf482dcc81f887188431f24a9621fc61d4ff70a794dc6f6ab4`.
The release also includes matching source and checksums. The uploaded EXE's
embedded app archive exactly matched the archive used for the packaged tests.
The live diagnostic endpoint remains deployed. Later on 14 November it received
test4's failed test-page attempts, as described above.

## Live release audit — 13 November 2026

The public website installer was downloaded and inspected, not inferred from
the source version. It is **1.1.0**, still using `pdf-to-printer`/SumatraPDF.
Its SHA-256 is
`009bd830cab6bf0db1345ef730abfa0d70f3d7fafa5d04f7df6155c2b5a54104`;
it exactly matches `public/ScanItPrintIt-Agent-Setup.exe`. The live automatic
update feed also advertises 1.1.0. Local 1.1.8 source does not establish which
version a customer is running.

Before this investigation, the production diagnostic endpoint returned HTTP
404. The presence of the database table did not mean the ingestion route was
deployed. The candidate server deployment is
`https://scanitprintit-48xqn28lc-prince-yadav810s-projects.vercel.app`.
Its authenticated ingestion, database persistence, duplicate acknowledgements,
and redaction were verified over HTTPS using a temporary DRAFT shop. The
temporary shop, agent, and events were deleted afterward. The production build,
12 server tests, 41 desktop tests, and packaged 1.1.8 renderer smoke test passed.
The deployment was promoted to `www.scanitprintit.in`; its diagnostic endpoint
now correctly returns 401 to unauthenticated requests instead of 404.
The renderer smoke test simulates submission; it does not verify Windows paper
output.

The connected database contains shop `test4`. Its latest failed order,
`82566541`, and the other inspected failed orders have zero file records.
Those orders cannot be used to validate printing. The last agent heartbeat
observed during the audit was 5 November, despite the stored ONLINE label.
No Windows diagnostic events had been received.

Next hardware verification: confirm manual printing on the laptop, run the
existing Support 1.1.8 built-in test page with the explicitly selected physical
printer, and inspect the resulting diagnostic stages and Windows queue.
The actual driver-specific failure remains unproven until that attempt.
After a successful physical test and fresh end-to-end order, publish a matching
installed agent and update feed. Verify the version and checksum of the actual
public download after publishing; do not use source version or build success
as evidence that customers received the fix.

## Confirmed findings

The server records for `test4` contain old failed/stuck orders with no remaining
file records. The earlier cleanup deleted the upload records after their 24-hour
expiry. Those particular orders cannot be restored by retrying. The previous
desktop Retry button also only cleared a local cache; it never changed the
server status back to `PAID_QUEUED`. These are confirmed recovery defects. The
original Windows print failure has no surviving trace, so its driver-specific
cause cannot honestly be inferred from the status label alone.

Retry and Cancel now call authenticated, shop-scoped server actions. Retry
validates document availability and refuses expired/missing uploads. State and
timestamp checks protect concurrent requests. Cleanup retains an `EXPIRED`
metadata marker, prevents expiry from racing a queued print claim, and leaves
currently printing orders alone. Prints unfinished for a full day become
`NEEDS_ATTENTION`, never automatically reprinted.

## Remote support

The agent saves structured events to rotating local logs and a persistent
upload queue. Each print attempt has an ID, stage, order/file IDs, timing,
rendering/IPC errors, print callback result, and Windows printer/queue snapshots.
Startup runs the real renderer with a built-in PDF and PDF export, without
printing paper or creating an order. Unexpected process errors and updater
errors are also recorded. An interrupted attempt is journaled for operator
review on restart; an already saved success is preserved.
Settings → Default Printer → Print test page submits one B&W, single-sided page
through the same native service. It creates no order and charges no payment.
It shares the print lock with paid jobs and is included in graceful shutdown.

Events sync to `/api/agent/diagnostics` using the existing pairing token.
Acknowledgements are idempotent; lost responses and connection outages do not
erase pending events. Logs exclude document contents, file locations, customer
fields, and credentials; both client and server redact sensitive data. Local
logs rotate at 2 MB, with three older files, a 200-event history, and a bounded
2,000-event outbox. Server logs expire after 14 days by receipt time.

Read from this workspace using the existing database credentials:

```sh
npm run diagnostics -- --shop test4
npm run diagnostics -- --shop test4 --order ORDER_NUMBER --json
npm run diagnostics -- --shop test4 --follow
```

These commands are read-only. The authenticated `/api/admin/diagnostics` endpoint
also serves admins and owners; owners can only read their own shop.
The agent Settings screen shows sync status and the Print Queue restores recent
errors after a restart. A newly paired agent starts a fresh support history.

The table setup is additive: `node scripts/setup-diagnostics.mjs`, then deploy
the server. It does not change existing orders, payments, or pairing tokens.
The Windows PC must run the updated support app before it can send diagnostics; installing server
code cannot add telemetry to an older executable.

## What changed

The previous code awaited `webContents.print()`, which returns `void`. It closed
the print window before receiving a print result. Electron's PDF viewer also
has a separate history of print callbacks not firing. This is not a migration
from callbacks to promises: `printToPDF()` returns a promise, `print()` uses a
callback.

The desktop app now renders documents with bundled PDF.js, then sends the
rendered pages through Electron's normal Windows print path. It waits for all
pages to render and the print callback, retaining the window for a short driver
spooling grace period. PDFs and JPEG/PNG/WebP images use the same print path.
Copies, color, and duplex settings are included in the request. Hardware must
support the requested settings; the Canon LBP2900 does not gain automatic duplex
or color capability from these options.

Printing has bounded discovery, download, rendering, and print stages. Failures
become `NEEDS_ATTENTION`. A failed server claim never triggers a print. Final
status updates are saved locally and retried after connection failure or restart
without resubmitting an already completed job.

The existing `PRINTED` database status means Windows accepted the print request;
it does not prove that paper physically exited the printer. A timeout may occur
after some pages have printed. Inspect the Windows queue and paper before
manually retrying. A partial multi-file order can also require manual handling.

Only one installed agent runs per user; support has its own instance/profile.
File → Quit and the tray's Quit action
stop polling and wait for the active job. Updates cannot be installed while a
job is running. Opening setup no longer force-kills every agent process before
installation begins; electron-builder's normal running-app check handles setup.

Electron is pinned to supported release 44.7.0. macOS blocked the previous 31.7.7
test runtime; do not disable OS protection to run it. Development/runtime
verification and actual Windows printer validation are separate checks.

## Checks

From `electron-app`:

```sh
npm test
npm run test:render
npm run build -- --publish never
```

The source tests cover callback success/rejection, timeout, renderer crash,
printer selection, rejected claims, download failure/timeout, pending status
recovery, single-instance behavior, and shutdown/update safety. The renderer
smoke test creates temporary PDFs and validates a two-page render/print-to-PDF
round trip. It never submits a physical print job or calls the production API.

Validation: 41 desktop tests, 12 server tests, targeted lint, TypeScript, and the
production website build passed.
The staged hosted API also passed a real agent-to-HTTPS-to-Postgres test and
authenticated support readback, including duplicate-batch handling and
redaction. The temporary draft shop and its diagnostic rows were removed.
An isolated Chrome check also verified the actual PDF.js renderer, two-page
print-to-PDF round trip, PNG rendering, and invalid-file rejection. Electron's
file/preload integration was subsequently tested in real Electron 44.7.0,
including the actual Windows `app.asar` package and startup self-test. The
Windows CAPT driver and physical paper output still require a Windows attempt.
The Windows x64 installer is in `dist/diagnostics-1.1.7/`; the updated standalone
support app is in `dist/diagnostics-1.1.8/`.
They include the renderer, worker, support diagnostics, and startup check.
The installer is delivered locally: the website hosting plan rejected its size.
The standalone support executable is published separately on GitHub Releases.
The existing public downloads and automatic update feed remain unchanged.

## Windows verification

1. Finish or inspect any current print job. In the older agent, use the tray's
   Quit action. Clicking X only hides the dashboard. Run the 1.1.7 installer.
   If setup cannot close the agent,
   check Task Manager for an instance under another account or with administrator
   privileges.
2. For the standalone app, check the top banner says Support v1.1.8. Select the exact Canon LBP2900
   printer in Settings.
3. Click Print test page in Settings first. Support receives its error or Windows
   submission result automatically. Confirm that paper actually exits the Canon.
   Then send one single-sided, B&W, one-copy PDF order. Confirm the log says the
   pages rendered, Windows accepted the request, and the physical page printed.
4. Test a two-page PDF with two copies, an image, and a multi-file order. Check
   page count and copy order on paper.
5. Disconnect or pause the printer and inspect the Windows queue. The callback
   only confirms submission; hardware can remain offline after accepting a job.
6. If an order reaches `NEEDS_ATTENTION`, inspect the Windows queue before
   retrying. Recover an order left in `PRINTING` by an older app manually after
   verifying whether its pages already printed.

The general automatic-update manifest remains unchanged until the Windows
printer check. Use the support installer for this initial diagnosis. Do not
retry a partial print automatically: inspect the Windows queue and paper first.

## References

- [Electron print API](https://www.electronjs.org/docs/latest/api/web-contents#contentsprintoptions-callback)
- [Electron PDF-viewer printing issue](https://github.com/electron/electron/issues/47272)
- [Supported Electron releases](https://www.electronjs.org/docs/latest/tutorial/electron-timelines#version-support-policy)

## Installer transition from older agents

Agent 1.1.7 includes an external shutdown-protocol marker. Future installers
request `--quit-for-update` only when this marker exists, then wait for the
agent to finish its active print and exit. They do not force-kill supported
agents after a short timeout. Legacy agents use the standard Windows process
check, because launching them with an unknown argument can start another agent.
An older or elevated agent may need to be ended once in Task Manager before
upgrading. Windows access controls cannot be bypassed by the new app.

## When the old installer cannot close the agent

The standalone support executable does not run NSIS or replace installed files.
Portable launchers automatically select support mode: customer order polling
is disabled, while pairing, telemetry, a read-only agent process scan, renderer
verification, and the direct printer test remain available. Support mode never
registers the temporary executable for Windows startup or installs updates.
It is the diagnostic entry point when an older installed app cannot be removed.
Close the blocked setup, open the support executable, and use Settings → Print
test page. No additional paid order is required.

Public Windows download:
[ScanItPrintIt Support 1.1.8](https://github.com/prince-yadav810/scanitprintit/releases/download/support-1.1.8-20261025/ScanItPrintIt-Support-1.1.8.exe)
(105,530,345 bytes).
SHA-256: `3347ce437acf4ce9524367bfa1f6c53db2115f2da4acb51600aa6030512dda55`.
The support prerelease also includes the matching agent source snapshot and
checksums. It does not change the normal website download or automatic updates.

## Support launcher conflict fixed in 1.1.8

The 1.1.7 support build shared the installed agent's `userData` directory. Its
single-instance lock could therefore focus the existing 1.1.5 window and exit,
leaving the user looking at an older Settings page with no printer test.
Support now selects its own profile before requesting the lock and identifies
its window as ScanItPrintIt Support. It reads only the saved pairing/shop and
printer fields from known installed profiles on first launch. It never copies
active jobs, pending status updates, or old diagnostic queues, and never writes
the installed agent's config. Support has a persistent version banner and a
direct test-page button, available even when the dashboard request is slow.
Saving a support printer selection cannot register the temporary app for Windows
startup, and support update checks/downloads/install-on-quit are disabled.

`node tests/profile-lock-smoke.cjs` reproduces the conflict in real Electron
processes and confirms the installed and support profiles can run independently.
`electron tests/support-ui-smoke.cjs <app.asar>` checks the actual packaged UI and
preload, including build identity and the test-page button with a hung dashboard.
These checks do not call production APIs or submit paper prints.
