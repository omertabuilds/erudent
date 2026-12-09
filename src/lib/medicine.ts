/**
 * Medicine: topic tree for mastery, and the question format.
 *
 * MCAT / pre-med first. Mastery is tracked per topic (the map's nodes); subtopics label
 * questions so later views can drill down. Topic names must not collide with math topics:
 * get_mastery groups by topic name.
 */

export const MEDICINE_TREE = {
  Biochemistry: [
    "Amino Acids & Proteins",
    "Enzymes & Kinetics",
    "Carbohydrate Metabolism",
    "Lipid Metabolism",
    "Bioenergetics & Oxidative Phosphorylation",
    "Nucleic Acids",
  ],
  "Cell & Molecular Biology": [
    "Cell Structure & Organelles",
    "Membranes & Transport",
    "Cell Cycle & Division",
    "Gene Expression",
    "Cell Signaling",
    "Lab Techniques",
  ],
  Physiology: [
    "Cardiovascular",
    "Respiratory",
    "Renal",
    "Acid-Base",
    "Gastrointestinal",
    "Endocrine",
    "Nervous System",
    "Musculoskeletal",
    "Immune",
  ],
  Anatomy: [
    "Thorax & Heart",
    "Abdomen & Pelvis",
    "Upper & Lower Limb",
    "Head, Neck & Neuroanatomy",
    "Histology",
    "Embryology",
  ],
  Pharmacology: ["Pharmacokinetics", "Pharmacodynamics", "Autonomic Drugs", "Antimicrobials", "Toxicology & Antidotes"],
  Microbiology: [
    "Bacteriology",
    "Virology",
    "Mycology & Parasitology",
    "Microbial Genetics",
    "Sterilization & Infection Control",
  ],
  Genetics: [
    "Mendelian Inheritance",
    "Pedigrees & Risk",
    "Population Genetics",
    "Mutations & DNA Repair",
    "Chromosomal Disorders",
  ],
  "Biostatistics & Epidemiology": [
    "Test Characteristics",
    "Study Design",
    "Measures of Risk",
    "Bias & Confounding",
    "Hypothesis Testing",
  ],
  "Psychology & Sociology": [
    "Sensation & Perception",
    "Learning & Memory",
    "Cognition & Development",
    "Social Psychology",
    "Social Structure & Demographics",
  ],
} as const satisfies Record<string, readonly string[]>;

export type MedicineTopic = keyof typeof MEDICINE_TREE;

/** Mastery map topics for medicine, in map order. */
export const MEDICINE_TOPICS = Object.keys(MEDICINE_TREE) as MedicineTopic[];

/** Prerequisite links drawn between medicine topics on the mastery map. */
export const MEDICINE_LINKS: [MedicineTopic, MedicineTopic][] = [
  ["Biochemistry", "Cell & Molecular Biology"],
  ["Cell & Molecular Biology", "Genetics"],
  ["Cell & Molecular Biology", "Physiology"],
  ["Anatomy", "Physiology"],
  ["Physiology", "Pharmacology"],
  ["Microbiology", "Pharmacology"],
  ["Biostatistics & Epidemiology", "Psychology & Sociology"],
];

// ---------------------------------------------------------------------------
// Question format
// ---------------------------------------------------------------------------

