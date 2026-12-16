# The maths in Chop, and where each number comes from

Each calculation below names its source. Peer-reviewed papers are listed first, then expert reports (FAO/WHO). Anything that is a design choice rather than a published value is labelled **design choice**, so you know exactly what isn't from a study.

## 1. Food

| Calculation | Formula | Source |
|---|---|---|
| Macros for an amount | rate ÷ basis × grams (or × count) | Arithmetic. The rates come from your labels, USDA FoodData Central, or the FAO/INFOODS West African Food Composition Table (2019). Each food shows which. |
| Bone-in chicken | edible = raw weight × (1 − bone share) | **Your own data**: 18.8% is the average of your past chicken weigh-ins. Override it with a measured bone weight. |
| Air-fryer drip | −9 kcal and −1 g fat per gram of drip | Atwater factor of 9 kcal/g for fat (Merrill & Watt, *Energy Value of Foods*, USDA Agriculture Handbook 74, 1955/1973). |

## 2. Resting energy (BMR)

**Mifflin–St Jeor:** men 10W + 6.25H − 5A + 5; women 10W + 6.25H − 5A − 161 (W kg, H cm, A years).

- Mifflin MD, St Jeor ST, et al. *Am J Clin Nutr* 1990;51:241–7.
- Systematic review: Mifflin–St Jeor was the most reliable equation, predicting RMR within 10% of measured in more people than any other, with the narrowest error range. Frankenfield D, Roth-Yousey L, Compher C. *J Am Diet Assoc* 2005;105:775–89.
- Limitation from the same review: individual errors still occur, which is why your logged data takes over (section 5).

## 3. Baseline daily expenditure (used while data is thin)

**BMR × 1.40.** PAL is total energy expenditure divided by BMR, and 1.40–1.69 is the "sedentary or light activity" band. Chop uses the bottom of that band and adds measured movement on top.

- FAO/WHO/UNU. *Human Energy Requirements*. Food and Nutrition Technical Report Series 1, Rome 2004, Table 5.3. This is an expert consultation report rather than a single paper.

**The 1.40 day assumes up to 5,000 steps.** Under 5,000 steps a day is the step-defined sedentary index.

- Tudor-Locke C, Craig CL, Thyfault JP, Spence JC. *Appl Physiol Nutr Metab* 2013;38:100–14.

## 4. Movement

### Steps above 5,000 → walking energy

1. **Distance** = extra steps × step length. Step length = 0.415 × height for men, 0.413 × height for women. Stride ÷ stature sits between about 0.41 and 0.45 in gait studies. The 0.415/0.413 working ratios are cited in the forensic gait literature, e.g. *Exploring the relationship between stride, stature and hand size for forensic assessment* (Univ. Southampton, peer-reviewed).
2. **Time** = distance ÷ 4.8 km/h. This is a **design choice**: a typical moderate pace, about 3 mph.
3. **Cost of walking:** 3.8 METs, from the 2024 Adult Compendium code 17190 (walking 2.8–3.4 mph, level, moderate pace). Herrmann SD, et al. *J Sport Health Sci* 2024;13:6–12.

### Workouts

The MET for the activity and effort comes from the 2024 Adult Compendium (same reference). For walking, running, hiking and stairs, only the part above walking is added, because the phone already counted those steps.

### Every activity is net of your own resting rate

A gross MET is converted with 1 MET = 3.5 ml O₂/kg/min ≈ 1.05 kcal/kg/h. Then your own resting kcal/h (Mifflin–St Jeor ÷ 24) is subtracted, instead of assuming 1 MET is your resting rate.

- The standard 3.5 ml/kg/min overestimated measured resting VO₂ by about 35% on average, and the conventional 1 kcal/kg/h overestimated resting energy expenditure by about 20%. Using measured or predicted RMR as a correction adjusts for individual differences. Byrne NM, Hills AP, Hunter GR, Weinsier RL, Schutz Y. *J Appl Physiol* 2005;99:1112–9.
- Corrected METs based on predicted RMR reduce misclassification compared with the standard 3.5. Kozey S, Lyden K, Staudenmayer J, Freedson P. *J Phys Act Health* 2010;7:508–16.

### What Chop does not use

Watch "active calories." In a validation of seven wrist devices, none got energy-expenditure error below 20% (Apple Watch had the lowest). Shcherbina A, et al. *J Pers Med* 2017;7:3. Steps and workout durations are used instead.

## 5. Maintenance from your own data (the main estimate)

### Intake-balance method

Maintenance ≈ average logged intake − (weight-trend slope × energy per kg of weight change).

- Validated as an inexpensive, accurate way to measure changes in free-living energy intake from repeated body weights. Sanghvi A, Redman LM, Martin CK, Ravussin E, Hall KD. *Am J Clin Nutr* 2015;102:353–8.
- Daily weights over more than 28 days were needed for a 95% CI under 300 kcal/day. Hall KD, Chow CC. *Am J Clin Nutr* 2011;94:66–74. So Chop:
  - looks back 35 days;
  - only calls its estimate "high confidence" once there are at least 28 logged days and 21 weigh-ins spanning 28+ days.

### Weight trend

A least-squares line through all your morning weigh-ins in the window. That is standard linear regression. Using the line rather than first-versus-last weight is a **design choice** to damp water swings.

### Energy in 1 kg of weight change

Chop does **not** use the fixed 7,700 kcal/kg (3,500 kcal/lb) rule. The rule ignores dynamic changes in energy balance (Hall KD, Chow CC. *Int J Obes* 2013;37:1614), and it overestimates the energy per kg for people with lower body fat (Hall KD. *Int J Obes* 2008;32:573–6).

Instead, Chop calculates it from your body composition:

- **Lean share of a weight change** = 10.4 ÷ (10.4 + fat mass in kg). Forbes GB. *Nutr Rev* 1987;45:225–31; refined in Hall KD. *Br J Nutr* 2007;97:1059–63.
- **Energy densities:** 39.5 MJ/kg for fat (9,441 kcal) and 7.6 MJ/kg for lean tissue (1,816 kcal). Hall KD 2008 (above); Hall KD, et al. *Lancet* 2011;378:826–37, web appendix.
- **Fat mass:** your body-fat % if you enter one; otherwise BF% = 1.20 × BMI + 0.23 × age − 10.8 × sex (1 = male) − 5.4, SEE ≈ 4.1%. Deurenberg P, Weststrate JA, Seidell JC. *Br J Nutr* 1991;65:105–14.

For you this comes out to about 6,310 kcal per kg, at about 19.5% estimated body fat.

### Blending with the formula (design choices, labelled)

- Your data's weight = logged days ÷ 28, capped at 85%. The rest comes from the formula estimate (sections 2–4).
- The range shown is ±150 (high), ±250 (medium) or ±350 (low) kcal. This is a **design choice** sized to the ±300 kcal confidence interval reported by Hall & Chow 2011.

### A given day (the day-close comparison)

Typical day + (that day's steps and workouts − your average steps and workouts). Days with no movement data are treated as a typical day.

## 6. Known limits (said plainly)

- **Logging accuracy:** the intake-balance method is only as good as the logging. Weighing food, as you do, is the best case.
- **Single days:** they are noisy because water, glycogen and gut contents move the scale. The day-close comparison is a pointer; the 35-day trend is the estimate.
- **Adaptation:** metabolic adaptation over long diets isn't modelled separately. Over a 35-day window it shows up in the intake-balance part.
- **Step-to-energy conversion:** this has the most assumptions (step length and pace). Its share of the estimate shrinks as logged days build up.
