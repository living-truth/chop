# Apple Health

Chop reads your daily steps from Apple Health and can save your weigh-ins and food totals back to it. Safari and web pages can't reach Health directly, so this goes through one iPhone shortcut, **Chop Health**.

## Set it up (two taps)

1. In Chop, open **You → Apple Health** and tap **Add**. Shortcuts opens; tap **Add Shortcut**.
2. Back in Chop, tap **Connect**. Chop makes a private key, hands it to the shortcut (which saves it in iCloud Drive/Shortcuts/chop-key.txt) and syncs your last 90 days of steps. Tap **Allow** when iPhone asks about Health.

The section then shows **Connected** with the time of the last sync.

## What runs, and when

Every run of **Chop Health** does two things:
1. sends your daily step totals (last 90 days) to Chop;
2. writes to Apple Health whatever Health is still missing from Chop: each morning weight, and each finished day's calories, protein, carbs and fat. Chop remembers what it has sent, so nothing is written twice, however you logged (the app, Claude, ChatGPT).

**Make it automatic (once):** Shortcuts → Automation → **+** → **Time of Day** → 23:55, Daily → **Run Immediately** → action **Run Shortcut → Chop Health**. Optionally add a second one in the morning (e.g. 09:00) so the weigh-in reaches Health early.

You can also run it any time with **Sync now** in You → Apple Health, or **Send** after a weigh-in.

## If it stops working

Tap **Reconnect** in You → Apple Health. That makes a new key and hands it to the shortcut again.

## For the app owner: publishing a new version of the shortcut

1. Sign it on a Mac: `shortcuts sign -m anyone -i "Chop Health.shortcut" -o "signed/Chop Health.shortcut"`
2. Add the signed file on an iPhone, then Share → Copy iCloud Link.
3. Put the link in `docs/config.js` as `healthShortcutUrl`.


## Reading more from Apple Health (built into Chop Health since 17 Dec 2026)
The Extras steps below now sit inside Chop Health itself, just above "Stop and output": one shortcut, one Add. Current link: https://www.icloud.com/shortcuts/3cd637baa9cf42ea9ca20d3ecbef73ab. A Find Health Samples step that finds nothing stops the run, but every step before it, including the sync, has already finished.

### Chop Health Extras (the original separate version)
Read-only, and separate from Chop Health so it can't break the main sync. It sends Chop:
- **Weight** from smart scales or other apps (90 days). Chop leaves out its own weigh-ins.
- **Food other apps logged** (daily calories, protein, carbs, fat). Chop subtracts what it wrote itself, so nothing counts twice. It counts only for days with no food logged in Chop.
- **Menstrual flow** (120 days). Today shows the cycle phase with evidence-based food notes; anyone can hide it.

Shared link: https://www.icloud.com/shortcuts/609774f5500540fcbda21ec3352becc5 (also `healthExtrasUrl` in docs/config.js).

Automations can't be shared, so the app runs it for everyone: every in-app sync (Sync now, the weigh-in, Connect) runs Chop Health and then Chop Health Extras through chained x-callback URLs, then returns to Chop. It's on once someone taps Add, or once Extras has sent data (`profiles.health_extras_at`), and there's a switch in You → Apple Health. A nightly automation is optional: add Chop Health Extras as a second Run Shortcut after Chop Health. If a run stops at a type someone has no data for, it's the last step, so everything before it has already been sent.


## Version 3 (17 Dec 2026): Chop decides what to read
`shortcuts/build_v3.py` builds v3 from the working shortcut's iCloud copy:
- Chop's answer to the steps sync includes `read: {weight, food, cycle}`, each `[1]` (read) or `[]` (skip). Each Find Health Samples step sits inside a "Repeat with each" over its list. A type is never searched before Health has data for it (a Find that finds nothing would stop the shortcut), and the cycle is read only if the person turns it on in You → Apple Health.
- The Extras steps reuse the key read at the top. The duplicate key-file steps were removed.
- "Dietary Energy" is now "Dietary Calories", the name Shortcuts uses.
- Each POST adds `&v=3`. Chop stores it (`profiles.health_shortcut_v`), and the app shows Update to anyone on an older version (`healthShortcutVersion` in config.js).

What to read is decided on the server now, so changes there reach everyone without a new shortcut.
