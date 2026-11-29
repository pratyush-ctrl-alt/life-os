# Setup (your manual steps)

Life OS runs **next to** the calorie tracker, not instead of it: same Supabase database (so food logged in either app shows in both), but its own Cloudflare Worker and its own web address. The calorie tracker repository and app are not touched.

About 30 minutes, no command line. The app works in Demo mode first, with a sample season.

**Secrets:** your Supabase *project URL*, *public key* and *token* go into the app's Settings on the phone and, for the server, into Cloudflare's variables. Never into GitHub, the code or a chat. Never copy Supabase's **service_role / secret** key anywhere.

---

## Part A. Supabase: add the Life OS tables (5 minutes)

You already have the calorie tracker's Supabase project, token and keys. Keep using them.

1. Supabase → **SQL Editor** → **New query**.
2. Open [`supabase/life-schema.sql`](supabase/life-schema.sql), copy the whole file, paste it, press **Run**. Expect "Success. No rows returned".
   - It only **adds** `life_*` tables and functions. It does not change or delete anything of the calorie tracker's.
   - There is no token line to edit: it uses the token you already set in `schema.sql`.
   - Run it again whenever the app says "Database update needed". It is safe to re-run.

(New Supabase project instead? Do the calorie tracker's steps first: run [`supabase/schema.sql`](supabase/schema.sql) with your token, then `life-schema.sql`.)

---

## Part B. Cloudflare: a new Worker for Life OS (10 minutes)

### B1. Which branch
This repository's work is on the branch `claude/kind-knuth-2mqb7q` (the repository had no other branch, so GitHub treats it as the default). Either deploy that branch, or first make `main` from it on GitHub (Branches → New branch `main` from it) and deploy `main`. Every push to the deployed branch redeploys.

### B2. Deploy
1. <https://dash.cloudflare.com> → **Workers & Pages** → **Create** → **Import a repository**. Allow access to **pratyush-ctrl-alt/life-os**.
2. Settings:
   - **Project name:** `life-os` (must match `"name"` in `wrangler.jsonc`)
   - **Build command:** leave empty (`wrangler.jsonc` copies the site into `dist/` itself before deploying)
   - **Deploy command:** `npx wrangler deploy`
   - **Production branch:** the branch from B1.
3. **Deploy**. You get `https://life-os.<your-name>.workers.dev`. The reminder schedule (every 5 minutes) is in `wrangler.jsonc` and is set up by the deploy; you can see it under the Worker's **Settings → Trigger events**.

### B3. Variables (Worker → Settings → Variables and Secrets → Add, type **Secret**)
| Variable | Value | Needed for |
|---|---|---|
| `SUPABASE_URL` | same Project URL as in the app | Apple Health sync, notifications, AI estimates |
| `SUPABASE_ANON_KEY` | same public (anon / publishable) key as in the app | same |
| `APP_TOKEN` | your app token (the one in `schema.sql`) | reminders: the scheduled job has no phone to take the token from |
| `PUSH_SUBJECT` (optional) | `mailto:` plus an email address of yours | push services may contact this address about problems; without it a placeholder is used |
| `GEMINI_API_KEY` (optional) | your Gemini key | AI meal estimates (Part F) |

Save. Workers pick variables up straight away.

---

## Part C. Phone (5 minutes)

1. Open the `…workers.dev` address in Safari.
2. **Season** → gear (Settings) → **Database**: enter only your **token** (the same value as `APP_TOKEN` in Cloudflare) → **Save connection**. The project URL and public key are fetched from the Worker's `SUPABASE_URL` and `SUPABASE_ANON_KEY`; if that fails, fill them in under **Advanced**.
3. Share → **Add to Home Screen**. Open it **from the icon** and enter the token once more if Settings is empty (the home-screen app has its own storage).
4. **Home → Load December 2026.** This reads [`seed/2026-12-december.json`](seed/2026-12-december.json) into your database: the season (30 Nov 2026 to Sun 3 Jan 2027), goals, targets with the race-week and away-week versions, tracker standards, weights (tasks 0) and tasks (Medicines 22:30, Foam rolling daily, Call extended family weekly). Change anything in **Season** afterwards.
5. **Settings → Notifications → Turn on for this device**, allow, then **Send test**. (iOS 16.4 or later; only works from the home-screen icon.)
6. **Settings → Weekly check-in**: Sunday 10:00 is set; change it if you like.

---

## Part D. Apple Health Shortcut (10 minutes)

Follow [HEALTH_SHORTCUT.md](HEALTH_SHORTCUT.md). In short: Settings → Apple Health → **Show Shortcut key** and **Copy address**, build the Shortcut, and add a daily personal automation at 08:00.

### If something fails
| It says | What to do |
|---|---|
| "Database update needed" (chip or Settings) | Run `life-schema.sql` (Part A). |
| "Wrong or missing token" | The app's token differs from the database's. Same fix as in the calorie tracker. |
| Shortcut: "Wrong ingest key" | Copy the key again from Settings → Apple Health. "Make a new key" invalidates the old one. |
| Shortcut: "missing SUPABASE_URL or SUPABASE_ANON_KEY" | Add them in Cloudflare (B3). |
| Notifications: "Open the app from its Home Screen icon" | Notifications only work in the installed app on iPhone. |
| Test notification never arrives | Check the phone's Settings → Notifications → Life OS is allowed and Focus is off; turn notifications off and on in the app. Keep a calendar alarm as a backup for Sunday. |
| No reminders at all | `APP_TOKEN` missing in Cloudflare (B3), or no device turned on. The Worker's **Logs** show what each 5-minute run did. |

---

## Part E. Changing things later

- Everything season by season (goals, targets, standards, weights, tasks, reminder times, the check-in time, the sleep cut-off) is edited in the app. No code changes are needed.
- New season: **Season → New season** copies the last season into a draft (or start blank, or load a season file). Check it and tap **Switch on**.
- Back up at the end of each season: **Settings → Life OS data → Download JSON**, and **Download CSV** for food.

---

## Part F. AI estimates with Gemini: photo or description (optional)

This lets you photograph a meal, or type or speak what you ate, and get an estimate. It needs a Gemini API key from Google, kept **only in Cloudflare**.

### F1. Get a key
1. Open <https://aistudio.google.com> → **Get API key**. You can reuse the key from your other app, but a **separate key (ideally in a separate Google project)** is better: then this app's usage and limits never touch your other app, and you can revoke one without breaking the other.
2. Don't paste the key into chat, GitHub or the app.

### F2. Add the variables in Cloudflare
Cloudflare → **Workers & Pages** → **life-os** → **Settings** → **Variables and Secrets** → **Add**. Choosing type **Secret** for all of them is simplest (secrets are never shown again and are never touched by a deploy):

| Variable | Value | Notes |
|---|---|---|
| `GEMINI_API_KEY` | your Gemini key | mark it as a **secret** |
| `SUPABASE_URL` | the same Project URL you type into the app | e.g. `https://abcdefgh.supabase.co` (no `/rest/v1/`) |
| `SUPABASE_ANON_KEY` | the same public key you type into the app | the anon / publishable one, never the secret key |
| `GEMINI_MODEL` (optional) | a model ID, or several separated by commas | default `gemini-3.1-flash-lite`. Example: `gemini-3.1-flash-lite,gemini-3-flash` tries the second if the first is out of quota |

### F3. Save
Click **Deploy** / **Save** after adding the variables. For a Worker this takes effect straight away, with no rebuild needed. Because the variables are secrets (or because `wrangler.jsonc` has `"keep_vars": true`), later deploys from `main` keep them.

### F4. Check it
In the app: **Settings → AI estimates → Check AI estimates**. It should say "AI estimates (photo and text) are ready". If it says Google does not list your model, it also shows the model IDs your key can use: copy one into `GEMINI_MODEL` and redeploy.

### F5. Use it
- **+ (Add food) → Describe**: type or tap **Speak**, say what you ate (amounts help: "exactly 10 g peanuts"), tap **Estimate**.
- **+ (Add food) → Photo**: take or choose a photo.

Either way, check the numbers in the preview cards and tap Save.

### If something goes wrong
| It says | What to do |
|---|---|
| "…not set up on the server yet. Add these in Cloudflare: …" | Add the named variables (F2) and redeploy (F3). |
| "Wrong or missing token" | The token in the app does not match your database. See Part D. |
| "Google rejected the Gemini API key" | Re-copy the key into `GEMINI_API_KEY`, redeploy. |
| "…limit … has been reached" | You used that model's daily or per-minute allowance. Wait, or add a second model to `GEMINI_MODEL`. |
| "Gemini does not know the model …" | Use Check AI estimates to see valid IDs, then fix `GEMINI_MODEL`. |
| "AI estimates are not available on this site yet" | The site is not running on the Cloudflare Worker (for example you opened a local copy, or the latest deploy failed: check **Deployments**). |

**Privacy:** the photo goes to Google to be analysed and is not stored by this app. As I understand Google's terms, the free tier may use submitted content to improve Google's products. Check their current terms.

---


## Part G. Good to know

- **Free Supabase projects pause** after about a week unused; nothing is lost, entries wait on the phone. Opening either app every few days avoids it.
- **Both apps share food data.** Food logged in the old calorie tracker appears in Life OS and the other way round. You can delete the old home-screen icon whenever you like; the old app keeps working if you keep it.
- **Phones store settings per web address**, which is why the connection is entered again on the new address.
