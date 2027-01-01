import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { MockApi } from "./mock-api.js";

interface FakeWindow { API?: unknown; parent?: FakeWindow; opener?: FakeWindow | null; LessonScorm?: any }

const source = readFileSync(new URL("../browser/scorm12.js", import.meta.url), "utf8");

function load(win: FakeWindow, now = { ms: 0 }): any {
  win.parent ??= win;
  const quiet = { warn: () => {} };
  runInNewContext(source, { window: win, console: quiet, Date: { now: () => now.ms } });
  return win.LessonScorm;
}
function start(api: MockApi, mastery: number | null = null, now = { ms: 0 }): any {
  const win: FakeWindow = { API: api };
  const session = new (load(win, now).ScormSession)(win, mastery);
  assert.equal(session.start(), true);
  return session;
}
function nest(depth: number, top: FakeWindow): FakeWindow {
  top.parent = top;
  let win = top;
  for (let i = 0; i < depth; i++) win = { parent: win };
  return win;
}

test("finds the API in parents, up to the depth limit", () => {
  const api = new MockApi();
  for (const [depth, found] of [[0, true], [1, true], [7, true], [8, false]] as const) {
    const win = nest(depth, { API: api });
    assert.equal(load(win).findApi(win), found ? api : null, `depth ${depth}`);
  }
});

test("finds the API through the opener of this window or of the top window", () => {
  const api = new MockApi();
  const direct: FakeWindow = { opener: nest(2, { API: api }) };
  assert.equal(load(direct).findApi(direct), api);
  const framed = nest(1, { opener: nest(0, { API: api }) });
  assert.equal(load(framed).findApi(framed), api);
});

test("a parent from another site ends the search without an exception", () => {
  const foreign = new Proxy({}, { get() { throw new Error("SecurityError"); } }) as FakeWindow;
  const win: FakeWindow = { parent: foreign };
  assert.equal(load(win).findApi(win), null);
});

test("without an LMS the lesson still opens and every call is harmless", () => {
  const win: FakeWindow = {};
  const session = new (load(win).ScormSession)(win, 50);
  assert.equal(session.start(), false);
  session.location = "3";
  assert.equal(session.location, "");
  assert.equal(session.reportQuiz(90), false);
  assert.equal(session.status, "passed");
  assert.equal(session.finish(), false);
  assert.equal(session.errors.length, 0);
});

test("initializes, commits and finishes once each, even when called twice", () => {
  const api = new MockApi();
  const session = start(api);
  session.start();
  assert.equal(session.finish(), true);
  assert.equal(session.finish(), false);
  assert.deepEqual(api.calls, ["LMSInitialize", "LMSCommit", "LMSFinish"]);
  assert.equal(session.errors.length, 0);
});

test("reports score and passed or failed from the mastery score", () => {
  for (const [score, status] of [[80, "passed"], [79.99, "failed"]] as const) {
    const api = new MockApi({}, "80");
    const session = start(api, 80);
    assert.equal(session.reportQuiz(score), true);
    session.finish();
    assert.equal(api.data["cmi.core.score.raw"], String(score));
    assert.equal(api.data["cmi.core.score.min"], "0");
    assert.equal(api.data["cmi.core.score.max"], "100");
    assert.equal(api.data["cmi.core.lesson_status"], status);
    assert.equal(api.data["cmi.core.exit"], "");
  }
});

test("an unfinished lesson stays incomplete and is suspended", () => {
  const api = new MockApi({}, "80");
  start(api, 80).finish();
  assert.equal(api.data["cmi.core.lesson_status"], "incomplete");
  assert.equal(api.data["cmi.core.exit"], "suspend");
});

test("a pass is never taken back", () => {
  const api = new MockApi({ "cmi.core.lesson_status": "passed" });
  const session = start(api, 80);
  session.reportQuiz(10);
  assert.equal(api.data["cmi.core.lesson_status"], "passed");
});

test("review mode changes no results", () => {
  const api = new MockApi({ "cmi.core.lesson_mode": "review", "cmi.core.lesson_status": "failed", "cmi.core.score.raw": "20" });
  const session = start(api, 80);
  session.reportQuiz(100);
  session.location = "2";
  session.finish();
  assert.equal(api.data["cmi.core.score.raw"], "20");
  assert.equal(api.data["cmi.core.lesson_status"], "failed");
  assert.equal(api.data["cmi.core.lesson_location"], "");
});

test("keeps location and suspend data, and enforces the SCORM 1.2 limits", () => {
  const api = new MockApi();
  const session = start(api);
  session.location = "page-4";
  assert.equal(session.location, "page-4");
  assert.equal(session.setSuspendData("x".repeat(4096)), true);
  assert.equal(session.setSuspendData("y".repeat(4097)), false);
  assert.equal(session.getSuspendData(), "x".repeat(4096));
  session.location = "z".repeat(256);
  assert.equal(session.location, "page-4");
  assert.equal(session.errors.length, 2);
});

test("refuses scores outside 0-100", () => {
  const api = new MockApi();
  const session = start(api, 50);
  for (const bad of [-1, 101, NaN]) assert.equal(session.reportQuiz(bad), false);
  assert.equal(api.data["cmi.core.score.raw"], "");
  assert.equal(api.data["cmi.core.lesson_status"], "incomplete");
});

test("writes session time in the SCORM 1.2 format", () => {
  const { formatTime } = load({});
  assert.equal(formatTime(0), "0000:00:00.00");
  assert.equal(formatTime(59_999), "0000:01:00.00");
  assert.equal(formatTime(3_723_450), "0001:02:03.45");
  assert.equal(formatTime(-5), "0000:00:00.00");
  const now = { ms: 1000 };
  const api = new MockApi();
  const session = start(api, null, now);
  now.ms = 66_000;
  session.finish();
  assert.equal(api.data["cmi.core.session_time"], "0000:01:05.00");
});

test("records LMS errors, and accepts an LMS that returns real booleans", () => {
  const api = new MockApi();
  const session = start(api);
  api.LMSSetValue = () => "true";
  api.LMSGetLastError = () => "401";
  assert.equal(session.setStatus("completed"), false);
  assert.equal(session.errors.at(-1).code, "401");

  const loose = new MockApi();
  const init = loose.LMSInitialize.bind(loose);
  (loose as any).LMSInitialize = (arg: string) => init(arg) === "true";
  start(loose);
});

test("carries on without saving when the LMS refuses to initialize", () => {
  const api = new MockApi();
  api.LMSInitialize("");
  const win: FakeWindow = { API: api };
  const session = new (load(win).ScormSession)(win);
  assert.equal(session.start(), false);
  assert.equal(session.errors[0].code, "101");
  session.finish();
  assert.equal(api.count("LMSFinish"), 0);
});
