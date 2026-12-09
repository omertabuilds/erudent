# Medicine section (v0)

Status: **data layer + content only. Nothing medicine is served to players yet.**
Branch `night/med-2026-12-09`. Math is untouched apart from an explicit `discipline = 'math'` filter in its pickers.

## What exists

| Piece | Where | What it does |
|---|---|---|
| Discipline list | `supabase/migrations/20261209120000_disciplines.sql`, `src/lib/disciplines.ts` | `disciplines` table + `questions.discipline` (default `'math'`). One row / one line per discipline, so the code branch can add `'code'` the same way without conflicts. Duels and practice now pick `discipline = 'math'` only. |
| Medicine discipline | `20261209130000_discipline_medicine.sql`, `DISCIPLINES` | Inserts `medicine`. `live: false`; flag `NEXT_PUBLIC_FEATURE_MEDICINE=1` (default off). `isDisciplineEnabled()` / `enabledDisciplines()` read it. No UI uses it yet. |
| Multiple choice | `20261209140000_multiple_choice.sql` | `questions.choices` (jsonb, 4–5 non-empty strings) and `questions.subtopic`. `answer` = 1-based index of the best option (`'3'`), so `normalize_answer`, `submit_answer` and `record_practice` work unchanged. Medicine questions must have choices. |
| Topic tree + format rules | `src/lib/medicine.ts` | `MEDICINE_TREE`, `MEDICINE_TOPICS`, `MEDICINE_LINKS`, `medicineQuestionProblems()`, `toQuestionRow()`. |
| Mastery | `src/lib/mastery.ts` | `topicStats(rows, MEDICINE_TOPICS)` builds the medicine map. Default stays math. |
| Question bank | `supabase/questions/medicine-practice-v0.json` | 60 original questions, all `Status: Draft`, `Pool: practice`. |
| Importer | `scripts/import-questions.ts --file` | Validates a bank file and upserts it. Drafts load inactive. |
| Tests | `tests/medicine.test.ts`, `tests/db/disciplines.test.ts`, `tests/db/multiple_choice.test.ts`, `tests/db/medicine_bank.test.ts` | Tree, format checks, bank validity, schema constraints, and that no non-math question reaches math duels or practice. |

Migrations are **files only**. None were applied to any Supabase project.

## Topic tree (mastery)

