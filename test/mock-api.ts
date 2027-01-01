/** A mock SCORM 1.2 API that follows the rules in Moodle 4.5's scorm_12.js: same checks, same finish step. */
export class MockApi {
  calls: string[] = [];
  data: Record<string, string>;
  private open = false;
  private error = "0";

  constructor(data: Record<string, string> = {}, private readonly masteryScore = "") {
    this.data = {
      "cmi.core.lesson_status": "not attempted", "cmi.core.lesson_mode": "normal", "cmi.core.credit": "credit",
      "cmi.core.lesson_location": "", "cmi.core.score.raw": "", "cmi.suspend_data": "", ...data,
    };
  }
  count(name: string): number { return this.calls.filter((call) => call === name).length; }
  private result(error: string): string { this.error = error; return error === "0" ? "true" : "false"; }

  LMSInitialize(arg: string): string {
    this.calls.push("LMSInitialize");
    if (arg !== "") return this.result("201");
    if (this.open) return this.result("101");
    this.open = true;
    return this.result("0");
  }
  LMSGetValue(name: string): string {
    if (!this.open) { this.error = "301"; return ""; }
    const value = this.data[name];
    this.error = value === undefined ? "201" : "0";
    return value ?? "";
  }
  LMSSetValue(name: string, value: unknown): string {
    if (!this.open) return this.result("301");
    const score = (v: string): boolean => /^-?([0-9]{0,3})(\.[0-9]*)?$/.test(v) && Number(v) >= 0 && Number(v) <= 100;
    const rules: Record<string, (v: string) => boolean> = {
      "cmi.core.lesson_status": (v) => /^(passed|completed|failed|incomplete|browsed)$/.test(v),
      "cmi.core.score.raw": score, "cmi.core.score.min": score, "cmi.core.score.max": score,
      "cmi.core.session_time": (v) => /^([0-9]{2,4}):([0-9]{2}):([0-9]{2})(\.[0-9]{1,2})?$/.test(v),
      "cmi.core.lesson_location": (v) => v.length <= 255,
      "cmi.suspend_data": (v) => v.length <= 4096,
      "cmi.core.exit": (v) => /^(time-out|suspend|logout|)$/.test(v),
    };
    const rule = rules[name];
    if (!rule) return this.result(name in this.data ? "403" : "201");
    if (typeof value !== "string" || !rule(value)) return this.result("405");
    this.data[name] = value;
    return this.result("0");
  }
  LMSCommit(arg: string): string {
    this.calls.push("LMSCommit");
    return this.result(arg !== "" ? "201" : this.open ? "0" : "301");
  }
  LMSFinish(arg: string): string {
    this.calls.push("LMSFinish");
    if (arg !== "") return this.result("201");
    if (!this.open) return this.result("301");
    this.open = false;
    if (this.data["cmi.core.lesson_status"] === "not attempted") this.data["cmi.core.lesson_status"] = "completed";
    const raw = this.data["cmi.core.score.raw"]!;
    if (this.data["cmi.core.lesson_mode"] === "normal" && this.masteryScore !== "" && raw !== "") {
      this.data["cmi.core.lesson_status"] = Number(raw) >= Number(this.masteryScore) ? "passed" : "failed";
    }
    return this.result("0");
  }
  LMSGetLastError(): string { return this.error; }
  LMSGetErrorString(code: string): string { return `mock error ${code}`; }
}
