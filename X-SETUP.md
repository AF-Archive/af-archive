# X submissions for @TheAFArchive

This integration is off by default. Build with Node 24 using `node scripts/production.mjs` and run `node --test tests/*.test.mjs`. Deploy dist/production.mjs to af-archive with existing bindings intact. No schema migration for existing media. The first admin queue visit or enabled scheduled run creates three x_ tables in D1.

1. Set the X developer billing limit to $5 per billing cycle. Disable automatic recharge. The local UTC calendar-month allowance estimates costs conservatively. It cannot enforce rates at X, account-wide usage, or billing-cycle boundaries.
2. Use the dedicated account's OAuth 1.0a app with read and write access. Store the consumer key, consumer secret, access token and access token secret respectively as X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN and X_ACCESS_SECRET using Cloudflare encrypted secrets. Never put values in source or chat.
3. Use the text variable X_MODE=review first and a five-minute UTC cron trigger (*/5 * * * *). Reads cost credits. First run establishes the start time. From another account reply @TheAFArchive to your own public video. Check /admin → X submissions on the next run. Verify source and estimated usage. No replies are sent for review-mode entries.
4. Explain the automated receipt and STOP in the account profile before enabling X_MODE=live. Use the automated account label as applicable. New unique sources trigger at most one receipt. A failed or ambiguous send stays marked check for manual review. Set X_MODE=off to pause. Remove the trigger to stop scheduled runs.
5. Open View original post to review. Obtain an authorized original file separately and publish it through the usual archive workflow. Paste its published /item/ URL or ID into X submissions and choose Approve and link. Rejection or removal leaves the public receipt generic. No automatic X media rehosting, public source attribution, or secondary reply. Source identifiers and opt-outs remain in D1 for deduplication and reply suppression.

Test live credentials and pricing before enabling replies. Check X developer terms and automation rules when changing this workflow.
