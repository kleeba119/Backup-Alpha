# Alpha Panel - Cloudflare version (Pages + D1)

## Design update — 7 December 2026

Already deployed? Start with **UPDATE_README.md**. This update keeps the existing
primary D1 database configuration and schema. You do not need to create tables
again to apply the design update.

The updated layout follows the supplied Alpha Panel screenshots, keeps the
existing theme choices and notification sounds, and adds admin D1 connection
status with three optional backup connection slots. Backup setup is documented
in **docs/D1_BACKUPS.md**.

Purane PHP panel ka naya version jo **Cloudflare Pages (xxx.pages.dev)** par chalta hai. Database **D1** (Cloudflare ka apna) hai,
aap ke PC par kuch nahi chalta aur PC band hone se panel band nahi hota.

```
public/            front-end (HTML/CSS/JS, wohi look aur themes)  -> static, is par koi limit nahi
functions/api/     ek hi file: /api/* ko src/api.js ke hawale karti hai
src/               backend: api.js (routes), lamix.js (Lamix client), ingest.js (OTP + price + reprice), util.js
schema.sql         database tables
wrangler.toml      D1 binding (database_id yahan daalna hai)
```

## Deploy (GitHub + Cloudflare dashboard, sab se aasan)
1. **D1 database banayein:** Cloudflare dashboard -> *Storage & databases* -> *D1* -> *Create database* -> naam `sms-panel-db`.
   Database kholein -> *Console* tab -> `schema.sql` ka poora text paste karke *Execute*.
   Database ID copy karein (database ke page par likhi hoti hai).
2. `wrangler.toml` mein `database_id = "REPLACE_WITH_YOUR_D1_DATABASE_ID"` ki jagah apni ID likhein.
3. Project GitHub par daalein (private repo). `.gitignore` pehle se hai.
4. Dashboard -> *Workers & Pages* -> *Create* -> *Pages* -> *Connect to Git* -> apni repo.
   *Build command*: khali. *Build output directory*: `public`. Save and Deploy.
5. Deploy ke baad `https://<project>.pages.dev` kholein: pehli dafa **admin account** banane ka form aayega.
6. Admin -> *Lamix Settings*: Base URL (default theek hai), API key, Save -> *Test connection* -> *Sync ranges + numbers*.
7. Users/agents banayein, ranges allocate karein. OTP khud aate hain (har 5 second, Lamix Settings mein badal sakte hain).

### Ya command line se
```
npm install
npx wrangler login
npx wrangler d1 create sms-panel-db        # jo database_id mile wo wrangler.toml mein likhein
npm run db:init                            # tables banata hai
npm run deploy
```
Local test: `npm run db:init:local` phir `npm run dev` (http://localhost:8788).

## Free plan ki limits (zaroor padhein)
* **Sirf /api calls gini jati hain** (static page/CSS/JS nahi): free plan par ~100,000 requests/din.
  Har khula tab har 5 second par 1 request bhejta hai = **17,280 requests/din per tab**. 5 tab = poora din ka quota.
  Zyada log hon to *Lamix Settings* mein interval 10-15 second karein, ya Workers Paid plan ($5/mahina) lein.
* **CPU limit ~10 ms per request (free):** login mein password hashing sab se bhari cheez hai (`PBKDF2_ITER` in `src/util.js`,
  abhi 30000). Agar login par "Error 1102" aaye to is number ko 10000 karein ya paid plan lein.
  Sync aur re-price jaan bujh kar chhote chhote tukron mein hote hain taake har request halki rahe.
* **D1 free:** 5 million rows read aur 100,000 rows written per din. Panel ko isi hisaab se banaya hai:
  5 second ka poll sirf 1 counter row + 20 latest OTP parhta hai (poori table kabhi count nahi hoti).
  Admin Live OTP aur Inbox ki search sirf **number ka shuru (prefix)** ya **bilkul sahi CLI** par chalti hai taake poori table scan na ho.
* Lamix se OTP tab aate hain jab koi bhi panel tab khula ho (purane PHP panel jesa, bina cron ke). Tab band = fetch band.
  Background mein khule tab ke liye Web Worker timer lagaya hai taake Chrome usay slow na kare.

## Is version mein kya hai
* Panel day **05:00 se 05:00** (OTP ka asli time kabhi nahi badalta), Pakistan time (UTC+5, setting mein badal sakte hain)
* Roles: admin / agent / user, team users, agent margin, per-user rates
* Price badalne par purane OTP re-price (all / sirf aaj / nahi) - balance aur earning khud adjust
* Har OTP ki **alag sound, ek ek karke**, background tab mein bhi; tab title mein `(N) 🔔 New OTP`
* Koi page reload nahi: URL `#/page` se badalta hai, har button sirf apna hissa update karta hai
* Admin: Live OTP (50 per page), Ranges & Prices, Lamix Settings (test + chunked sync)
* Leaderboard (sirf apni team), CLI Lookup (Lamix ke har message se), Transfer Numbers, Prefix se allocate
* Export: Payout Report ka Excel/CSV (user), team ka Earnings / SMS / Numbers export (agent). Ek file mein max 10,000 rows.
  "Excel" file asal mein Excel-readable table hai (.xls): Excel kholte waqt format ka warning aa sakta hai, "Yes" kar dein. CSV bhi hai.
* 15 sounds (purane panel wali hi, browser mein banti hain), motivational quotes (dashboard + leaderboard podium)
* Auto sync: har N minute (default 10, Lamix Settings mein badal sakte hain, 0 = band) ranges + numbers khud sync hote hain,
  ek poll mein sirf ek Lamix page, taake request halki rahe. Zyada numbers hon to interval barha dein (har sync D1 rows read/write karta hai).

## Purane PHP panel ka data lana (users, balance, ranges, numbers, rates, saare OTP)
1. `tools/export_to_cloudflare.php` ko **purane panel ke folder** mein copy karein (jahan `db.php` aur `config.php` hain).
2. Wahan chalayein: `C:\xampp\php\php.exe export_to_cloudflare.php`. Purane panel mein kuch change nahi hota, sirf parhta hai.
3. `d1-import` folder banega: numbered `.sql` files, `import.bat`, `import.sh`, aur `new-passwords.csv`.
4. Is folder ko Cloudflare project ke folder mein rakhein (jahan `wrangler.toml` hai). Pehle `npm run db:init` ho chuka ho.
5. `import.bat` chalayein (Windows) ya `sh import.sh`. (`npx wrangler login` pehle ek dafa karna hoga.)
6. **Passwords:** purane aur naye panel ki hashing alag hai, is liye har user ko **naya random password** milta hai: `new-passwords.csv`.
   Sab ko bhej kar file delete kar dein. Lamix API key dobara Lamix Settings mein daalni hogi.
* Purane OTP ka "dekha hua" record bhi import hota hai, is liye pehli fetch par purane message dobara gine nahi jate.
* Panel ka din 5 bje wala ha: purane OTP ka `day` isi hisaab se banta hai. Purane server ka time Pakistan ka tha to koi masla nahi.
* Agar `PBKDF2_ITER` (src/util.js) badlein to isi number ko export script mein bhi badalna hoga.