export const DIFFICULTIES = ["Easy", "Medium", "Hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** Tiers (1 Novice … 6 Erudite) each difficulty may use. */
export const DIFFICULTY_TIERS: Record<Difficulty, readonly number[]> = {
  Easy: [1, 2],
  Medium: [3, 4],
  Hard: [5, 6],
};

export const LETTERS = ["A", "B", "C", "D", "E"] as const;

/**
 * Duels give 5 minutes for 3 questions, so a question must read and answer in about a minute.
 * These caps keep vignettes short.
 */
export const MAX_PROMPT_WORDS = 90;
export const MAX_CHOICE_WORDS = 20;

/** One question as written in a bank file (field names match the Notion banks: Question, Answer, ...). */
export type MedicineQuestionFile = {
  ID: string; // stable, e.g. "MED-001"
  Status: "Draft" | "Approved";
  Pool: "practice" | "ranked";
  Topic: string;
  Subtopic: string;
  Difficulty: string;
  Tier: number;
  Question: string;
  Choices: string[];
  Answer: string; // letter of the single best answer, e.g. "C"
  Solution: string; // why the answer is right and the others wrong
  Reference: string; // what the answer rests on (principle / standard source)
};

/** A row for public.questions. */
export type QuestionRow = {
  notion_id: string;
  discipline: "medicine";
  pool: "practice";
  tier: number;
  topic: string;
  subtopic: string;
  prompt: string;
  choices: string[];
  answer: string; // 1-based index
  solution: string;
  active: boolean;
};

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Everything wrong with one question, or [] if it's fine. */
export function medicineQuestionProblems(q: MedicineQuestionFile): string[] {
  const p: string[] = [];
  if (!/^MED-\d{3,}$/.test(q.ID ?? "")) p.push(`bad ID "${q.ID}"`);
  if (q.Status !== "Draft" && q.Status !== "Approved") p.push(`status "${q.Status}" isn't Draft or Approved`);
  if (q.Pool !== "practice") p.push("file questions are practice-only (ranked needs human approval in the Question Bank)");
  const subs = (MEDICINE_TREE as Record<string, readonly string[]>)[q.Topic];
  if (!subs) p.push(`unknown topic "${q.Topic}"`);
  else if (!subs.includes(q.Subtopic)) p.push(`subtopic "${q.Subtopic}" isn't under ${q.Topic}`);
  if (!(DIFFICULTIES as readonly string[]).includes(q.Difficulty)) p.push(`difficulty "${q.Difficulty}"`);
  else if (!DIFFICULTY_TIERS[q.Difficulty as Difficulty].includes(q.Tier))
    p.push(`tier ${q.Tier} doesn't fit ${q.Difficulty} (${DIFFICULTY_TIERS[q.Difficulty as Difficulty].join(" or ")})`);
  if (!q.Question?.trim()) p.push("no question text");
  else if (words(q.Question) > MAX_PROMPT_WORDS) p.push(`question is ${words(q.Question)} words (max ${MAX_PROMPT_WORDS})`);
  if (!Array.isArray(q.Choices) || q.Choices.length < 4 || q.Choices.length > 5) p.push("needs 4–5 choices");
  else {
    if (q.Choices.some((c) => typeof c !== "string" || !c.trim())) p.push("empty choice");
    if (new Set(q.Choices.map((c) => String(c).trim().toLowerCase())).size !== q.Choices.length) p.push("duplicate choices");
    if (q.Choices.some((c) => words(String(c)) > MAX_CHOICE_WORDS)) p.push(`a choice is over ${MAX_CHOICE_WORDS} words`);
    if (q.Choices.some((c) => /\b(all|none) of the above\b/i.test(String(c)))) p.push("no all/none of the above (single best answer)");
    const i = LETTERS.indexOf(q.Answer as (typeof LETTERS)[number]);
    if (i < 0 || i >= q.Choices.length) p.push(`answer "${q.Answer}" isn't one of the choice letters`);
  }
  if (!q.Solution?.trim()) p.push("no solution");
  if (!q.Reference?.trim()) p.push("no reference");
  return p;
}

/** File question → database row. Only Approved questions are active; Drafts load hidden. */
export function toQuestionRow(q: MedicineQuestionFile): QuestionRow {
  return {
    notion_id: `file:${q.ID}`,
    discipline: "medicine",
    pool: "practice",
    tier: q.Tier,
    topic: q.Topic,
    subtopic: q.Subtopic,
    prompt: q.Question.trim(),
    choices: q.Choices.map((c) => c.trim()),
    answer: String(LETTERS.indexOf(q.Answer as (typeof LETTERS)[number]) + 1),
    solution: `${q.Solution.trim()}\n\nSource: ${q.Reference.trim()}`,
    active: q.Status === "Approved",
  };
}
