# How Chop estimates calories and macros

Every AI that logs to Chop follows this method: the in-app AI, Claude, ChatGPT or Gemini through the connector, and the macro-food-log skill. The server does all the arithmetic. The AI's job is to pick the right food, the right amount, and the right rate.

## 1. Find the rate (stop at the first that fits)

1. **The saved food** in the person's library, matched by name or alias.
2. **Their own earlier logs** of the same food from the same vendor or brand. Reuse that rate.
3. **The pack's nutrition label**, using the per-100 g column.
4. **Food composition tables:** USDA FoodData Central (Foundation or SR Legacy); for Ghanaian and West African foods, the FAO/INFOODS West African Food Composition Table (2019).
5. **The brand's or restaurant's published nutrition.**
6. **A component build** (section 4).

Never make up a rate. If none of these fits, ask one short question, such as which brand it was or to see the label.

## 2. Match the food's state to the weight

- Weighed raw → raw rate. Weighed cooked → the cooked rate for the same method (boiled, fried, grilled, stewed).
- If the message doesn't say and it matters, ask "raw or cooked?" once.
- If only the other state's rate exists, convert with a cooking yield and say so. Meat and chicken keep about 70–75% of their raw weight when cooked (USDA Table of Cooking Yields for Meat and Poultry, 2014). Rice grows about 2.5–3 times. A rate per raw gram is always preferred.
- For fried foods, use a fried-food entry, which already includes the absorbed oil, rather than adding a guessed amount of oil to a raw rate.

## 3. Remove what isn't eaten

- **Bone-in meat:** edible = weight × (1 − bone share). Chop uses the person's own bone share (18.8% for Ishmael, from his weigh-ins) unless they give the bone weight.
- **Air-fryer drip that was weighed:** subtract it as pure fat (9 kcal per g).
- **Skin, peel, shells:** use a rate that matches what was eaten (with or without skin), or the table's edible-portion factor.

## 4. Mixed dishes (stews, jollof, waakye, loaded fries, sandwiches)

1. List the components with a share by weight. For example, loaded fries: fries 50%, chicken 30%, cheese 8%, sauces 12%.
2. Get each component's rate from section 1, then combine them into one per-100 g rate.
3. Write the shares in the food's source, so anyone can see what was assumed.
4. Ask about the main ratio only when a different answer would move the total by more than about 15%.
5. Save the dish as a food so the next log uses the same rate. Update it when the person corrects the mix.
6. Oil: Ghanaian stews and shito get most of their energy from oil. Use the saved rate rather than a plain tomato-sauce value.

### Dishes you cooked yourself: batch cooking (the most accurate way)
1. Weigh each ingredient raw as it goes into the pot. Skip water and salt.
2. When it's cooked, weigh the pot with the food and the empty pot. The difference is the cooked weight.
3. Chop adds up the ingredients and divides by the cooked weight to get a rate per 100 g (`build_recipe`, or Foods → Cook a batch). Water gained or lost in cooking is handled automatically.
4. Log each serving by its cooked weight. Cooking the same dish again updates its rate from that day; past days keep theirs.
5. Bone-in meat stays out of the pot calculation, because the bones would count in the cooked weight. Log the meat on its own.

## 5. Counts and portions

- Use the label's serving weight or the table's standard portion for "2 eggs" or "1 bag".
- For size-sensitive items (fruit, bread slices, pieces of meat), ask for grams or size once.

## 6. Reading labels

- Use the per-100 g column. If only per serving is given, divide by the serving's grams.
- "<0.5 g" or "trace" counts as 0.
- Check the energy using the Atwater factors (FAO, *Food energy: methods of analysis and conversion factors*, 2003): 4 × protein + 4 × carbs + 9 × fat (+ 2 × fibre, + 7 × alcohol) should be within about 10% of the label's kcal. If it isn't, keep the label kcal and macros and note the mismatch.

## 7. Check before logging

- Run the same energy check on any estimate.
- Make sure kcal per 100 g is plausible for the type of food:

| Food type | kcal per 100 g |
|---|---|
| Vegetables | 20–60 |
| Cooked starches | 100–180 |
| Lean meat and fish | 110–200 |
| Fried foods | 250–550 |
| Sweets | 350–550 |
| Nuts and peanut butter | 550–650 |
| Oil | 884 |

- Round kcal to whole numbers and macros to 0.1 g.

## 8. Say how sure it is

Tag every rate with where it came from:

- **label**
- **his logged rate**
- **db** (USDA or FAO)
- **est.** (a component build or a stand-in from a similar food)

Show `est.` in the reply and in the food's source, so it can be replaced when a label turns up.


## Eaten before? Use those figures first (17 Dec 2026)
Order for any food: saved library → **past meals** (things logged before but never saved, from the day logs) → label → USDA / FAO-WAFCT → component build.
- In-app AI: the parse prompt lists up to 60 past meals (per 100 g when weighed) and is told to reuse them before any estimate.
- MCP: `past_meals(query)` returns them; rule 1 says to call it when `search_foods` finds nothing.
- Different varieties are different foods ("white chocolate sauce" ≠ "Chocolate sauce"). The server re-checks any match where the user's words include one the saved name doesn't.
