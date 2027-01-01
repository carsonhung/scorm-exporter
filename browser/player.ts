/* Shows the pages listed in lesson.js one at a time and reports progress through LessonTracker. */

interface PlayerQuestion { text: string; options: string[]; answer: number[]; feedback?: string }
interface PlayerPage { title: string; kind: "frame" | "image" | "video" | "quiz"; src?: string; questions?: PlayerQuestion[] }
interface PlayerLesson { title: string; rule: "quiz" | "viewed" | "launched"; mastery: number | null; format: string; pages: PlayerPage[] }
interface PlayerSession {
  connected: boolean; review: boolean; status: string; place: string;
  loadProgress(): string; saveProgress(value: string): boolean;
  reportScore(percent: number): boolean; reportQuiz(percent: number): boolean; complete(): boolean; save(): boolean;
}

(() => {
  const globals = window as unknown as {
    LESSON: PlayerLesson;
    LessonTracker: { open(format: string, mastery: number | null): PlayerSession; session: PlayerSession | null };
  };
  const lesson = globals.LESSON;
  const session = globals.LessonTracker.open(lesson.format, lesson.mastery);
  globals.LessonTracker.session = session;

  const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  const view = el("view");
  const list = el("pages");
  const previous = el<HTMLButtonElement>("previous");
  const next = el<HTMLButtonElement>("next");

  /** done: one 0 or 1 per page. best: right answers per page, or -1 before the first try. */
  let done = lesson.pages.map(() => false);
  let best = lesson.pages.map(() => -1);
  let current = 0;

  function restore(): void {
    try {
      const saved = JSON.parse(session.loadProgress() || "null") as { d: string; b: number[] } | null;
      // Progress saved for a different number of pages cannot be matched up.
      if (!saved || saved.d.length !== lesson.pages.length || saved.b.length !== lesson.pages.length) return;
      done = [...saved.d].map((flag) => flag === "1");
      best = saved.b.map(Number);
      const page = Number(session.place);
      if (Number.isInteger(page) && page >= 0 && page < lesson.pages.length) current = page;
    } catch {
      console.warn("Saved progress could not be read, so the lesson starts again");
    }
  }

  function store(): void {
    session.place = String(current);
    session.saveProgress(JSON.stringify({ d: done.map((d) => (d ? "1" : "0")).join(""), b: best }));
  }

  /** Overall percentage, or null until every quiz has been answered. An LMS may fail a student on a part score. */
  function score(): number | null {
    let right = 0;
    let total = 0;
    for (const [i, page] of lesson.pages.entries()) {
      if (page.kind !== "quiz") continue;
      if (best[i]! < 0) return null;
      right += best[i]!;
      total += page.questions!.length;
    }
    return total ? Math.round((right / total) * 10000) / 100 : null;
  }

  function markDone(index: number): void {
    done[index] = true;
    if (lesson.rule === "viewed" && done.every(Boolean)) session.complete();
    drawList();
  }

  function showResult(): void {
    const percent = score();
    const box = el("result");
    if (percent === null) box.textContent = "";
    else if (lesson.mastery === null) box.textContent = `Score: ${percent}%`;
    else box.textContent = `Score: ${percent}% (${percent >= lesson.mastery ? "passed" : `${lesson.mastery}% needed to pass`})`;
  }

  function drawList(): void {
    list.replaceChildren(...lesson.pages.map((page, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `${done[i] ? "✓ " : ""}${page.title}`;
      if (i === current) button.setAttribute("aria-current", "page");
      button.addEventListener("click", () => show(i));
      const item = document.createElement("li");
      item.append(button);
      return item;
    }));
  }

  function drawQuiz(page: PlayerPage, index: number): HTMLElement {
    const form = document.createElement("form");
    form.className = "quiz";
    const questions = page.questions!;
    questions.forEach((question, q) => {
      const set = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = `${q + 1}. ${question.text}`;
      set.append(legend);
      const many = question.answer.length > 1;
      if (many) {
        const hint = document.createElement("p");
        hint.textContent = "Choose all that apply.";
        set.append(hint);
      }
      question.options.forEach((option, o) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = many ? "checkbox" : "radio";
        input.name = `q${q}`;
        input.value = String(o);
        input.required = !many;
        label.append(input, ` ${option}`);
        set.append(label);
      });
      const note = document.createElement("p");
      note.className = "note";
      set.append(note);
      form.append(set);
    });
    const submit = document.createElement("button");
    submit.textContent = "Submit answers";
    const summary = document.createElement("p");
    summary.setAttribute("role", "status");
    form.append(submit, summary);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      let right = 0;
      questions.forEach((question, q) => {
        const chosen = [...form.querySelectorAll<HTMLInputElement>(`input[name=q${q}]:checked`)].map((i) => Number(i.value));
        const ok = chosen.length === question.answer.length && chosen.every((c) => question.answer.includes(c));
        if (ok) right++;
        const note = form.querySelectorAll<HTMLElement>(".note")[q]!;
        note.textContent = `${ok ? "Right." : "Not right."} ${question.feedback ?? ""}`;
        note.dataset.ok = String(ok);
      });
      summary.textContent = `${right} of ${questions.length} right. You can change your answers and submit again; your best try counts.`;
      best[index] = Math.max(best[index]!, right);
      markDone(index);
      store();
      const percent = score();
      if (percent !== null && lesson.rule === "quiz") session.reportQuiz(percent);
      else {
        if (percent !== null) session.reportScore(percent);
        session.save();
      }
      showResult();
    });
    return form;
  }

  function draw(page: PlayerPage, index: number): HTMLElement {
    if (page.kind === "quiz") return drawQuiz(page, index);
    if (page.kind === "image") {
      const image = document.createElement("img");
      image.src = page.src!;
      image.alt = page.title;
      return image;
    }
    if (page.kind === "video") {
      const video = document.createElement("video");
      video.src = page.src!;
      video.controls = true;
      video.addEventListener("ended", () => { markDone(index); store(); session.save(); });
      return video;
    }
    const frame = document.createElement("iframe");
    frame.src = page.src!;
    frame.title = page.title;
    return frame;
  }

  function show(index: number): void {
    current = index;
    const page = lesson.pages[index]!;
    el("page-title").textContent = page.title;
    view.replaceChildren(draw(page, index));
    previous.disabled = index === 0;
    next.disabled = index === lesson.pages.length - 1;
    // Videos count when they end, and quizzes when they are submitted.
    if (page.kind === "frame" || page.kind === "image") markDone(index);
    else drawList();
    store();
  }

  previous.addEventListener("click", () => show(current - 1));
  next.addEventListener("click", () => show(current + 1));
  restore();
  el("lesson-title").textContent = lesson.title;
  el("notice").textContent = session.review ? "Review mode: your recorded result will not change."
    : session.connected ? "" : "Not connected to an LMS, so progress is not being saved.";
  if (lesson.rule === "launched") session.complete();
  show(current);
  showResult();
})();