Mastery is per topic (the map's nodes). Subtopics label questions for later drill-down views.

| Topic | Subtopics |
|---|---|
| Biochemistry | Amino Acids & Proteins · Enzymes & Kinetics · Carbohydrate Metabolism · Lipid Metabolism · Bioenergetics & Oxidative Phosphorylation · Nucleic Acids |
| Cell & Molecular Biology | Cell Structure & Organelles · Membranes & Transport · Cell Cycle & Division · Gene Expression · Cell Signaling · Lab Techniques |
| Physiology | Cardiovascular · Respiratory · Renal · Acid-Base · Gastrointestinal · Endocrine · Nervous System · Musculoskeletal · Immune |
| Anatomy | Thorax & Heart · Abdomen & Pelvis · Upper & Lower Limb · Head, Neck & Neuroanatomy · Histology · Embryology |
| Pharmacology | Pharmacokinetics · Pharmacodynamics · Autonomic Drugs · Antimicrobials · Toxicology & Antidotes |
| Microbiology | Bacteriology · Virology · Mycology & Parasitology · Microbial Genetics · Sterilization & Infection Control |
| Genetics | Mendelian Inheritance · Pedigrees & Risk · Population Genetics · Mutations & DNA Repair · Chromosomal Disorders |
| Biostatistics & Epidemiology | Test Characteristics · Study Design · Measures of Risk · Bias & Confounding · Hypothesis Testing |
| Psychology & Sociology | Sensation & Perception · Learning & Memory · Cognition & Development · Social Psychology · Social Structure & Demographics |

Map links (prerequisites): Biochem–Cell/Mol, Cell/Mol–Genetics, Cell/Mol–Physiology, Anatomy–Physiology, Physiology–Pharmacology, Microbiology–Pharmacology, Biostats–Psych/Soc.

Topic names must not match math topic names, because `get_mastery` groups by topic name (a test checks this).

## Question format

- Single best answer, 4–5 options, no "all/none of the above".
- Short clinical or experimental vignettes are fine: at most **90 words** in the prompt and **20 words** per option. Duels give 5 minutes for 3 questions, so each question has to be answerable in about a minute.
- `Solution` explains why the answer is right and the main distractors wrong. `Reference` names the principle or standard source it rests on, and is appended to the stored solution as `Source: …`.
- Difficulty maps to tiers: Easy → 1–2 (Novice/Apprentice), Medium → 3–4 (Scholar/Savant), Hard → 5–6 (Sage/Erudite).
- File fields match the Notion banks (`Question`, `Answer`, `Solution`, `Topic`, `Tier`, `Status`) plus `ID`, `Pool`, `Subtopic`, `Difficulty`, `Choices`, `Reference`. `Answer` is a letter in the file and is stored as a 1-based index.

```json
{
  "ID": "MED-024", "Status": "Draft", "Pool": "practice",
  "Topic": "Physiology", "Subtopic": "Renal", "Difficulty": "Hard", "Tier": 5,
  "Question": "Inulin is freely filtered … What is the glomerular filtration rate?",
  "Choices": ["7.5 mL/min", "30 mL/min", "60 mL/min", "120 mL/min", "240 mL/min"],
  "Answer": "D",
  "Solution": "Clearance = (U × V)/P = …",
  "Reference": "Renal clearance."
}
```

## The v0 bank (60 questions)

| Topic | Count |
|---|---|
| Physiology | 9 |
| Biochemistry | 8 |
| Cell & Molecular Biology | 7 |
| Genetics | 7 |
| Anatomy | 6 |
| Pharmacology | 6 |
| Microbiology | 6 |
| Biostatistics & Epidemiology | 6 |
| Psychology & Sociology | 5 |

Difficulty: 17 Easy, 30 Medium, 13 Hard. All are original, standard MCAT/pre-med material. Each answer was checked twice: once while writing, and again by answering the questions without the key and comparing with it (60/60 matched). One option that could be argued (actor–observer bias in MED-058) was replaced. Answer positions were then shuffled with a fixed seed, and a check confirmed every key still points to the same verified option.

**They still need a human review before going live.** Everything is `Draft`, so it loads inactive and is never served. To publish a question, change it to `Approved` after review. Ranked use needs separate human approval in the Notion Question Bank. The file importer refuses `Pool: ranked`.

## How to import

```bash
# Check the file. Needs no keys and touches nothing.
npm run import-questions -- --file supabase/questions/medicine-practice-v0.json --dry

# Load into the Supabase project in .env.local (use erudent-dev first). Apply the 3 migrations there first.
npm run import-questions -- --file supabase/questions/medicine-practice-v0.json
```

One problem anywhere in the file stops the whole load. Rows are keyed `notion_id = 'file:MED-001'`, so re-running updates them in place. The Notion import (`npm run import-questions`) is unchanged.

## Next steps

1. **Review the 60 drafts** (ideally with someone pre-med or med) and flip the approved ones to `Approved`.
2. **Serve choices**: return `choices` (never `answer`) from `next_practice_question` and `get_match`, and add tests that no answer leaks.
3. **Discipline-aware practice**: add a `p_discipline` parameter to `next_practice_question` and `pick_practice_question`, and keep practice state per discipline (level and streak are math-only today).
4. **Per-discipline Elo and queues**: ticket T-51 (subject framework). Until it lands, medicine stays practice-only.
5. **UI (Eliam)**: enable the Medicine arena tab on `/play` when `isDisciplineEnabled("medicine")`, add a multiple-choice answer control in `PracticeRoom`, and add a medicine `MasteryMap` using `MEDICINE_TOPICS` / `MEDICINE_LINKS`.
6. **More content**: about 25 per topic, for at least 3 per tier per topic. Then a ranked bank in Notion with a `Choices` property (the Notion importer would need to read it), or medicine drafting in the question generator (T-60/T-65 pattern: two independent solves before a draft is saved).
7. **Merge with the code branch**: both branches add disciplines the same way, one `insert` migration and one `DISCIPLINES` line each. If `code` also ships a `*_disciplines.sql`, keep one: both are idempotent and identical in effect.
