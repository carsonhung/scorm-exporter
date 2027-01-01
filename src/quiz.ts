export interface Question {
  text: string;
  options: string[];
  /** Zero-based positions of the right options. Several means "choose all that apply". */
  answer: number[];
  feedback?: string;
}

/** Quiz file: { "questions": [{ "text", "options": [], "answer": 0 or [0, 2], "feedback"? }] } */
export function parseQuiz(json: string, name: string): Question[] {
  let data: unknown;
  try {
    data = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${(error as Error).message}`);
  }
  const list = (data as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${name} needs a non-empty "questions" list`);
  return list.map((raw: unknown, i) => {
    const q = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const fail = (why: string): never => { throw new Error(`${name}, question ${i + 1}: ${why}`); };
    if (typeof q.text !== "string" || !q.text) return fail("text is required");
    const options = q.options;
    if (!Array.isArray(options) || options.length < 2 || !options.every((o) => typeof o === "string")) {
      return fail("options must be a list of at least two texts");
    }
    const answer = [...new Set(Array.isArray(q.answer) ? q.answer : [q.answer])] as number[];
    if (!answer.length || !answer.every((a) => Number.isInteger(a) && a >= 0 && a < options.length)) {
      return fail("answer must be the position of a right option, counted from 0");
    }
    if (q.feedback !== undefined && typeof q.feedback !== "string") return fail("feedback must be text");
    return { text: q.text, options, answer, ...(q.feedback ? { feedback: q.feedback as string } : {}) };
  });
}
