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
