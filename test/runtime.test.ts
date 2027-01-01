import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { MockApi } from "./mock-api.js";
import { MockApi2004 } from "./mock-api-2004.js";

interface FakeWindow { API?: unknown; API_1484_11?: unknown; parent?: FakeWindow; opener?: FakeWindow | null; LessonTracker?: any }
type Mock = MockApi | MockApi2004;

const source = readFileSync(new URL("../browser/tracker.js", import.meta.url), "utf8");

function load(win: FakeWindow, now = { ms: 0 }): any {
  win.parent ??= win;
  runInNewContext(source, { window: win, console: { warn: () => {} }, Date: { now: () => now.ms } });
  return win.LessonTracker;
}

/** The same behaviour is expected from both versions; only names and values differ. */
const VERSIONS = [
  {
    format: "scorm12", key: "API", depth: 7,
    mock: (data = {}, mastery = ""): Mock => new MockApi(data, mastery),
    calls: ["LMSInitialize", "LMSCommit", "LMSFinish"],
    fields: { mode: "cmi.core.lesson_mode", place: "cmi.core.lesson_location", raw: "cmi.core.score.raw", time: "cmi.core.session_time", exit: "cmi.core.exit" },
    placeLimit: 255, progressLimit: 4096, time: "0000:01:05.00",
    state: { incomplete: ["incomplete"], completed: ["completed"], passed: ["passed"], failed: ["failed"] },
    stateFields: ["cmi.core.lesson_status"],
  },
  {
    format: "scorm2004", key: "API_1484_11", depth: 500,
    mock: (data = {}): Mock => new MockApi2004(data),
    calls: ["Initialize", "Commit", "Terminate"],
    fields: { mode: "cmi.mode", place: "cmi.location", raw: "cmi.score.raw", time: "cmi.session_time", exit: "cmi.exit" },
    placeLimit: 1000, progressLimit: 64000, time: "PT0H1M5S",
    state: {
      incomplete: ["incomplete", "unknown"], completed: ["completed", "unknown"],
      passed: ["completed", "passed"], failed: ["completed", "failed"],
    },
    stateFields: ["cmi.completion_status", "cmi.success_status"],
  },
] as const;

function nest(depth: number, top: FakeWindow): FakeWindow {
  top.parent = top;
  let win = top;
  for (let i = 0; i < depth; i++) win = { parent: win };
  return win;
}

