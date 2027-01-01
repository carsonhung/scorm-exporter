/* SCORM 1.2 runtime wrapper. Loaded as a plain script; adds window.LessonScorm. */

interface Scorm12Api {
  LMSInitialize(arg: ""): unknown;
  LMSFinish(arg: ""): unknown;
  LMSCommit(arg: ""): unknown;
  LMSGetValue(name: string): unknown;
  LMSSetValue(name: string, value: string): unknown;
  LMSGetLastError(): unknown;
  LMSGetErrorString(code: string): unknown;
}

type ScormStatus = "passed" | "completed" | "failed" | "incomplete" | "browsed";

interface ScormError { call: string; code: string; message: string }

(() => {
  /** The published SCORM 1.2 search looks through at most 7 parents. */
  const MAX_PARENTS = 7;
  const MAX_SUSPEND = 4096;
  const MAX_LOCATION = 255;
  const DONE = ["passed", "completed"];

  /** Searches a window and its parents. A window from another site throws when read, which ends the search. */
  function searchUp(start: Window): { api: Scorm12Api | null; top: Window } {
    let win = start;
    for (let hops = 0; ; hops++) {
      try {
        const api = (win as Window & { API?: Scorm12Api }).API;
        if (api) return { api, top: win };
        if (!win.parent || win.parent === win || hops === MAX_PARENTS) return { api: null, top: win };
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

  function findApi(win: Window): Scorm12Api | null {
    const own = searchUp(win);
    if (own.api) return own.api;
    for (const opener of [openerOf(win), openerOf(own.top)]) {
      const found = opener && searchUp(opener).api;
      if (found) return found;
    }
    return null;
  }

  /** SCORM 1.2 CMITimespan: HHHH:MM:SS.SS */
  function formatTime(ms: number): string {
    const cs = Math.min(Math.max(0, Math.round(ms / 10)), 9999 * 360000 + 359999);
    const pad = (n: number): string => String(n).padStart(2, "0");
    return `${pad(Math.floor(cs / 360000)).padStart(4, "0")}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
  }

  class ScormSession {
    readonly errors: ScormError[] = [];
    private api: Scorm12Api | null = null;
    private state: "new" | "open" | "closed" = "new";
    private startedAt = 0;
    private dirty = false;
    private currentStatus = "";
    private readOnly = false;

    constructor(private readonly win: Window, private readonly mastery: number | null = null) {}

    /** True while an LMS is saving this session. */
    get connected(): boolean { return this.state === "open" && this.api !== null; }
    /** True when the LMS opened the lesson for review or browsing, so results must not change. */
    get review(): boolean { return this.readOnly; }
    get status(): string { return this.currentStatus; }

    /** Connects to the LMS. Returns false, and lets the lesson carry on, when there is none. */
    start(): boolean {
      if (this.state !== "new") return this.connected;
      this.state = "open";
      this.startedAt = Date.now();
      const api = findApi(this.win);
      if (!api) return false;
      this.api = api;
      if (!this.call("LMSInitialize", () => api.LMSInitialize(""))) {
        this.api = null;
        return false;
      }
      const mode = this.get("cmi.core.lesson_mode");
      this.readOnly = mode === "review" || mode === "browse";
      this.currentStatus = this.get("cmi.core.lesson_status");
      // Moodle turns "not attempted" into "completed" at finish, so say "incomplete" at once.
      if (!this.currentStatus || this.currentStatus === "not attempted") this.setStatus("incomplete");
      return true;
    }

    setStatus(status: ScormStatus): boolean {
      // A student who already passed keeps the pass.
      if (DONE.includes(this.currentStatus) && !DONE.includes(status)) return false;
      if (this.readOnly) return false;
      this.currentStatus = status;
      return this.set("cmi.core.lesson_status", status);
    }

    setScore(raw: number, min = 0, max = 100): boolean {
      // SCORM 1.2 scores are limited to 0-100.
      if (![raw, min, max].every((n) => Number.isFinite(n) && n >= 0 && n <= 100) || raw < min || raw > max) {
        this.fail("setScore", "405", `Scores must be between 0 and 100: ${raw} (${min}-${max})`);
        return false;
      }
      const tidy = (n: number): string => String(Math.round(n * 100) / 100);
      const results = [
        this.set("cmi.core.score.min", tidy(min)),
        this.set("cmi.core.score.max", tidy(max)),
        this.set("cmi.core.score.raw", tidy(raw)),
      ];
      return results.every(Boolean);
    }

    /** Sends a final quiz percentage, and passed or failed when a mastery score is set. */
    reportQuiz(percent: number): boolean {
      const scored = this.setScore(percent);
      if (!scored && this.connected) return false;
      this.setStatus(this.mastery === null ? "completed" : percent >= this.mastery ? "passed" : "failed");
      return this.save();
    }

    complete(): boolean {
      if (!DONE.includes(this.currentStatus)) this.setStatus("completed");
      return this.save();
    }

    get location(): string { return this.get("cmi.core.lesson_location"); }
    set location(value: string) {
      if (value.length > MAX_LOCATION) this.fail("location", "405", `lesson_location is over ${MAX_LOCATION} characters`);
      else this.set("cmi.core.lesson_location", value);
    }

    getSuspendData(): string { return this.get("cmi.suspend_data"); }
    /** Refuses data over the SCORM 1.2 limit, because an LMS may cut it short without saying so. */
    setSuspendData(value: string): boolean {
      if (value.length > MAX_SUSPEND) {
        this.fail("setSuspendData", "405", `suspend_data is ${value.length} characters; the limit is ${MAX_SUSPEND}`);
        return false;
      }
      return this.set("cmi.suspend_data", value);
    }

    /** Asks the LMS to store changes now, in case the browser closes badly later. */
    save(): boolean {
      const api = this.api;
      if (!this.connected || !api) return false;
      if (!this.dirty) return true;
      const ok = this.call("LMSCommit", () => api.LMSCommit(""));
      if (ok) this.dirty = false;
      return ok;
    }

    /** Sends the time spent, saves, and closes the session. Later calls do nothing. */
    finish(): boolean {
      const api = this.api;
      if (!this.connected || !api) {
        this.state = "closed";
        return false;
      }
      const done = DONE.includes(this.currentStatus) || this.currentStatus === "failed";
      this.send("cmi.core.exit", done ? "" : "suspend");
      this.send("cmi.core.session_time", formatTime(Date.now() - this.startedAt));
      this.dirty = true;
      this.save();
      // Closed first, so a second unload event cannot finish twice.
      this.state = "closed";
      return this.call("LMSFinish", () => api.LMSFinish(""));
    }

    private get(name: string): string {
      const api = this.api;
      if (!this.connected || !api) return "";
      let value: unknown = "";
      const ok = this.call(`LMSGetValue(${name})`, () => { value = api.LMSGetValue(name); return true; });
      return ok && value !== null && value !== undefined ? String(value) : "";
    }

    private set(name: string, value: string): boolean {
      if (this.readOnly) return false;
      return this.send(name, value);
    }

    private send(name: string, value: string): boolean {
      const api = this.api;
      if (!this.connected || !api) return false;
      const ok = this.call(`LMSSetValue(${name})`, () => api.LMSSetValue(name, value));
      if (ok) this.dirty = true;
      return ok;
    }

    /** A call worked when it returned true (text or boolean) and the LMS reports error 0. */
    private call(name: string, run: () => unknown): boolean {
      try {
        const result = String(run()) === "true";
        const code = String(this.api!.LMSGetLastError());
        if (result && (code === "0" || code === "")) return true;
        this.fail(name, code, String(this.api!.LMSGetErrorString(code)));
      } catch (error) {
        this.fail(name, "101", String(error));
      }
      return false;
    }

    private fail(call: string, code: string, message: string): void {
      this.errors.push({ call, code, message });
      console.warn(`SCORM: ${call} failed with error ${code}: ${message}`);
    }
  }

  /** Starts a session and ties its end to the page closing. */
  function open(mastery: number | null): ScormSession {
    const session = new ScormSession(window, mastery);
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

  const lib = { ScormSession, findApi, formatTime, open, session: null as ScormSession | null };
  (window as unknown as { LessonScorm: typeof lib }).LessonScorm = lib;

  // The exporter adds data-rule when it puts this script into an author's own page.
  const tag = typeof document === "undefined" ? null : (document.currentScript as HTMLScriptElement | null);
  const rule = tag?.dataset.rule;
  if (rule) {
    lib.session = open(tag.dataset.mastery === undefined ? null : Number(tag.dataset.mastery));
    if (rule === "launched") lib.session.complete();
  }
})();
