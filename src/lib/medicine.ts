// MCAT topic tree (sections → topics → subtopics) with safe lookups and the
// medicine feature flag. Pure TS: no React or Next imports.

export type MedicineSubtopic = { id: string; label: string };
export type MedicineTopic = { id: string; label: string; subtopics: readonly MedicineSubtopic[] };
export type MedicineSection = { id: string; label: string; topics: readonly MedicineTopic[] };

const sub = (id: string, label: string): MedicineSubtopic => ({ id, label });

export const MCAT_SECTIONS: readonly MedicineSection[] = [
  {
    id: "bio-biochem",
    label: "Biological and Biochemical Foundations of Living Systems",
    topics: [
      {
        id: "biochem",
        label: "Biochemistry",
        subtopics: [
          sub("amino-acids-proteins", "Amino acids and proteins"),
          sub("enzyme-kinetics", "Enzyme kinetics"),
          sub("metabolism", "Metabolism"),
          sub("bioenergetics", "Bioenergetics"),
        ],
      },
      {
        id: "molecular-biology",
        label: "Molecular biology",
        subtopics: [
          sub("dna-replication", "DNA replication"),
          sub("transcription-translation", "Transcription and translation"),
          sub("gene-regulation", "Gene regulation"),
        ],
      },
      {
        id: "cell-biology",
        label: "Cell biology",
        subtopics: [
          sub("cell-membranes", "Cell membranes"),
          sub("organelles", "Organelles"),
          sub("cell-cycle", "Cell cycle and division"),
        ],
      },
      {
        id: "genetics-evolution",
        label: "Genetics and evolution",
        subtopics: [
          sub("mendelian-genetics", "Mendelian genetics"),
          sub("population-genetics", "Population genetics"),
          sub("evolution", "Evolution"),
        ],
      },
      {
        id: "organ-systems",
        label: "Organ systems",
        subtopics: [
          sub("nervous-system", "Nervous system"),
          sub("endocrine-system", "Endocrine system"),
          sub("cardiovascular-system", "Cardiovascular system"),
          sub("immune-system", "Immune system"),
        ],
      },
    ],
  },
  {
    id: "chem-phys",
    label: "Chemical and Physical Foundations of Biological Systems",
    topics: [
      {
        id: "general-chemistry",
        label: "General chemistry",
        subtopics: [
          sub("atomic-structure", "Atomic structure"),
          sub("acids-bases", "Acids and bases"),
          sub("thermochemistry", "Thermochemistry"),
          sub("electrochemistry", "Electrochemistry"),
        ],
      },
      {
        id: "organic-chemistry",
        label: "Organic chemistry",
        subtopics: [
          sub("functional-groups", "Functional groups"),
          sub("stereochemistry", "Stereochemistry"),
          sub("separations-purifications", "Separations and purifications"),
        ],
      },
      {
        id: "physics",
        label: "Physics",
        subtopics: [
          sub("kinematics-forces", "Kinematics and forces"),
          sub("fluids", "Fluids"),
          sub("circuits", "Electricity and circuits"),
          sub("optics-waves", "Optics and waves"),
        ],
      },
      {
        id: "biochem-foundations",
        label: "Chemistry of biomolecules",
        subtopics: [
          sub("lipids-carbohydrates", "Lipids and carbohydrates"),
          sub("nucleic-acids", "Nucleic acids"),
          sub("spectroscopy", "Spectroscopy"),
        ],
      },
    ],
  },
  {
    id: "psych-soc",
    label: "Psychological, Social, and Biological Foundations of Behavior",
    topics: [
      {
        id: "sensation-perception",
        label: "Sensation and perception",
        subtopics: [
          sub("sensory-processing", "Sensory processing"),
          sub("vision-hearing", "Vision and hearing"),
          sub("attention", "Attention"),
        ],
      },
      {
        id: "cognition-learning",
        label: "Cognition, learning and memory",
        subtopics: [
          sub("learning", "Learning"),
          sub("memory", "Memory"),
          sub("language", "Language"),
        ],
      },
      {
        id: "behavior-identity",
        label: "Behavior, personality and identity",
        subtopics: [
          sub("motivation-emotion", "Motivation and emotion"),
          sub("personality", "Personality"),
          sub("psychological-disorders", "Psychological disorders"),
        ],
      },
      {
        id: "social-structure",
        label: "Social structure and inequality",
        subtopics: [
          sub("social-institutions", "Social institutions"),
          sub("demographics", "Demographics"),
          sub("social-inequality", "Social inequality"),
        ],
      },
    ],
  },
  {
    id: "cars",
    label: "Critical Analysis and Reasoning Skills",
    topics: [
      {
        id: "foundations-of-comprehension",
        label: "Foundations of comprehension",
        subtopics: [
          sub("main-idea", "Main idea"),
          sub("passage-structure", "Passage structure"),
          sub("vocabulary-in-context", "Vocabulary in context"),
        ],
      },
      {
        id: "reasoning-within-text",
        label: "Reasoning within the text",
        subtopics: [
          sub("argument-evaluation", "Argument evaluation"),
          sub("author-perspective", "Author's perspective"),
          sub("evidence-claims", "Evidence and claims"),
        ],
      },
      {
        id: "reasoning-beyond-text",
        label: "Reasoning beyond the text",
        subtopics: [
          sub("applying-ideas", "Applying ideas to new contexts"),
          sub("new-information", "Integrating new information"),
          sub("analogies", "Analogies"),
        ],
      },
    ],
  },
];

