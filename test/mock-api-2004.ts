/** A mock SCORM 2004 API. Formats, ranges and error codes follow Moodle 4.5's scorm_13.js. */
export class MockApi2004 {
  calls: string[] = [];
  data: Record<string, string>;
  private state: "new" | "open" | "closed" = "new";
  private error = "0";

  constructor(data: Record<string, string> = {}) {
    this.data = { "cmi.mode": "normal", "cmi.completion_status": "unknown", "cmi.success_status": "unknown", ...data };
  }
  count(name: string): number { return this.calls.filter((call) => call === name).length; }
  private result(error: string): string { this.error = error; return error === "0" ? "true" : "false"; }

  Initialize(arg: string): string {
    this.calls.push("Initialize");
    if (arg !== "") return this.result("201");
    if (this.state !== "new") return this.result(this.state === "open" ? "103" : "104");
    this.state = "open";
    return this.result("0");
  }
  GetValue(name: string): string {
    const value = this.data[name];
    this.error = this.state === "new" ? "122" : this.state === "closed" ? "123" : value === undefined ? "403" : "0";
    return this.error === "0" ? value! : "";
  }
  SetValue(name: string, value: unknown): string {
    if (this.state !== "open") return this.result(this.state === "new" ? "132" : "133");
    const decimal = /^-?([0-9]{1,5})(\.[0-9]{1,18})?$/;
    const formats: Record<string, RegExp> = {
      "cmi.completion_status": /^(completed|incomplete|not attempted|unknown)$/,
      "cmi.success_status": /^(passed|failed|unknown)$/,
      "cmi.score.scaled": decimal, "cmi.score.raw": decimal, "cmi.score.min": decimal, "cmi.score.max": decimal,
      "cmi.location": /^[^]{0,1000}$/, "cmi.suspend_data": /^[^]{0,64000}$/,
      "cmi.exit": /^(time-out|suspend|logout|normal|)$/,
      "cmi.session_time": /^P(?=.)(\d+Y)?(\d+M)?(\d+D)?(T(?=.)(\d+H)?(\d+M)?(\d+(\.\d{1,2})?S)?)?$/,
    };
    const format = formats[name];
    if (!format) return this.result(name in this.data ? "404" : "401");
    if (typeof value !== "string" || !format.test(value)) return this.result("406");
    if (name === "cmi.score.scaled" && Math.abs(Number(value)) > 1) return this.result("407");
    this.data[name] = value;
    return this.result("0");
  }
  Commit(arg: string): string {
    this.calls.push("Commit");
    return this.result(arg !== "" ? "201" : this.state === "open" ? "0" : this.state === "new" ? "142" : "143");
  }
  Terminate(arg: string): string {
    this.calls.push("Terminate");
    if (arg !== "") return this.result("201");
    if (this.state !== "open") return this.result(this.state === "new" ? "112" : "113");
    this.state = "closed";
    return this.result("0");
  }
  GetLastError(): string { return this.error; }
  GetErrorString(code: string): string { return `mock error ${code}`; }
}
