# Chop: say what you ate, Chop does the maths

A food, weight and movement tracker that anyone can sign up to. Each person's log is private to their account. Every account can link several AIs, which take over from each other when one runs out. You can also log by chatting with Claude, ChatGPT or Gemini, and they all share the same history.

```
            ┌─ the Chop app (web, add to Home Screen) ─────────┐
 person ────┤  Claude / ChatGPT / Gemini chats (connector key) ├──► food-log server ──► Supabase database
            ├─ iPhone Shortcut (Apple Health, connector key) ──┤     (does all maths)     (one private log per account)
            └─ Android helper app (Health Connect, planned) ───┘
                                     │
                     the person's AI chain: Gemini → OpenAI → Claude → OpenRouter
                     (tried in their order; if one fails or runs out, the next one answers)
```

## What's in the folder

| Path | What it is |
|---|---|
| `supabase/migrations/20261216000000_schema.sql` | All tables. Row-level security is on with no policies, so only the server can read or write. |
| `supabase/seed_starter.sql` | The starter food library every new account gets |
| `supabase/seed_owner.sql` | Your own 25 days and 31 foods, copied into your account |
| `supabase/functions/food-log/index.ts` | The server: calculator, accounts, keys, AI failover, maintenance estimate, AI connector (MCP) |
| `docs/` | The app: `index.html`, `app.js`, `config.js` |
| `supabase/functions/chop-export/` | Returns everything a signed-in person logged, for the Excel and PDF export (You → Export your log) |
| `ESTIMATION.md` | How every AI estimates calories and macros for a food that isn't saved (sources, raw vs cooked, bones, mixed dishes, checks) |
| `SHORTCUTS.md` | The Chop Health iPhone Shortcut (steps in; weight and food out to Apple Health) |
| `android/BUILD-BRIEF.md` | Brief for the Android helper app (Health Connect), to build with Claude Code |
| `gpt/` | Schema and instructions for a ChatGPT custom GPT, plus instructions you can paste into any AI |
| `SCIENCE.md` | Every formula in the app with its peer-reviewed source, and which parts are design choices |

## Set it up (about 30 minutes)

### 1. Database (Supabase)

1. Create a free project at supabase.com and note the **Project ID** (the `xxxx` in `xxxx.supabase.co`).
2. In **SQL Editor**, run `schema.sql`, then `seed_starter.sql`.
3. Go to **Authentication → Sign In / Providers**. Email is on by default. Under **Authentication → URL Configuration**, add your app's address from step 3 as the **Site URL**, so confirmation links come back to the app.

### 2. Server

1. Go to **Edge Functions → Deploy a new function → Via editor**. Name it exactly `food-log`, paste `supabase/functions/food-log/index.ts`, and deploy. In the function's settings, turn **off** "Verify JWT" (the function checks sign-ins and keys itself).
2. In **Edge Functions → Secrets**, add:
   - `PROVIDER_SECRET`: a long random string. It encrypts everyone's AI keys. On a Mac you can generate one with `openssl rand -hex 32`. **Never change it later**, or saved AI keys stop working.
   - `DEFAULT_GEMINI_KEY` (optional): your own free Gemini key from aistudio.google.com. It's a shared last resort for anyone with no working AI of their own. Usage comes out of your key's free quota, so leave it out if you'll share the app widely.

### Deploying food-log
The Supabase connector accepts at most 64 KB per deploy, so `food-log/index.ts` is deployed as a comment-free build: `npx esbuild supabase/functions/food-log/index.ts --loader:.ts=ts --format=esm --target=es2022 --outfile=build/food-log/index.ts`, plus `env.ts` and `providers.ts` as they are. The readable source in the repo is the one to edit.

### 3. App (GitHub Pages)

1. Put your project URL and **anon public** key (Project Settings → API) into `docs/config.js`. Both are safe to publish.
2. Push `docs/` to a GitHub repository, then turn on **Settings → Pages** (main branch, root).
3. Open the page on your iPhone in Safari, then Share → **Add to Home Screen**. It opens full-screen like an app.
4. For password recovery, make sure the exact deployed app URL (for example `https://living-truth.github.io/chop/`) is allowed in Supabase **Authentication → URL Configuration → Redirect URLs** and is also the Site URL. In **Email Templates → Reset Password**, use the Supabase confirmation link (`{{ .ConfirmationURL }}`). Then use **Forgot password?** on the sign-in screen, open the email link and choose a new password. This uses Supabase Auth; no database migration or Edge Function deploy is needed. Test with a non-owner account before relying on recovery.

### 4. Your account and your history

