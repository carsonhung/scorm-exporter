export type CompletionRule = "quiz" | "viewed" | "launched";

export interface PageConfig {
  title?: string;
  /** File or folder of images, relative to the lesson folder, with forward slashes. */
  file: string;
}

export interface LessonConfig {
  identifier: string;
  title: string;
  version: string;
  completion: CompletionRule;
  /** Percentage needed to pass, 0-100. Required by the "quiz" rule. */
  masteryScore?: number;
  /** Your own HTML start page. Use this or `pages`, not both. */
  launch?: string;
  /** Files to show one after another in the built-in player. */
  pages?: PageConfig[];
}

export const CONFIG_FILE = "scorm.json";
/** Folder inside the package that holds the files this tool adds. */
export const RESERVED_DIR = "_lesson";

// Manifest identifiers are XML IDs: no spaces, and no leading digit.
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const RULES: CompletionRule[] = ["quiz", "viewed", "launched"];
const KEYS = ["identifier", "title", "version", "completion", "masteryScore", "launch", "pages"];

function checkPath(value: unknown, name: string, problems: string[]): void {
  if (typeof value !== "string" || !value) problems.push(`${name} must be a file path`);
  else if (value.includes("\\")) problems.push(`${name} must use forward slashes: ${value}`);
  else if (/^(\/|[A-Za-z]:)/.test(value) || value.split("/").includes("..")) {
    problems.push(`${name} must be inside the lesson folder: ${value}`);
  }
}

export function parseConfig(input: unknown): LessonConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Lesson config must be a JSON object");
  }
  const c = input as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(c)) if (!KEYS.includes(key)) problems.push(`unknown setting "${key}"`);
  if (typeof c.identifier !== "string" || !IDENTIFIER.test(c.identifier)) {
    problems.push("identifier must start with a letter and use only letters, digits, '.', '_' or '-'");
  }
  if (typeof c.title !== "string" || !c.title.trim()) problems.push("title is required");
  const version = c.version ?? "1.0";
  if (typeof version !== "string" || !version || version.length > 20) {
    problems.push("version must be text of 1 to 20 characters");
  }
  const completion = c.completion ?? "quiz";
  if (!RULES.includes(completion as CompletionRule)) {
    problems.push(`completion must be one of: ${RULES.join(", ")}`);
  }
  const mastery = c.masteryScore;
  if (mastery !== undefined && (typeof mastery !== "number" || !(mastery >= 0 && mastery <= 100))) {
    problems.push("masteryScore must be a number from 0 to 100");
  }
  if (completion === "quiz" && mastery === undefined) problems.push('masteryScore is required when completion is "quiz"');
  if (completion !== "quiz" && mastery !== undefined) problems.push('masteryScore only applies when completion is "quiz"');
  if ((c.launch === undefined) === (c.pages === undefined)) problems.push('set exactly one of "launch" or "pages"');
  if (c.launch !== undefined) checkPath(c.launch, "launch", problems);
  if (c.pages !== undefined) {
    if (!Array.isArray(c.pages) || c.pages.length === 0) problems.push("pages must be a non-empty list");
    else c.pages.forEach((page: unknown, i) => {
      const p = (typeof page === "object" && page !== null ? page : {}) as Record<string, unknown>;
      checkPath(p.file, `pages[${i}].file`, problems);
      if (p.title !== undefined && typeof p.title !== "string") problems.push(`pages[${i}].title must be text`);
    });
  }
  if (problems.length) throw new Error(`Invalid lesson config:\n- ${problems.join("\n- ")}`);
  return { ...(c as unknown as LessonConfig), version: version as string, completion: completion as CompletionRule };
}
