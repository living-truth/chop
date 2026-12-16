# Apple Health

Chop reads your daily steps from Apple Health and can save your weigh-ins and food totals back to it. Safari and web pages can't reach Health directly, so this goes through one iPhone shortcut, **Chop Health**.

## Set it up (two taps)

1. In Chop, open **You → Apple Health** and tap **Add**. Shortcuts opens; tap **Add Shortcut**.
2. Back in Chop, tap **Connect**. Chop makes a private key, hands it to the shortcut (which saves it in iCloud Drive/Shortcuts/chop-key.txt) and syncs your last 90 days of steps. Tap **Allow** when iPhone asks about Health.

The section then shows **Connected** with the time of the last sync.

## What runs, and when

- **When you weigh in** on your iPhone, Chop offers **Save**: it writes the weight (and the closed day's calories, protein, carbs and fat) to Health and refreshes your steps.
- **Sync now** in You → Apple Health refreshes steps any time.
- Optional: Shortcuts → Automation → Time of Day (e.g. 23:50) → Run Shortcut → Chop Health, to capture each day's final step count without opening Chop.

## If it stops working

Tap **Reconnect** in You → Apple Health. That makes a new key and hands it to the shortcut again.

## For the app owner: publishing a new version of the shortcut

1. Sign it on a Mac: `shortcuts sign -m anyone -i "Chop Health.shortcut" -o "signed/Chop Health.shortcut"`
2. Add the signed file on an iPhone, then Share → Copy iCloud Link.
3. Put the link in `docs/config.js` as `healthShortcutUrl`.
