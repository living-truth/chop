# Apple Health ↔ your food log (iPhone Shortcuts)

## Why Shortcuts, and not Safari directly

Apple only lets native iPhone apps read or write Apple Health (HealthKit). There is no web API, so no website (in Safari or anywhere else) can read your steps or write your weight directly. Health data stays on the phone unless an app or Shortcut you approve sends it somewhere.

Shortcuts is Apple's own app, and it can read and write Health. It can also call a web address. So it acts as the bridge:

```
Apple Health ──(Shortcut: Food Log Sync)──► your food-log server ──► page, Claude, ChatGPT, Gemini
Apple Health ◄─(Shortcut: Food Log Save)─── the page (button in Safari)
```

The app in Safari can launch a Shortcut with a `shortcuts://` link. That is how the "Sync Apple Health" and "Save to Apple Health" buttons work. A daily automation also runs the sync with no taps.

When the training app becomes a real iPhone app (Expo + HealthKit), it can read Health directly and these Shortcuts can retire.

You need two Shortcuts. Build them once, which takes about 10 minutes.

---

## Shortcut 1: "Food Log Sync" (Health → server)

This sends today's steps, your latest scale weight and today's workouts. Running it many times a day is safe because it updates rather than duplicates.

In the **Shortcuts** app, tap **+**, name it exactly `Food Log Sync`, then add these actions in order:

1. **Find Health Samples**
   - Type: **Steps**
   - Filter: **Start Date is today**
2. **Calculate Statistics**
   - Statistic: **Sum**, of the Health Samples.
   - Tap the result and **rename** it `Steps`.
3. **Find Health Samples**
   - Type: **Weight**
   - Filter: **Start Date is today**
   - Sort by **Start Date, Latest First**, Limit **1**.
   - Rename the result `Weight`.
   - Skip this step if you don't use a smart scale.
4. **Find Health Samples**
   - Type: **Workouts**
   - Filter: **Start Date is today**
5. **Repeat with Each** item in the workouts:
   - **Dictionary** with keys:
     - `type` → *Repeat Item* → **Type**. Tap the variable and choose the workout's type property.
     - `minutes` → *Repeat Item* → **Duration**. Set the unit to **minutes**.
     - `start` → *Repeat Item* → **Start Date**.
   - **Add to Variable** `Workouts`.
6. **Format Date**: Current Date, Custom format `yyyy-MM-dd`. Rename it `Today`.
7. **Dictionary**:
   - `date` → `Today`
   - `steps` → `Steps`
   - `weight_kg` → `Weight` (leave it out if you skipped step 3)
   - `workouts` → `Workouts`
8. **Get Contents of URL**
   - URL: `https://YOUR-ID.supabase.co/functions/v1/food-log/api/tool/health_sync`
   - Method: **POST**
   - Headers: `x-api-key` = a connection key made in the app (You → New connection key, name it "iPhone Shortcuts")
   - Request Body: **JSON** → File → the Dictionary from step 7.

Run it once by hand. iOS asks for permission to read Steps, Weight and Workouts; allow them. You should see `{"ok":true,...}`.

**Make it automatic:** go to Shortcuts → **Automation** → **+** → **Time of Day**. Choose 12:00, then **Run Immediately** (turn off "Notify When Run"), and pick the action **Run Shortcut → Food Log Sync**. Repeat for 18:00 and 23:50. The 23:50 run captures the day's final step count.

**Morning weigh-ins from a smart scale (optional):** add `weigh_in` → **true** to the dictionary in a separate morning automation (for example 07:30). The scale's weight then closes yesterday and opens today, just like typing it.

---

## Shortcut 2: "Food Log Save" (page → Health)

This writes your weigh-in, and yesterday's food totals when a day closes, into Apple Health. Name it exactly `Food Log Save`.

1. **Get Dictionary from Input** (Shortcut Input). The page sends `{"weight_kg":76.2,"kcal":2650,"protein":150,"carbs":340,"fat":80,"date":"2026-12-15"}`.
2. **If** `weight_kg` has any value:
   - **Log Health Sample**: Type **Weight**, Value `weight_kg`, Unit **kg**, Date **now**.
3. **If** `kcal` has any value, add four **Log Health Sample** actions, all with Date = `date`:
   - **Dietary Energy**: Value `kcal`, unit **kcal**
   - **Protein**: Value `protein`, unit **g**
   - **Carbohydrates**: Value `carbs`, unit **g**
   - **Total Fat**: Value `fat`, unit **g**

In **Settings → Health → Data Access & Devices → Shortcuts**, allow writing Weight, Dietary Energy, Protein, Carbohydrates and Total Fat.

On an iPhone, the app offers **Save to Apple Health** after a weigh-in. It sends today's weight, plus the totals of the day that just closed. Each closed day is sent once, so nothing is counted twice.

---

## Workouts the phone can't see

For swimming, football or a session without a watch, either tell any connected AI ("swam 40 minutes, moderate") or use **Log a workout** on the page. These count toward the maintenance estimate.

## What the maintenance estimate uses (kept private)

| Input | How it's used |
|---|---|
| Morning weigh-ins | A straight-line weight trend across the last 4 weeks (smooths out water swings) |
| Logged food | Average intake over the same span. Intake minus the trend's energy change (~7,700 kcal per kg, an approximation) shows what you actually burn. |
| Height, age, sex | Mifflin–St Jeor base metabolism, used while there's little logged data |
| Steps | Steps above ~3,000 count as walking (stride ≈ 41.5% of height, ~3 mph, Compendium MET 3.8) |
| Workouts | Duration × Compendium MET for the activity and intensity. Steps already counted for walking or running aren't counted twice. |
| Watch "active calories" | Stored, not used, because wrist calorie estimates often err by 20% or more |

The more days you log, the more the estimate trusts your real data over the formula (up to 85%).

It's never on the Today screen. You see it under Trends → Show my estimate, in the "How the day closed" card after each weigh-in, and as a small chip on each closed day. Connected AIs share it when you ask or at day close.