for (const v of VERSIONS) {
  const begin = (api: Mock, mastery: number | null = null, now = { ms: 0 }): any => {
    const win: FakeWindow = { [v.key]: api };
    const tracker = new (load(win, now).Tracker)(win, v.format, mastery);
    assert.equal(tracker.start(), true);
    return tracker;
  };
  const state = (api: Mock) => v.stateFields.map((field) => api.data[field]);
  const as = (name: keyof typeof v.state) => Object.fromEntries(v.stateFields.map((field, i) => [field, v.state[name][i]!]));

  test(`${v.format}: finds the API in parents, up to the depth limit`, () => {
    const api = v.mock();
    for (const [depth, found] of [[0, true], [1, true], [v.depth, true], [v.depth + 1, false]] as const) {
      const win = nest(depth, { [v.key]: api });
      assert.equal(load(win).findApi(win, v.format), found ? api : null, `depth ${depth}`);
    }
  });

  test(`${v.format}: finds the API through the opener of this window or of the top window`, () => {
    const api = v.mock();
    const direct: FakeWindow = { opener: nest(2, { [v.key]: api }) };
    assert.equal(load(direct).findApi(direct, v.format), api);
    const framed = nest(1, { opener: nest(0, { [v.key]: api }) });
    assert.equal(load(framed).findApi(framed, v.format), api);
  });

  test(`${v.format}: without an LMS the lesson still opens and every call is harmless`, () => {
    const win: FakeWindow = {};
    const tracker = new (load(win).Tracker)(win, v.format, 50);
    assert.equal(tracker.start(), false);
    tracker.place = "3";
    assert.equal(tracker.place, "");
    assert.equal(tracker.reportQuiz(90), false);
    assert.equal(tracker.status, "passed");
    assert.equal(tracker.finish(), false);
    assert.equal(tracker.errors.length, 0);
  });

  test(`${v.format}: starts, commits and ends once each, even when called twice`, () => {
    const api = v.mock();
    const tracker = begin(api);
    tracker.start();
    assert.equal(tracker.finish(), true);
    assert.equal(tracker.finish(), false);
    assert.deepEqual(api.calls, v.calls);
    assert.deepEqual([...tracker.errors], []);
  });

  test(`${v.format}: reports score, and passed or failed from the pass mark`, () => {
    for (const [score, result] of [[80, "passed"], [79.99, "failed"]] as const) {
      const api = v.mock({}, "80");
      const tracker = begin(api, 80);
      assert.equal(tracker.reportQuiz(score), true);
      tracker.finish();
      assert.equal(api.data[v.fields.raw], String(score));
      assert.equal(api.data[v.fields.raw.replace("raw", "min")], "0");
      assert.equal(api.data[v.fields.raw.replace("raw", "max")], "100");
      if (v.format === "scorm2004") assert.equal(api.data["cmi.score.scaled"], score === 80 ? "0.8" : "0.7999");
      assert.deepEqual(state(api), v.state[result]);
      assert.deepEqual([...tracker.errors], []);
    }
  });

  test(`${v.format}: a quiz without a pass mark, and complete(), only complete the lesson`, () => {
    for (const act of [(t: any) => t.reportQuiz(10), (t: any) => t.complete()]) {
      const api = v.mock();
      const tracker = begin(api);
      assert.equal(act(tracker), true);
      tracker.finish();
      assert.deepEqual(state(api), v.state.completed);
    }
  });

  test(`${v.format}: an unfinished lesson stays incomplete and is suspended`, () => {
    const api = v.mock({}, "80");
    begin(api, 80).finish();
    assert.deepEqual(state(api), v.state.incomplete);
    assert.equal(api.data[v.fields.exit], "suspend");
  });

  test(`${v.format}: a worse retry takes back neither the pass nor its score`, () => {
    const api = v.mock({ ...as("passed"), [v.fields.raw]: "90" }, "80");
    const tracker = begin(api, 80);
    assert.equal(tracker.reportQuiz(10), true);
    tracker.finish();
    assert.deepEqual(state(api), v.state.passed);
    assert.equal(api.data[v.fields.raw], "90");
  });

  test(`${v.format}: a failed student can try again and pass`, () => {
    const api = v.mock({ ...as("failed"), [v.fields.raw]: "20" }, "80");
    const tracker = begin(api, 80);
    assert.equal(tracker.status, "failed");
    tracker.reportQuiz(85);
    tracker.finish();
    assert.deepEqual(state(api), v.state.passed);
  });

  test(`${v.format}: review mode changes no results`, () => {
    const api = v.mock({ [v.fields.mode]: "review", ...as("failed"), [v.fields.raw]: "20" });
    const tracker = begin(api, 80);
    tracker.reportQuiz(100);
    tracker.place = "2";
    tracker.finish();
    assert.equal(api.data[v.fields.raw], "20");
    assert.deepEqual(state(api), v.state.failed);
    assert.ok(!api.data[v.fields.place]);
  });

  test(`${v.format}: keeps place and progress within this version's limits`, () => {
    const api = v.mock();
    const tracker = begin(api);
    assert.equal(tracker.loadProgress(), "");
    tracker.place = "p".repeat(v.placeLimit);
    assert.equal(tracker.saveProgress("x".repeat(v.progressLimit)), true);
    assert.deepEqual([...tracker.errors], []);
    assert.equal(tracker.saveProgress("y".repeat(v.progressLimit + 1)), false);
    tracker.place = "z".repeat(v.placeLimit + 1);
    assert.equal(tracker.loadProgress(), "x".repeat(v.progressLimit));
    assert.equal(tracker.place, "p".repeat(v.placeLimit));
    assert.equal(tracker.errors.length, 2);
  });

  test(`${v.format}: refuses scores outside 0-100`, () => {
    const api = v.mock();
    const tracker = begin(api, 50);
    for (const bad of [-1, 101, NaN]) assert.equal(tracker.reportQuiz(bad), false);
    assert.ok(!api.data[v.fields.raw]);
    assert.deepEqual(state(api), v.state.incomplete);
  });

  test(`${v.format}: reports the time spent`, () => {
    const now = { ms: 1000 };
    const api = v.mock();
    const tracker = begin(api, null, now);
    now.ms = 66_000;
    tracker.finish();
    assert.equal(api.data[v.fields.time], v.time);
  });

  test(`${v.format}: records LMS errors, and accepts an LMS that returns real booleans`, () => {
    const names = v.format === "scorm12" ? ["LMSSetValue", "LMSGetLastError", "LMSInitialize"] : ["SetValue", "GetLastError", "Initialize"];
    const api = v.mock() as any;
    const tracker = begin(api);
    api[names[0]!] = () => "true";
    api[names[1]!] = () => "351";
    assert.equal(tracker.complete(), false);
    assert.equal(tracker.errors.at(-1).code, "351");

    const loose = v.mock() as any;
    const init = loose[names[2]!].bind(loose);
    loose[names[2]!] = (arg: string) => init(arg) === "true";
    begin(loose);
  });

  test(`${v.format}: carries on without saving when the LMS refuses to start`, () => {
    const api = v.mock() as any;
    api[v.calls[0]]("");
    const win: FakeWindow = { [v.key]: api };
    const tracker = new (load(win).Tracker)(win, v.format);
    assert.equal(tracker.start(), false);
    assert.equal(tracker.errors.length, 1);
    tracker.finish();
    assert.equal(api.count(v.calls[2]), 0);
  });
}

test("each format uses only its own API", () => {
  const win: FakeWindow = { API: new MockApi() };
  assert.equal(load(win).findApi(win, "scorm2004"), null);
  assert.throws(() => new (load(win).Tracker)(win, "xapi"), /Unknown package format/);
});

test("a parent from another site ends the search without an exception", () => {
  const foreign = new Proxy({}, { get() { throw new Error("SecurityError"); } }) as FakeWindow;
  const win: FakeWindow = { parent: foreign };
  assert.equal(load(win).findApi(win, "scorm12"), null);
});

test("time formats round and carry correctly", () => {
  const { time12, time2004 } = load({});
  assert.deepEqual([0, 59_999, 3_723_450, -5].map(time12), ["0000:00:00.00", "0000:01:00.00", "0001:02:03.45", "0000:00:00.00"]);
  assert.deepEqual([0, 59_999, 3_723_450, -5].map(time2004), ["PT0H0M0S", "PT0H1M0S", "PT1H2M3.45S", "PT0H0M0S"]);
});