const sectionsById = new Map<string, MedicineSection>();
const topicsById = new Map<string, MedicineTopic>();
const subtopicsById = new Map<string, MedicineSubtopic>();
const pathsById = new Map<string, readonly string[]>();

function claim(id: string, path: readonly string[]) {
  if (pathsById.has(id)) throw new Error(`Duplicate MCAT id: ${id}`);
  pathsById.set(id, path);
}

for (const section of MCAT_SECTIONS) {
  claim(section.id, [section.id]);
  sectionsById.set(section.id, section);
  for (const topic of section.topics) {
    claim(topic.id, [section.id, topic.id]);
    topicsById.set(topic.id, topic);
    for (const subtopic of topic.subtopics) {
      claim(subtopic.id, [section.id, topic.id, subtopic.id]);
      subtopicsById.set(subtopic.id, subtopic);
    }
  }
}

function lookup<T>(map: Map<string, T>, id: unknown): T | undefined {
  return typeof id === "string" ? map.get(id) : undefined;
}

export function getSection(id: unknown): MedicineSection | undefined {
  return lookup(sectionsById, id);
}

export function getTopic(id: unknown): MedicineTopic | undefined {
  return lookup(topicsById, id);
}

export function getSubtopic(id: unknown): MedicineSubtopic | undefined {
  return lookup(subtopicsById, id);
}

/** The id chain from the section down to `id`, as a fresh array. */
export function getTopicPath(id: unknown): string[] | undefined {
  const path = lookup(pathsById, id);
  return path ? [...path] : undefined;
}

export function isValidTopicId(id: unknown): boolean {
  return getTopic(id) !== undefined;
}

export function isValidSubtopicId(sectionId: unknown, topicId: unknown, subtopicId: unknown): boolean {
  if (getSubtopic(subtopicId) === undefined) return false;
  const path = lookup(pathsById, subtopicId);
  return !!path && path[0] === sectionId && path[1] === topicId;
}

export function listTopics(sectionId: unknown): readonly MedicineTopic[] {
  return getSection(sectionId)?.topics ?? [];
}

/**
 * Medicine feature flag: NEXT_PUBLIC_FEATURE_MEDICINE.
 * Off by default; enabled with 'true' or '1' (trimmed, case-insensitive).
 * Read on every call as a literal expression so Next can inline it.
 */
export function isMedicineEnabled(): boolean {
  const value = (process.env.NEXT_PUBLIC_FEATURE_MEDICINE ?? "").trim().toLowerCase();
  return value === "true" || value === "1";
}
