# Apple Health Shortcut

Apple Health has no cloud access, so a Shortcut on the iPhone reads it and sends it to Life OS. It runs every morning (08:00 by default) and sends the **last 3 days**, so a missed morning fixes itself the next day. Sending the same data twice never creates duplicates.

What it sends: workouts (start, end, source app, type), sleep stages, body fat %, weight, lean body mass, and steps if you use that tracker.

> **Check the names on your phone.** I wrote these steps without an iPhone to try them on, and Apple renames Shortcuts actions between iOS versions. If an action is named differently on your phone, the step's purpose tells you what to pick. The server accepts several formats (see "What the server accepts" at the end), so small differences won't break it.

## 1. Get the address and the key

In Life OS: **Season → gear (Settings) → Apple Health**.
- **Copy address**: something like `https://life-os.<you>.workers.dev/api/health-ingest`. Paste it into Notes for a moment.
- **Show Shortcut key → Copy key**: a 64-character key. It can **only add** health data, never read anything, and it is separate from your app token. **Make a new key** cancels the old one.

## 2. Build the Shortcut

Shortcuts app → **+** → name it **Life OS Health sync**. Add these actions in order.

### Workouts
1. **Find Workouts** (on older iOS: **Find Health Samples**, Type *Workouts*). Filter: **Start Date is in the last 3 days**. Sort by Start Date.
2. **Repeat with Each** (input: the workouts).
3. Inside the repeat, a **Text** action with exactly this line (each `[...]` is a variable: tap in the text, choose **Repeat Item**, then the property):
   `[Start Date] | [End Date] | [Duration] | [Source] | [Type]`
   - For **Start Date** and **End Date**: tap the variable → **Date Format: ISO 8601** → turn on **Include Time**.
   - For **Duration**: tap it → choose **Minutes** if offered. (If it is hard to get, leave it empty: the server works the duration out from start and end.)
4. After **End Repeat**: **Combine Text** (input: **Repeat Results**, separator **New Lines**). Rename that result **Workouts** (tap the variable → Rename).

### Sleep
5. **Find Health Samples**, Type **Sleep Analysis**, **Start Date is in the last 3 days**.
6. **Repeat with Each** → **Text**: `[Start Date] | [End Date] | [Value] | [Source]` (dates as ISO 8601 with time, as above; **Value** is the stage: Core, Deep, REM, Awake, In Bed).
7. **Combine Text** with New Lines → rename **Sleep**.

### Body composition (InBody writes these into Health)
8. **Find Health Samples**, Type **Body Fat Percentage**, last **30 days** (scans are monthly; resending old ones is harmless).
9. **Repeat with Each** → **Text**: `[Start Date] | | [Value] | [Source]` (note the empty field between the two bars) → **Combine Text** → rename **BodyFat**.
10. Do the same for **Weight** (rename **Weight**) and **Lean Body Mass** (rename **Lean**). Optional: they show alongside, the Life Score uses body fat.

### Steps (only if you switch the Steps tracker on in Season)
11. **Find Health Samples**, Type **Steps**, last 3 days, **Group By: Day** if offered. Text line: `[Start Date] | | [Value] | Health` → Combine → rename **Steps**.

### Send it
12. **Dictionary** with these keys (Text values):
    - `workouts` → **Workouts**
    - `sleep` → **Sleep**
    - `body_fat` → **BodyFat**
    - `weight` → **Weight**, `lean_mass` → **Lean** (if you built them)
    - `steps` → **Steps** (if you built it)
    - `days` → `3`
13. **Get Contents of URL**:
    - URL: the address from step 1
    - Method: **POST**
    - Headers: add `X-Ingest-Key` = the key from step 1
    - Request Body: **JSON**, and choose the **Dictionary** from step 12 as the whole body (in some iOS versions you add one field per key instead; that works too).
14. **Show Result** (or **Show Notification** with the result) so that a manual run tells you what was synced. The answer reads like: "Synced 2026-11-30 to 2026-12-02: 3 workouts, 41 sleep intervals, 1 body fat, …".

Run it once by hand. Allow Health access for every type it asks about. Then open Life OS: Home's Apple Health row should say "Last sync less than an hour ago".

## 3. Run it every morning

Shortcuts → **Automation** → **+** → **Time of Day** → **08:00**, **Daily** → **Run Immediately** (turn off "Notify When Run" if you like) → choose **Life OS Health sync**.

- Morning is best: last night's sleep is complete by then.
- If you change the time, also change **Settings → Apple Health → Shortcut runs at** in the app (it is only a note for you; the warning after **36 hours** without a sync is set next to it).
- The same Shortcut doubles as **Sync now**: run it any time, or add it to the Home Screen.

## How the data is used

- **Training:** each workout of at least 15 minutes (Settings) is a session. Apple Workout and Heavy often record the same gym session; workouts from different apps that overlap by at least half of the shorter one, or start within 10 minutes of each other, are merged into one session. Check this against your first real week: if two real sessions get merged or one gets counted twice, tell me and I'll tune the rule.
- **Sleep:** stages from all sources are joined; "In Bed" and "Awake" never count. The longest block of at least 3 hours that starts between 15:00 and 15:00 the next day is that evening's night. It counts for "lights out by 23:00" when it starts by the cut-off (default **23:30**, Settings). The Watch sees sleep, not lights out, hence the cut-off. **Log → Fix a night** overrides a night by hand.
- **Body composition:** the latest body fat scan in the season, scored against the standard (default full marks at 16% or below, zero at 22%).
- **No data vs zero:** if no Shortcut run covers a week, Training and Sleep show "no data" and their weight is shared out. A synced week with no workouts scores 0.

## What the server accepts

`POST /api/health-ingest`, header `X-Ingest-Key` (or a `key` field in the body), JSON body. Each list can be:
- text, one sample per line: `start | end | value | source | extra`, or
- a JSON list of objects: `{ "start": "...", "end": "...", "value": 58, "source": "Heavy", "type": "Strength" }` (also accepted: `startDate`, `endDate`, `duration_min`, `sourceName`, `stage`).

Dates are any ISO 8601 timestamp with a time zone (`2026-12-01T07:00:00+05:30`). Body fat may be a fraction (0.183) or a percentage (18.3). A zero-step day is skipped, so a run early in the morning can't overwrite a real count with 0. At most 5,000 samples per run.