1. Open the app, tap **Create an account** and confirm your email.
2. In `seed_owner.sql`, replace `OWNER_EMAIL` with that email, then run it in the SQL Editor. Your days, foods, targets and profile appear.
   - Ask Claude for a fresh `seed_owner.sql` first, so anything logged since today is included.

### 5. Chop's free AI (so anyone can use it without their own AI)

Make a free Gemini API key in Google AI Studio, then add it in Supabase under Edge Functions → Secrets as `DEFAULT_GEMINI_KEY`. Everyone without their own AI then gets Chop's free AI. Optional settings:
- `SHARED_AI_DAILY`: messages per person per day (default 40).
- `DEFAULT_GEMINI_MODELS`: comma-separated models, tried in order (default `gemini-3.8-flash,gemini-3.5-flash-lite`).

Free-tier limits apply per Google project, and Google may use free-tier messages to improve its products. The app says so in You → AI agents.

### 5b. Link your AIs (in the app: You → AI agents)

Add as many as you like, then set the order with **Move up**. Chop tries the first one; if it errors or runs out, it tries the next, and the next. A preview shows which AI read your food.

| Provider | Where to get a key | Default model (you can type a newer one) |
|---|---|---|
| Google Gemini | aistudio.google.com (has a free tier) | gemini-2.5-flash |
| OpenAI | platform.openai.com | gpt-4.1-mini |
| Anthropic | console.anthropic.com | claude-haiku-4-5 |
| OpenRouter | openrouter.ai (one key, many models) | openrouter/auto |

These API keys are separate from the ChatGPT, Gemini and Claude chat subscriptions. Gemini's free tier is enough for one person's logging. Model names change often; if one stops working, its row shows the error and you can type the current model name.

### 6. Chat with your log from Claude, ChatGPT and Gemini

In the app, go to **You → New connection key**, with one key per app. Each shows a connector address once: `https://xxxx.supabase.co/functions/v1/food-log/mcp?key=fl_…`

- **Claude:** Settings → Connectors → Add custom connector → paste the address.
- **Gemini:** on gemini.google.com, go to Settings → Connected apps → Add a custom app → paste the address. Keep Activity must be on.
- **ChatGPT:** Developer mode → add a custom MCP server. If writing is blocked on your plan, make a custom GPT with `gpt/openapi.yaml`, using an API-key header `x-api-key` with your key.

All three read and write the same log. When one runs out mid-day, carry on in another. Paste `gpt/instructions.md` into ChatGPT or Gemini so they follow the same rules.

### 7. Phone health data

**iPhone:** in the app, You → Apple Health → **1. Add** then **2. Connect**. Details in `SHORTCUTS.md`.

**Android:** Health Connect (Android's health store) has no web access, so a web app can't read steps or write weight there. The plan is a small helper app, specified in `android/BUILD-BRIEF.md`. It uses the same `chop-health` endpoint and confirm-after-write flow as the iPhone shortcut. Once its download link is in `docs/config.js` (`androidHelperUrl`), the Install and Connect buttons in You → Health Connect switch on. Until then, Android users add steps by hand with **Add steps** on Today.

**Laptop:** shows the phone's connection status. Steps can be added by hand.

## Sharing it with someone

Send them the app link. They create their own account, get the starter food list, link their own AIs and keys, and set their own targets. Nobody can see anyone else's log: every request is checked against the signed-in account or that person's connection key.

## Maintenance, and how it's shown

- It's never on the Today screen. **Trends → Show my estimate** reveals it on purpose.
- When a day closes at your morning weigh-in, it gets its own estimate (using that day's steps and workouts). The **How the day closed** card then shows how far above or below it you were, along with your total and the overnight weight change.
- **Days** shows a small chip with each closed day's difference from maintenance.
- The method is in `SCIENCE.md`. In short:
  - Logged intake minus your weight trend × the energy in a kg of weight change. The kg value is calculated from your body composition rather than the fixed 7,700.
  - Blended with Mifflin–St Jeor × PAL 1.40, plus steps above 5,000 and Compendium-rated workouts, each net of your own resting rate.
  - Wrist "active calories" aren't used.
- The connector tells AIs to share it only when asked, or at day close.

## Eating-disorder-friendly choices

- No red warnings, streaks or praise. Going over a goal is shown neutrally: the ring keeps going in a deeper shade.
- Workouts appear as minutes and steps, never as calories burned.
- **Calm mode** (You → Calm mode) hides the numbers on Today and shows the rings and percentages only.

## Safety notes

- Connection keys are stored only as a hash. If a key leaks, revoke it in the app.
- AI keys are encrypted with `PROVIDER_SECRET` and never sent back to the app.
- Supabase pauses free projects after a quiet week. Daily use keeps it awake, and Restore brings it back with data intact.
