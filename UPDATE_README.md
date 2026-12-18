# Alpha Panel — design update

## Abhi update kaise lagana hai

1. ZIP extract karo aur `alpha-panel` folder kholo.
2. GitHub par apni `alpha-panel` repository kholo.
3. `Add file → Upload files` par jao.
4. Extracted folder ke **andar ki files aur folders** upload karo. Bahar wala
   `alpha-panel` folder upload mat karna; repository ke root par `public`, `src`,
   `functions`, `wrangler.toml` aur `package.json` rehne chahiye.
5. `Commit changes` karo. Tumhari existing GitHub-connected Cloudflare Pages
   deployment naya commit deploy karegi.
6. Deployment successful hone par panel kholo aur **Ctrl + Shift + R** dabao.

Is design update ke liye D1 tables dobara create/import karne ki zaroorat nahi.
Existing `wrangler.toml` ka primary database naam aur ID latest supplied ZIP se
unchanged rakha gaya hai. `schema.sql` bhi unchanged hai.

## Kya badla hai

- User dashboard: welcome card, Today's Earnings, Today's OTPs, Allocated Ranges,
  aur quote card reference order mein.
- Admin dashboard: 4 counters, create/allocate forms, panel-name editor,
  Users & Agents table, master range pricing, aur master-pool numbers.
- Admin sidebar: Admin Dashboard, Agents, Lamix Numbers, Live OTP, Settings,
  My Settings.
- Payout, inbox, My Numbers, CLI Lookup, transfer, leaderboard aur settings ka
  layout supplied screenshots ke mutabiq reorganize kiya gaya hai.
- Sidebar/header sizing, card spacing, gradients, buttons, crown, table styling,
  aur typography updated. SMS Today counter plain Plus Jakarta Sans use karta hai.
- Font files project mein included hain; Google Fonts ki runtime request zaroori nahi.
- Original 37 available themes, 15 sounds, OTP polling and earnings logic retained.
- My Numbers mein actual range filter, selection aur copy controls hain.
- Settings mein primary Cloudflare D1 aur 3 optional backup connections ka
  actual status / Test connection button hai.

## Backup slots

Settings mein `DB` tumhara primary D1 binding hai. Optional slots:

- `DB_BACKUP_1`
- `DB_BACKUP_2`
- `DB_BACKUP_3`

Ye slots tab **Connected** dikhayenge jab alag D1 databases create karke unki
bindings deploy configuration mein add hongi. Settings ka copy button tumhari
new database ID se configuration snippet banata hai; woh khud Cloudflare resource
create nahi karta.

**Connection successful hone ka matlab automatic backup nahi.** Is update mein
background copying ya automatic failover nahi hai. SQL backup export aur empty
backup database mein import ka tareeqa `docs/D1_BACKUPS.md` mein hai.

## Functionality and scope

Latest supplied GitHub ZIP was used as the source. Authentication, Lamix ingest,
payments/earnings calculations, allocation permissions, rates, transfers and
export formats were kept. New backend routes are read-only admin number listing
and D1 status/tests; the existing user-number endpoint has an optional range
filter that keeps the same ownership restriction.

The old PHP screenshots include options absent from this Cloudflare version,
such as individual-number locking, profile display-name/anonymity, and PHP
webhook/cron setup. Those unsupported controls were not added as nonworking
buttons. Existing Cloudflare functionality remains available in the new layout.

## Verification

See `docs/VALIDATION.md` for the exact scope. Test data was local and fictional;
no live Cloudflare database or Lamix API was used for testing this update.
