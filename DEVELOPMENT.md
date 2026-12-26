# Analog archive development

This branch is for isolated testing. The original Worker was reconstructed from Markdown at 2697f33. It is not a verified production export. No hosted resource identifiers, credentials, customer files or database dumps belong here.

## Local verification

Use Node 24. Run `node --test tests/*.mjs`. The tests use in-memory SQLite, mock object storage and a simulated document for client logic.

For a local browser trial with Wrangler 4 installed, create an untracked .dev.vars with distinct test values for ADMIN_PASSWORD and RATE_SECRET. Never use production secrets. Run from this folder.

```sh
wrangler d1 execute archive-local --local --config wrangler.preview.jsonc --file tests/local.sql
wrangler d1 execute archive-local --local --config wrangler.preview.jsonc --file migrations/001-community.sql
wrangler dev --local --config wrangler.preview.jsonc
```

The zero UUID is a placeholder. This config has no live routes. Keep local emulation isolated. Test guest and trusted uploads, private preview on /admin, approval, reload, permalinks and video seeks. Test desktop and phone widths, Safari inline playback, swipe, multi-file selection and interrupted uploads. Verify the original cliff artwork loads at both sizes.

## Before rollout

Export the production Worker and D1 schema and inventory R2, then verify backups independently. Compare actual columns, constraints, timestamps and indexes with the local model. Rehearse on separate D1 and R2 resources. Check for records missing from storage and objects without media records. Direct media requests now require a matching row. Validate old links, pending items and thumbnails before switching traffic. Adding a GIF category may require updating existing category constraints.

Keep the current deployment available for rollback. Rolling back code is separate from restoring data. Never run the fixture SQL on production.

## Permissions and data

On /admin enter the local administrator password and choose Contributor keys. A new key appears once. Only its digest and private label are recorded. Test revocation with two distinct keys. A revoked in-progress multipart upload finishes in review. The old shared credential is disabled unless ALLOW_LEGACY_UPLOAD is explicitly set to yes and UPLOAD_PASSWORD is defined. Admin editing is separate. A successful pending list request sets a 15-minute Secure, HttpOnly preview cookie scoped to /media/. Use HTTPS for preview testing.

Use migrations/001-community.sql only after matching the media schema. It adds tables and indexes. The Worker also prepares review_sessions, uploads and limits on demand. Review database indexes and existing constraints before production use.

Hot counts hearts from the last seven days. Top counts all hearts. Comments post immediately. An individual media item gets a random browser token to associate votes and comment ownership. Clearing local data loses that association. Private links and bookmarks stay local. Public link suggestions require admin approval. Recent comments and sources each show up to 100 items in moderation. Keep a separate copy of the original media inventory.

## Remaining launch checks

The video duration check is browser-side. Recheck server-side media validation and metadata handling before launch. Files may retain embedded metadata. Test the actual D1 schema and R2 transfers, browser media support and production costs with realistic volumes. No migration or deployment has been performed by these tests.

## Deletion and verification

The archive_enqueue_deleted trigger and archive_cleanup table in 001-community.sql must exist before enabling moderation. A conditional DELETE claims only a pending item for rejection or an approved item for removal. A second reviewer receives a conflict. The queue stores only the removed row's object keys. Cleanup checks for references in both media columns before deleting. In /admin, Retry pending file removals processes at most ten keys per press. This permanently removes unreferenced objects already queued by a previous deletion. Retain backups separately.

Run `node --test tests/migration.test.mjs` to rehearse on 3,000 synthetic records. The SQLite transaction rollback test checks a discarded local rehearsal, not a D1 disaster recovery or R2 restore. Before staging, check that the real media table has the expected column names and key constraints, and that any existing triggers or similarly named tables are compatible. Rehearse the actual schema on an isolated instance.

## Standalone Cloudflare preview

Run `node scripts/preview.mjs` with Node 24. The generated dist files are disposable. Use preview.sql only in a new, empty preview D1 and put preview-only.txt only in the isolated preview R2 bucket. Do not add either marker to production.

The generated Worker expects the name af-archive-preview on workers.dev. Bind only PREVIEW_DB and PREVIEW_MEDIA. Set three separate secrets PREVIEW_PASSWORD (ASCII), ADMIN_PASSWORD and RATE_SECRET. The preview form needs only PREVIEW_PASSWORD and sets an eight-hour, host-only signed cookie. Changing PREVIEW_PASSWORD or RATE_SECRET invalidates it. Open /admin and enter ADMIN_PASSWORD on the separate moderation screen. An optional UPLOAD_PASSWORD secret enables immediate uploads in this isolated preview. Keep it separate from the admin and preview passwords. Without it only individual contributor codes can bypass review. Use synthetic files only. The preview refuses requests on the production domain. Never use this wrapper as a production entry point.

## Production candidate

Run `node --test tests/*.mjs` then `node scripts/production.mjs` with Node 24. This generates dist/production.mjs locally without deploying anything. Only the exact afarchive.com host is accepted. Retain the original DB, MEDIA, ADMIN_PASSWORD, UPLOAD_PASSWORD and SITE_TITLE bindings. A separate RATE_SECRET is supported. The owner upload password works when distinct from the admin password. Preview bindings are rejected. Never use the preview bundle or fixture SQL for a live release.

Before a switch, record the live Worker version, a D1 recovery bookmark and independent backups. Reconcile every approved and pending object key against R2. Confirm schema compatibility, take an additional metadata snapshot, and apply only migrations/001-community.sql to the existing database. Compare rows in both directions with EXCEPT and check for new uploads. Keep original keys and URLs. Do not copy preview data. Check the homepage, asset responses, catalog, item and media URLs, seeking, upload and admin screens after switching. If needed restore the prior Worker first, retaining the additive tables and new writes. A database restore overwrites later changes and requires reconciliation and separate approval.
