/*
 * Progress tracking for lessons. Loaded as a plain script; adds window.LessonTracker.
 * Lessons only use Tracker, which has no SCORM names in it. A Backend does the talking,
 * so another standard (xAPI, for example) needs a new Backend and no lesson changes.
 */

type LessonStatus = "incomplete" | "completed" | "passed" | "failed";
type ReportError = (call: string, code: string, message: string) => void;

interface TrackerError { call: string; code: string; message: string }

interface Backend {
  /** Longest place and progress texts that can be stored, in characters. */
  readonly limits: { place: number; progress: number };
  /** True when the lesson was opened for review or browsing, so results must not change. */
  readonly review: boolean;
  connect(win: Window): boolean;
  readStatus(): LessonStatus | "";
  writeStatus(status: LessonStatus): boolean;
  writeScore(percent: number): boolean;
  read(name: "place" | "progress"): string;
  write(name: "place" | "progress", value: string): boolean;
  save(): boolean;
  /** Saves and closes the session. */
  close(elapsedMs: number, done: boolean): boolean;
}

(() => {
  // ---- SCORM -------------------------------------------------------------

  type Api = Record<string, (...args: string[]) => unknown>;

  /** What differs between the SCORM versions. */
  interface ScormProfile {
    api: string;
    maxParents: number;
    calls: { start: string; get: string; set: string; commit: string; end: string; lastError: string; errorText: string };
    fields: { mode: string; place: string; progress: string; time: string; exit: string };
    limits: { place: number; progress: number };
    /** Error that only means "no value here", so it is not a fault. */
    emptyCode: string;
    time(ms: number): string;
    exit(done: boolean): string;
    score(percent: number): [string, string][];
    status(status: LessonStatus): [string, string][];
    readStatus(get: (name: string) => string): LessonStatus | "";
  }

  const pad = (n: number): string => String(n).padStart(2, "0");

  /** SCORM 1.2 CMITimespan: HHHH:MM:SS.SS */
  function time12(ms: number): string {
    const cs = Math.min(Math.max(0, Math.round(ms / 10)), 9999 * 360000 + 359999);
    return `${pad(Math.floor(cs / 360000)).padStart(4, "0")}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
  }

  /** SCORM 2004 timeinterval, an ISO 8601 duration: PT1H2M3.45S */
  function time2004(ms: number): string {
    const cs = Math.max(0, Math.round(ms / 10));
    return `PT${Math.floor(cs / 360000)}H${Math.floor(cs / 6000) % 60}M${(cs % 6000) / 100}S`;
  }

  const SCORM: Record<string, ScormProfile> = {
    scorm12: {
      api: "API",
      maxParents: 7,
      calls: { start: "LMSInitialize", get: "LMSGetValue", set: "LMSSetValue", commit: "LMSCommit", end: "LMSFinish", lastError: "LMSGetLastError", errorText: "LMSGetErrorString" },
      fields: { mode: "cmi.core.lesson_mode", place: "cmi.core.lesson_location", progress: "cmi.suspend_data", time: "cmi.core.session_time", exit: "cmi.core.exit" },
      limits: { place: 255, progress: 4096 },
      emptyCode: "401",
      time: time12,
      exit: (done) => (done ? "" : "suspend"),
      score: (percent) => [["cmi.core.score.min", "0"], ["cmi.core.score.max", "100"], ["cmi.core.score.raw", String(percent)]],
      status: (status) => [["cmi.core.lesson_status", status]],
      readStatus: (get) => {
        const status = get("cmi.core.lesson_status");
        return ["incomplete", "completed", "passed", "failed"].includes(status) ? (status as LessonStatus) : "";
      },
    },
    scorm2004: {
      api: "API_1484_11",
      maxParents: 500,
      calls: { start: "Initialize", get: "GetValue", set: "SetValue", commit: "Commit", end: "Terminate", lastError: "GetLastError", errorText: "GetErrorString" },
      fields: { mode: "cmi.mode", place: "cmi.location", progress: "cmi.suspend_data", time: "cmi.session_time", exit: "cmi.exit" },
      limits: { place: 1000, progress: 64000 },
      emptyCode: "403",
      time: time2004,
      // Any other exit makes the next launch a new attempt, which would hide an earlier pass.
      exit: () => "suspend",
      score: (percent) => [
        ["cmi.score.min", "0"], ["cmi.score.max", "100"], ["cmi.score.raw", String(percent)],
        ["cmi.score.scaled", String(Math.round(percent * 100) / 10000)],
      ],
      // Finishing and passing are separate here: a failed quiz is still a completed lesson.
      status: (status) => {
        const pairs: [string, string][] = [["cmi.completion_status", status === "incomplete" ? "incomplete" : "completed"]];
        if (status === "passed" || status === "failed") pairs.push(["cmi.success_status", status]);
        return pairs;
      },
      readStatus: (get) => {
        const success = get("cmi.success_status");
        if (success === "passed" || success === "failed") return success;
        const completion = get("cmi.completion_status");
        return completion === "completed" || completion === "incomplete" ? completion : "";
      },
    },
  };

  /** Searches a window and its parents. A window from another site throws when read, which ends the search. */
  function searchUp(start: Window, name: string, maxParents: number): { api: Api | null; top: Window } {
    let win = start;
    for (let hops = 0; ; hops++) {
      try {
        const api = (win as unknown as Record<string, Api | undefined>)[name];
        if (api) return { api, top: win };
        if (!win.parent || win.parent === win || hops === maxParents) return { api: null, top: win };
        win = win.parent;
      } catch {
        return { api: null, top: win };
      }
    }
  }

  function openerOf(win: Window): Window | null {
    try {
      return win.opener as Window | null;
    } catch {
      return null;
    }
  }

  function findApi(win: Window, format: string): Api | null {
    const { api: name, maxParents } = SCORM[format]!;
    const own = searchUp(win, name, maxParents);
    if (own.api) return own.api;
    for (const opener of [openerOf(win), openerOf(own.top)]) {
      const found = opener && searchUp(opener, name, maxParents).api;
      if (found) return found;
    }
    return null;
  }

  class ScormBackend implements Backend {
    readonly limits: { place: number; progress: number };
    review = false;
    private api: Api | null = null;
    private dirty = false;
    private readonly profile: ScormProfile;

    constructor(private readonly format: string, private readonly report: ReportError) {
      this.profile = SCORM[format]!;
      this.limits = this.profile.limits;
    }

    connect(win: Window): boolean {
      this.api = findApi(win, this.format);
      if (!this.api || !this.run(this.profile.calls.start, "")) return false;
      const mode = this.get(this.profile.fields.mode);
      this.review = mode === "review" || mode === "browse";
      return true;
    }

    readStatus(): LessonStatus | "" { return this.profile.readStatus((name) => this.get(name)); }
    writeStatus(status: LessonStatus): boolean { return this.setAll(this.profile.status(status)); }
    writeScore(percent: number): boolean { return this.setAll(this.profile.score(percent)); }
    read(name: "place" | "progress"): string { return this.get(this.profile.fields[name]); }
    write(name: "place" | "progress", value: string): boolean { return this.setAll([[this.profile.fields[name], value]]); }

    save(): boolean {
      if (!this.dirty) return true;
      const ok = this.run(this.profile.calls.commit, "");
      if (ok) this.dirty = false;
      return ok;
    }

    close(elapsedMs: number, done: boolean): boolean {
      const { fields, calls } = this.profile;
      this.setAll([[fields.exit, this.profile.exit(done)], [fields.time, this.profile.time(elapsedMs)]]);
      this.save();
      return this.run(calls.end, "");
    }

    private setAll(pairs: [string, string][]): boolean {
      const results = pairs.map(([name, value]) => this.run(this.profile.calls.set, name, value));
      if (results.includes(true)) this.dirty = true;
      return results.every(Boolean);
    }

    private get(name: string): string {
      const { calls, emptyCode } = this.profile;
      try {
        const value = this.api![calls.get]!(name);
        const code = this.lastError();
        if (code === "0" || code === "") return value === null || value === undefined ? "" : String(value);
        if (code !== emptyCode) this.report(`${calls.get}(${name})`, code, this.errorText(code));
      } catch (error) {
        this.report(`${calls.get}(${name})`, "101", String(error));
      }
      return "";
    }

    /** A call worked when it returned true (text or boolean) and the LMS reports error 0. */
    private run(call: string, ...args: string[]): boolean {
      const label = args[0] ? `${call}(${args[0]})` : call;
      try {
        const result = String(this.api![call]!(...args)) === "true";
        const code = this.lastError();
        if (result && (code === "0" || code === "")) return true;
        this.report(label, code, this.errorText(code));
      } catch (error) {
        this.report(label, "101", String(error));
      }
      return false;
    }

    private lastError(): string { return String(this.api![this.profile.calls.lastError]!()); }
    private errorText(code: string): string { return String(this.api![this.profile.calls.errorText]!(code)); }
  }

  // ---- What lessons use --------------------------------------------------

  const DONE = ["passed", "completed"];

  class Tracker {
    readonly errors: TrackerError[] = [];
    private readonly backend: Backend;
    private state: "new" | "open" | "offline" | "closed" = "new";
    private startedAt = 0;
    private current: LessonStatus | "" = "";

    constructor(private readonly win: Window, format: string, private readonly mastery: number | null = null) {
      if (!SCORM[format]) throw new Error(`Unknown package format: ${format}`);
      this.backend = new ScormBackend(format, (call, code, message) => this.fail(call, code, message));
    }

    /** True while an LMS is saving this session. */
    get connected(): boolean { return this.state === "open"; }
    get review(): boolean { return this.backend.review; }
    get status(): string { return this.current; }

    /** Connects to the LMS. Returns false, and lets the lesson carry on, when there is none. */
    start(): boolean {
      if (this.state !== "new") return this.connected;
      this.startedAt = Date.now();
      this.state = this.backend.connect(this.win) ? "open" : "offline";
      if (!this.connected) return false;
      this.current = this.backend.readStatus();
      // Moodle turns an unset status into "completed" at the end, so say "incomplete" at once.
      if (!this.current) this.setStatus("incomplete");
      return true;
    }

    /** Stores a percentage without deciding pass or fail. */
    reportScore(percent: number): boolean {
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        this.fail("reportScore", "range", `Scores must be between 0 and 100: ${percent}`);
        return false;
      }
      return this.writable && this.backend.writeScore(Math.round(percent * 100) / 100);
    }

    /** Sends a final quiz percentage, and passes or fails the student when there is a pass mark. */
    reportQuiz(percent: number): boolean {
      // Keep the passing score too: Moodle compares the last score with the pass mark when the lesson closes.
      if (this.mastery !== null && this.current === "passed" && percent < this.mastery) return this.save();
      if (!this.reportScore(percent) && (this.writable || !(percent >= 0 && percent <= 100))) return false;
      if (this.mastery === null) return this.complete();
      return percent >= this.mastery ? this.pass() : this.failLesson();
    }

    pass(): boolean { return this.setStatus("passed") && this.save(); }
    /** Ignored for a student who already passed. */
    failLesson(): boolean {
      if (DONE.includes(this.current)) return this.save();
      return this.setStatus("failed") && this.save();
    }
    complete(): boolean {
      if (DONE.includes(this.current)) return this.save();
      return this.setStatus("completed") && this.save();
    }

    /** Where the student is, such as a page number. */
    get place(): string { return this.connected ? this.backend.read("place") : ""; }
    set place(value: string) { this.write("place", value); }

    loadProgress(): string { return this.connected ? this.backend.read("progress") : ""; }
    /** Refuses text over the limit, because an LMS may cut it short without saying so. */
    saveProgress(value: string): boolean { return this.write("progress", value); }

    /** Asks the LMS to store changes now, in case the browser closes badly later. */
    save(): boolean { return this.connected && this.backend.save(); }

    /** Sends the time spent, saves, and closes the session. Later calls do nothing. */
    finish(): boolean {
      const wasOpen = this.connected;
      // Closed first, so a second unload event cannot finish twice.
      this.state = "closed";
      if (!wasOpen) return false;
      return this.backend.close(Date.now() - this.startedAt, this.current !== "" && this.current !== "incomplete");
    }

    private get writable(): boolean { return this.connected && !this.review; }

    private setStatus(status: LessonStatus): boolean {
      if (this.review || (DONE.includes(this.current) && !DONE.includes(status))) return false;
      this.current = status;
      return this.connected && this.backend.writeStatus(status);
    }

    private write(name: "place" | "progress", value: string): boolean {
      const limit = this.backend.limits[name];
      if (value.length > limit) {
        this.fail(name, "length", `${name} is ${value.length} characters; the limit is ${limit}`);
        return false;
      }
      return this.writable && this.backend.write(name, value);
    }

    private fail(call: string, code: string, message: string): void {
      this.errors.push({ call, code, message });
      console.warn(`Lesson tracking: ${call} failed with error ${code}: ${message}`);
    }
  }

  /** Starts a session and ties its end to the page closing. */
  function open(format: string, mastery: number | null): Tracker {
    const session = new Tracker(window, format, mastery);
    session.start();
    window.addEventListener("pagehide", () => session.finish());
    // Phones may close a hidden tab without any further event.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") session.save();
    });
    // A page restored by the Back button still holds a closed session.
    window.addEventListener("pageshow", (event) => { if (event.persisted) window.location.reload(); });
    return session;
  }

  const lib = { Tracker, findApi, time12, time2004, open, session: null as Tracker | null };
  (window as unknown as { LessonTracker: typeof lib }).LessonTracker = lib;

  // The exporter adds these attributes when it puts this script into an author's own page.
  const tag = typeof document === "undefined" ? null : (document.currentScript as HTMLScriptElement | null);
  if (tag?.dataset.rule) {
    const { rule, format, mastery } = tag.dataset;
    lib.session = open(format!, mastery === undefined ? null : Number(mastery));
    if (rule === "launched") lib.session.complete();
  }
})();
