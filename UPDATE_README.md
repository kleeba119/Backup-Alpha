# Alpha Panel — update

## Kaise lagana hai
ZIP extract karo, **andar ki files/folders** GitHub repo ke root par upload karo (`public`, `src`, `functions`,
`wrangler.toml`, `package.json`), commit karo, phir panel par **Ctrl + Shift + R**.
Database mein kuch dobara banane ki zaroorat nahi: naya column (`numbers.seen_at`) panel khud add kar leta hai.

## Is update mein kya badla
- Login: sign-in card screen ke bilkul center mein, button bhi center.
- Payout Report / Panel Report: filter buttons chhote.
- My Numbers: ranges + total numbers wala card chhota; signal icon ki jagah hotspot icon.
- Number copy karne par "Copied" chhota popup usi number ke upar 0.8 sec ke liye.
- Admin sidebar: "Settings" ka naam **Lamix API**; naya page **Agents and Users** (All accounts table dashboard se yahan aa gayi).
- Har user/agent row mein **Add earning** (Today / Yesterday / 7 Days / This Week / This Month ke saath popup).
  Earning balance mein add hoti hai, user ki Payout Report aur Panel Report ke totals mein aati hai.
- Har user ke liye **Hide LB**: leaderboard (aur uski search) se bilkul gayab, chahe user apna naam hide kare ya na kare.
- Lamix rate limit (429) / network error par request khud dobara bheji jati hai; auto sync fail hone par wohi page dobara try karta hai.
- Jo range/number Lamix mein ab nahi hai wo users ke My Numbers / allocated se hat jata hai
  (sirf poori sync complete hone par; adhoori ya fail sync kuch nahi hatati).
- Database card ab Turso dikhata hai (D1 backup slots hata diye).
