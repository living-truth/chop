# Chop Health for Android: build brief for Claude Code

Paste this file into Claude Code in the `chop` repo. It builds a small Android app, **Chop Health**, that does on Android what the "Chop Health" iPhone shortcut does on iOS:

- **Steps in:** reads daily step totals from Health Connect and sends them to Chop.
- **Weight and food out:** writes each morning weight and each finished day's calories, protein, carbs and fat into Health Connect.
- **Automatic:** runs once a day in the background, and whenever it's opened.

Health Connect lives on the phone, and only installed apps can read or write it, so a web page can't do this.

## Fixed facts (don't change)

| Item | Value |
|---|---|
| Package / applicationId | `online.chop.health` (the Chop web app opens it by this name) |
| Deep link the web app sends | `chophealth://connect?key=fl_…` (Android intent with scheme `chophealth`, host `connect`) |
| Server endpoint | `https://nalnczcbnttiocarwcms.supabase.co/functions/v1/chop-health` |
| Web app (for "Back to Chop") | `https://living-truth.github.io/chop/#you` |
| Min SDK | 28 (Health Connect needs Android 9+; on Android 14+ it's built in, on 13 and lower it's a Play Store app) |

## The server contract (already live, same as the iPhone shortcut)

1. **Sync**: `POST {endpoint}?key={key}` with JSON body:
   ```json
   {"days":[{"date":"2026-12-15","steps":"8420"}, …]}
   ```
   It sends the last 90 days, one entry per local calendar day. The response is:
   ```json
   {"ok":true,"days_synced":91,"health":[
     {"date":"2026-12-15","kcal":3525.5,"protein":148.3,"carbs":354.4,"fat":174.1,"food_date":"2026-12-15 12:00"},
     {"date":"2026-12-16","weight_kg":75.56,"weight_date":"2026-12-16 07:00"}]}
   ```
   `health` lists what Health Connect is still missing. An item can have weight, food or both.
2. **Write** each item to Health Connect (below).
3. **Confirm**: `POST {endpoint}?key={key}&ack=1&dates=2026-12-15,2026-12-16`, listing only the dates whose writes succeeded. The server only marks them as sent after this, so if a write fails, it is offered again next time and nothing is lost or doubled.
4. A 401 means the key is wrong or revoked. Show "Reconnect from Chop" and stop.

## What to build

**Onboarding (deep link)**
- Add an intent filter for `chophealth://connect`. Read `key`, check it matches `^fl_[0-9a-f]{40}$`, and store it in EncryptedSharedPreferences (androidx.security).
- If Health Connect isn't available (`HealthConnectClient.getSdkStatus`), send the user to its Play Store page and explain why in one sentence.
- Request permissions with `PermissionController.createRequestPermissionResultContract()`:
  - `HealthPermission.getReadPermission(StepsRecord::class)`
  - `getWritePermission(WeightRecord::class)`
  - `getWritePermission(NutritionRecord::class)`
- Run the first sync. Show "Connected. 91 days of steps synced", then a **Back to Chop** button that opens the web app URL.

**Reading steps**
- Use `aggregateGroupByPeriod` with `StepsRecord.COUNT_TOTAL`, `TimeRangeFilter.between(start, end)` in the phone's time zone, and `Period.ofDays(1)` for the last 90 days.
- Aggregates de-duplicate across apps by Health Connect's priority order, so don't add up raw records yourself.
- Since the June 2026 update, steps the phone counts natively show up under a synthetic package name. The aggregate includes them, so no special handling is needed.

**Writing**
- **Weight:** `WeightRecord(weight = Mass.kilograms(weight_kg), time = <weight_date as local time>, zoneOffset)`.
- **Food:** one `NutritionRecord` per finished day, using `energy = Energy.kilocalories(kcal)`, `protein = Mass.grams(protein)`, `totalCarbohydrate = Mass.grams(carbs)` and `totalFat = Mass.grams(fat)`. Set `startTime` from `food_date` (12:00 local), `endTime` 1 minute later, `mealType = MEAL_TYPE_UNKNOWN` and `name = "Chop daily total"`.
- Set `metadata` with `clientRecordId = "chop-<date>-weight"` / `"chop-<date>-food"` and `clientRecordVersion = 1`. If the same day is ever sent again, Health Connect updates the record instead of making a duplicate.

**Background sync**
- Use a WorkManager `PeriodicWorkRequest` every 24 h with a network constraint, scheduled for about 23:55 local time (use an initial delay). Also run a sync whenever the app is opened.
- On Android 14+, reading in the background needs `android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND`. Request it, and if it's refused, fall back to syncing when the app opens.

**Manifest requirements for Health Connect**
- `<uses-permission>` entries for READ_STEPS, WRITE_WEIGHT and WRITE_NUTRITION (plus READ_HEALTH_DATA_IN_BACKGROUND).
- An activity that shows the privacy policy, handling both:
  - `androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE` (Android 13 and lower)
  - the `VIEW_PERMISSION_USAGE` + `HEALTH_PERMISSIONS` category activity-alias (Android 14+)
- The privacy text is short: Chop Health reads your step counts to estimate your energy needs and writes your weight and daily nutrition totals. Data goes only to your own Chop account and is never sold or shared.

**UI (one screen, Jetpack Compose, matcha palette)**
- Status: Connected / Not connected, plus "Last synced at …", "Steps sent: 91 days" and "Written to Health Connect: 1 weight, 1 day of food".
- Buttons: **Sync now**, **Reconnect** (opens Chop's You page), **Disconnect** (forgets the key).
- Light/dark following the system. Use the same matcha latte / golden hour colours as the web app, and the Chop sun icon as the launcher icon (`docs/icon-512.png`).

## Distribution

- **Now (personal and testers):** build a signed release APK and attach it to a GitHub Release in `living-truth/chop`. Put that download link in `docs/config.js` as `androidHelperUrl`. The web app's **Install Chop Health** and **Connect** buttons then turn on.
- **Later (Play Store):** Health Connect apps must fill in the Health apps declaration in Play Console and justify each data type. That covers steps, weight and nutrition for a nutrition app.

## Tests

- Deep link parsing: a good key is saved, a bad key is rejected.
- Step aggregation across a time-zone boundary gives one entry per local day.
- Writes are idempotent: syncing the same `health` list twice leaves one record per day.
- The ack only includes dates whose writes all succeeded. Simulate a permission refusal partway through.
- A 401 shows Reconnect and doesn't retry in a loop.

## Reuse in the training app

The same Health Connect module (read steps, write weight and nutrition, idempotent client IDs, confirm-after-write) should go into the Agoge app's Android build. On iOS, Agoge can use HealthKit directly as a native app, so it won't need the Shortcuts workaround.
