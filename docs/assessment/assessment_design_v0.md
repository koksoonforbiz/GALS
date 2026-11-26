# GALS Prompting course — pre/post assessment design (draft v0)

Nov 25, 2026 · @Jasper

**Draft v0 — pending SME review and pilot.** No item, form or score described here has been validated. This document specifies the KC-tagged pre-test and the matched post-test battery (immediate post-test, delayed retention form at day 7–14, and a separately scored near-transfer subscale) for WP8.1.

## 1. KC map and Q-matrix

The course is mapped to **84 KCs: 73 targets and 11 prerequisites**, joined by 131 proposed prerequisite edges (69 necessary, 62 helpful). The full map, the edge list for the G-1 check, the Q-matrix rules and the list of course material that items must not reuse are in the [KC map workbook](https://claude.ai/artifact/4LrBdLkDgQgNBQ7wFjhBp7).

| Tier | Targets | Prerequisites | What it means |
| --- | --- | --- | --- |
| Core | 40 | 7 | In scope for testing |
| Standard | 30 | 4 | Tracked in GALS; assessed only in module checks |
| Supporting | 3 | 0 | Tracked for tutoring; not scored |

**Decisions recorded at Checkpoint 1 (25 Nov 2026)**

- Only Core KCs are tested. Within Core, the pre/post battery uses a fixed set of 10 target KCs plus the 7 Core prerequisites (§2). The other 30 Core targets are measured in the end-of-module checks (WP8 outcome level 3), so the battery stays short and fixed-form.
- The Core and Standard tiers are accepted as drafted.
- WP4 G-2 depth ≤ 4 applies to necessary edges only (the probing graph). The map meets it: the longest chain is 4.
- Drafted misconceptions (60 of 172) may be used as distractor sources, ranked below course-sourced ones. Each one stays flagged in the item bank and is kept only if the pilot shows it works (chosen by ≥ 5% of learners, and more often by low scorers).
- S1.K8 (data-handling check) stays a Standard KC, assessed in the Session 1 module check. The image KCs (S8.K8, S8.K9) are outside the battery: they depend heavily on the model, and only a small part of the course covers them.

**Q-matrix rules.** Each item loads on 1–3 KCs. Prerequisite KCs appear only on single-KC items. In the battery, every item outside the T-near subscale loads on exactly one KC. This makes per-KC priors and backward probing direct, and leaves the multi-KC families to T-near.

## 2. Blueprint

The battery tests **10 target KCs and the 7 Core prerequisites**, through a bank of **146 items, 98% of them scored deterministically**. Each KC has three isomorph sets. Set 1 sits one SOLO level below the target, so the pre-test is not all floor. Sets 2 and 3 sit at the target (relational) level, which leaves headroom at post-test.

**Why these 10.** At least one per session, and two from Sessions 2 and 4, which carry the most course time. Each is its session's integrating or diagnostic skill. None is flagged High for model-dependence, every one can be scored deterministically, and each anchors a T-near family.

**Target KCs** (SOLO: M = multistructural, R = relational)

| KC | What it tests | Set 1 (M) | Set 2 (R) | Set 3 (R) | Core prerequisites linked |
| --- | --- | --- | --- | --- | --- |
| S1.K4 | What the model sees: one shared budget; the application decides what goes in | SELECT | VERIFY | SELECT | — |
| S2.K4 | Stating purpose and reader implies several requirements | SELECT | VERIFY | SELECT | — |
| S2.K9 | Rewrite a vague request into the shortest adequate prompt | SELECT (best revision) | FIX | SELECT (best revision) | — |
| S3.K6 | Choose examples: full label coverage, borderline cases, realistic inputs | SELECT | VERIFY | SELECT | — |
| S4.K4 | Find the first wrong step in a worked solution and name the error | VERIFY | VERIFY | VERIFY | — |
| S4.K8 | Choose single chain, majority vote or tree search by failure and cost | SELECT | SELECT | VERIFY | — |
| S5.K7 | Classify a structured-output failure (syntax / structure / content) and its fix | SELECT | SELECT | VERIFY | P.K6 |
| S6.K8 | Small samples: a small difference may be noise | SELECT | VERIFY | SELECT | P.K1, P.K2 |
| S7.K2 | Trace a wrong grounded answer to the stage that failed | SELECT | SEQUENCE | SELECT | — |
| S8.K5 | Defence layers: which lower the odds, which limit the damage | SELECT | SELECT | SELECT | P.K9 |

**Prerequisite KCs** (P.K1, P.K2, P.K3, P.K5, P.K6, P.K7, P.K9): set 1 SELECT at unistructural level, set 2 SELECT at multistructural, set 3 VERIFY at multistructural. They appear on the pre-test only, so they need forms A and B but not C.

**T-near families** (scenario items, two-tier select, loading on 2–3 Core KCs each): F01 vague workplace request (S2.K4, S2.K9) · F03 example set for a classifier (S3.K6, S3.K2, S3.K3) · F05 choose a reasoning method (S4.K8, S4.K6, S4.K7) · F07 route a structured-output failure (S5.K7, S5.K9) · F10 trace a grounded answer (S7.K2, S7.K3, S7.K6) · F13 bound an injection (S8.K5, S8.K6, S8.K1) · F14 long-document set-up (S1.K4, S1.K5), held in reserve. Two forms, T1 and T2, with 7 scenarios each: 6 administered and F14 in reserve.

**Formats.** SELECT: four options, one key. VERIFY: two-tier, first “is this correct?”, then “which reason?” from four; it scores 1 only if both are right. SEQUENCE: put 4–5 steps in order; 2 for the exact order, 1 for one adjacent swap. FIX: a short rewrite of a flawed prompt, scored 0–3 on an anchored rubric by two raters. SCENARIO: T-near only. Every selected-response item also offers “I haven't learned this yet” and a 1–4 confidence rating.

| Bank part | KCs | Sets | Forms | Items |
| --- | --- | --- | --- | --- |
| Target KCs | 10 | 3 | A, B, C | 90 |
| Prerequisite KCs | 7 | 3 | A, B | 42 |
| T-near scenarios | 7 families | 1 | T1, T2 | 14 |
| **Total** |  |  |  | **146** (3 FIX, all others deterministic) |

If you want more constructed responses for depth, a FIX version of set 3 for S3.K6 and S7.K2 would add 6 items and about 4 rater-minutes per learner, and the bank would stay above 90% deterministic.

## 3. Administration design

The recommendation is **fixed forms**: everyone who takes a given form sees the same items. Learners are randomised to A→B or B→A for pre/post, and everyone takes C at day 7–14. At planning times, every occasion fits its budget for a typical learner. The delayed form and the T-near block reach their WP8.1 reliability targets only if items correlate better than is typical (gaps G1–G2 below).

| Occasion | When | Form | What each learner gets | Items | Median time (slower 40+ learner) | Reliability, mean inter-item r = .10 / .15 / .20 |
| --- | --- | --- | --- | --- | --- | --- |
| Pre-test | Week 0 | A or B (random) | All 7 prerequisites × sets 1–2; a random half (5) of the target KCs × set 1 | 19 | 17.3 min (23.3) | .68 / .77 / .83 |
| Immediate post | After Session 8 | The other of A/B | All 10 target KCs × sets 1–2 (1 FIX) | 20 | 24.3 min (32.9) | .69 / .78 / .83 |
| Delayed retention | Day 7–14 | C | All 10 target KCs × set 3, plus set 2 for 3 KCs | 13 | 16.1 min (21.7) | .59 / .70 / .76 |
| T-near | Day 7–14, its own block | T1 | 6 scenarios | 6 | 11.0 min (14.9) | .40 / .51 / .60 |

Held in reserve to replace items that fail item analysis: set 3 of forms A and B, set 1 of form C, and form T2.

**How the pre-test half is drawn.** Each learner's five pre-tested target KCs are drawn at random, with two constraints. S2.K4 and S2.K9 stay together, because one is a helpful prerequisite of the other. Each half holds 3 KCs from Sessions 1–4 and 2 from Sessions 5–8. This keeps spillover between related KCs from blurring the testing-effect contrast (Annex B, WP7.1 note).

**Same items, one structure.** A learner's pre-test item for a KC is set 1 of one form, and their post-test item is set 1 of the other form: the same structure in a new scenario. Gain on set 1 is therefore a like-for-like comparison, and set 2 adds relational-level headroom at post-test. No item appears on both a learner's pre-test and post-test.

**Assumptions behind the numbers.** Planning item times: prerequisite SELECT 40–45 s; target SELECT 55 s; VERIFY or SEQUENCE 70 s; FIX 150 s; scenario 100 s; plus 2½ min for instructions, a practice item and the closing self-declaration. The slower learner is the median × 1.35. Reliability uses Spearman–Brown with a mean inter-item correlation of .10–.20, typical for short knowledge tests that span several KCs. All of these are replaced by pilot and W1 values.

### Why fixed forms, not matrix sampling

|  | Fixed battery (recommended) | Matrix sampling across all 40 Core targets |
| --- | --- | --- |
| Items per learner per occasion | The same as here (time-bound) | The same as here (time-bound) |
| Responses per item per 6-month window (N = 80–120) | 40–60 | 10–15 |
| Form reliability (H1) | Coefficient omega per form, directly | Needs IRT and marginal reliability; unstable at this N |
| Equating A↔B | Random groups at each occasion; linear now | Needs a linked IRT calibration across booklets |
| DIF by age and language | Feasible once pooled (about 50 per band) | Not estimable within a window |
| Per-learner KC priors | 5 targets + 7 prerequisites measured; the rest inferred | About the same: time caps items per learner either way |
| Bank to write | 146 items | About 430 items |

Matrix sampling would buy breadth only at the cohort level, and only after pooling 3–4 windows. Fixed forms answer WP8.1 RQ1–RQ5 within W1–W2. The 30 Core targets outside the battery get KC-level evidence from the end-of-module checks and GALS mastery tracking.

### The two pre-test designs

|  | WP8.1 as written: random half of all 17 KCs | Your preferred design: all prerequisites + random half of targets |
| --- | --- | --- |
| Pre-test length | \~12 items, 12.3 min (16.7) | 19 items, 17.3 min (23.3) |
| Reliability as a covariate (r = .10 / .15) | .57 / .68 | .68 / .77 |
| Prerequisite profile for backward probing | Half missing for each learner; GALS must probe them live | Complete for every learner |
| Per-KC priors | 5 targets + about 3.5 prerequisites per learner | 5 targets + 7 prerequisites per learner |
| Testing effect (H3) | Estimable for targets; for prerequisites too, but no prerequisite outcome exists to use it on | Estimable for targets, which is all H3 needs |
| What H3 then means | Effect of pre-testing a KC, with its prerequisites pre-tested or not | Effect of pre-testing a target KC when its prerequisites were pre-tested for everyone |
| Bias risk | Spillover from pre-tested prerequisites to their targets differs between halves | Prerequisite exposure is the same for every target, so it cannot bias the contrast |
| Covariate measurement-error correction (§6) | Larger correction; wider intervals | Smaller correction |

**Recommendation: your preferred design.** It costs 5 minutes and gives a more reliable covariate, complete probing starts, and a cleaner H3. It changes the WP8.1 study card, so it should be logged as a change request (proposed CHANGE-v1.2-WP8g). If the pilot median pre-test time exceeds 18 minutes, drop to one item per prerequisite KC (12 items, about 13 min). That keeps the complete prerequisite profile at a lower covariate reliability.

### Gaps to resolve

- **G1. Delayed form reliability.** At 13 items, the delayed form reaches the WP8.1 target (omega ≥ .70) only if items inter-correlate at .15 or more. Options: accept the risk and add set-2 items for more KCs if the pilot shows lower values (each item adds about 70 s); or raise the delayed budget to 22 minutes (16 items).
- **G2. T-near reliability and time.** Six scenarios reach omega .60 only if items inter-correlate at .20, and the brief gives T-near no time budget. Proposed: an 11-minute T-near block in module 6, alongside the delayed form, which makes the module-6 sitting about 27 minutes. A second T-near form (T2) at the 6–8-week follow-up would add precision.
- **G3. Form correlation (H1).** In a counterbalanced design no learner takes A and B in one sitting, so “forms correlate ≥ .70” cannot be estimated from course data. Options: a calibration group of about 40 working adults, outside the course, takes A and B in one sitting (about 45 minutes, paid); or H1 is restated as equivalence of A and B in randomly equivalent groups (TOST at ± 0.20 SD), which WP8.1 already plans.

## 4. Cognitive diagnosis (WP4 G-3): what to use instead of G-DINA

**G-DINA cannot be fitted to this course at its sample size, so G-3 should be replaced by three checks that work with about 100 learners.**

**What G-DINA does.** It sorts each learner into a mastery profile: for every KC, mastered or not. With K KCs there are 2^K possible profiles. It also estimates, for every item, the chance of a right answer under each combination of the KCs that item needs. Q-matrix validation (PVAF) asks whether an item would fit better if tagged to other KCs.

**Why it fails here.**

- **Too many profiles.** With 84 KCs there are about 10^25 possible profiles. Even the 10 battery targets give 1,024 profiles, against 80–120 learners per window. Most profiles would have no learner in them.
- **Too few responses per item.** Each item version is answered by about 40–60 learners per window. Item parameters, and the PVAF statistics built on them, would be noise, and the method would suggest Q-matrix changes that are artefacts of the sample.
- **Little left to validate.** In the battery, every item outside T-near loads on a single KC, and Q-matrix validation mainly earns its keep on items that combine KCs.
- How large N must be for a given number of KCs depends on item quality and model form. Published simulations mostly use several hundred learners or more with a handful of attributes, but I have not checked a specific threshold \[VERIFY\]. That is a question to answer by simulation (WP4 §4.5 already plans parameter recovery), not by assumption.

**What to do instead** (proposed change to OUT\_05 §5.2.1, CHANGE-v1.2-WP4d):

1. **G-3a: item–KC fit at this N.** Each item should correlate more with the other items of its own KC than with items of other KCs, and should fit a Rasch model within its form (infit and outfit 0.7–1.3). Items that fail go back to SME review.
2. **G-3b: a small-block CDM, only if simulation supports it.** Fit DINA or G-DINA to one session block at a time (2–4 KCs, using module-check items that combine KCs), pooled over W1–W3. Do this only after a parameter-recovery simulation at the pooled N shows that the attribute classifications are recovered.
3. **Keep G-1 and G-4 as written.** Two-rater SME review of edges, and the prerequisite → target odds-ratio test, are the checks that matter most for backward probing. Both work at this N.

## 5. Bias controls

To be written at Stage 4.

## 6. Scoring and analysis

To be written at Stage 5.

## 7. Validation plan

To be written at Stage 5.

## 8. Decisions needed at Checkpoint 2

- [ ] D1. Accept a fixed battery of 10 target KCs plus 7 prerequisites, and the 10 chosen (§2)?
- [ ] D2. Adopt your preferred pre-test design, and log it as CHANGE-v1.2-WP8g against WP8.1?
- [ ] D3. Delayed form (G1): 13 items in 16 minutes, accepting the reliability risk, or 16 items in about 22 minutes?
- [ ] D4. T-near (G2): an 11-minute block in module 6, making that sitting about 27 minutes?
- [ ] D5. Form correlation (G3): a calibration group of about 40 adults taking A and B together, or restate H1 as equivalence?
- [ ] D6. Replace G-DINA Q-matrix validation with the checks in §4 (CHANGE-v1.2-WP4d)?
- [ ] D7. Optional: add FIX versions of set 3 for S3.K6 and S7.K2?
