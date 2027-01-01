import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { buildManifest, exportLesson, parseConfig, validatePackage, type LessonConfig } from "../src/index.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SAMPLE = join(ROOT, "examples/sample-lesson");
const temp: string[] = [];
after(() => Promise.all(temp.map((dir) => rm(dir, { recursive: true, force: true }))));

async function folder(files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scorm-exporter-"));
  temp.push(dir);
  for (const [name, data] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), data);
  }
  return dir;
}
const config = (extra: Partial<LessonConfig>): LessonConfig =>
  ({ identifier: "demo", title: "Demo", version: "1.0", completion: "viewed", ...extra });
const codes = (zip: Uint8Array): string[] => validatePackage(zip).map((issue) => issue.code);
const QUIZ = JSON.stringify({ questions: [{ text: "1+1?", options: ["1", "2"], answer: 1 }] });

test("manifest: escapes XML, encodes hrefs and orders the elements", () => {
  const xml = buildManifest({
    identifier: "a", title: `Tom & "Jerry" <1>\u0001`, version: "1.0",
    scos: [{ identifier: "s", title: "水循環", launch: "my page#1.html", files: ["my page#1.html", "img\\a&b.png"], masteryScore: 80 }],
  });
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const one = (name: string) => doc.getElementsByTagNameNS("*", name)[0]!;
  assert.equal(one("title").textContent, `Tom & "Jerry" <1>`);
  assert.equal(one("schemaversion").textContent, "1.2");
  assert.equal(one("manifest").namespaceURI, "http://www.imsproject.org/xsd/imscp_rootv1p1p2");
  assert.equal(one("masteryscore").namespaceURI, "http://www.adlnet.org/xsd/adlcp_rootv1p2");
  assert.equal(one("masteryscore").textContent, "80");
  assert.equal(one("resource").getAttribute("href"), "my%20page%231.html");
  assert.equal(one("resource").getAttribute("adlcp:scormtype"), "sco");
  assert.match(xml, /href="img\/a%26b\.png"/);
  assert.match(xml, /<item[^>]*>\s*<title>水循環<\/title>\s*<adlcp:masteryscore>/);
  assert.ok(xml.indexOf("<metadata>") < xml.indexOf("<organizations") && xml.indexOf("<organizations") < xml.indexOf("<resources>"));
});

test("manifest: allows several SCOs with unique identifiers", () => {
  const sco = (identifier: string) => ({ identifier, title: identifier, launch: "a.html", files: ["a.html"] });
  const xml = buildManifest({ identifier: "m", title: "M", version: "1", scos: [sco("one"), sco("two")] });
  assert.equal(xml.match(/<item /g)?.length, 2);
  assert.deepEqual(codes(zipSync({ "imsmanifest.xml": strToU8(xml), "a.html": strToU8("x") })), []);
  assert.throws(() => buildManifest({ identifier: "m", title: "M", version: "1", scos: [sco("one"), sco("one")] }), /unique/);
});

test("config: reports every problem at once", () => {
  assert.throws(
    () => parseConfig({ identifier: "1 bad", title: "", completion: "quiz", launch: "..\\x.html", pages: [] }),
    (error: Error) => ["identifier", "title", "masteryScore", "exactly one", "forward slashes", "non-empty"]
      .every((part) => error.message.includes(part)),
  );
  assert.throws(() => parseConfig(config({ launch: "../x.html" })), /inside the lesson folder/);
});

test("sample lesson: manifest at the root, every file listed, source files left out", async () => {
  const { zip, files, warnings } = await exportLesson(SAMPLE);
  const entries = unzipSync(zip);
  assert.deepEqual(Object.keys(entries).sort(), [...files].sort());
  assert.equal(Object.keys(entries)[0], "imsmanifest.xml");
  assert.ok(Object.keys(entries).every((name) => !name.includes("\\")));
  assert.ok(files.includes("notes/introduction.md.html") && files.includes("slides/slide1.svg"));
  for (const source of ["scorm.json", "quiz.json", "notes/introduction.md"]) assert.ok(!files.includes(source), source);
  assert.match(strFromU8(entries["notes/introduction.md.html"]!), /<strong>evaporates<\/strong>/);
  assert.match(strFromU8(entries["imsmanifest.xml"]!), /<adlcp:masteryscore>75</);
  assert.deepEqual(validatePackage(zip), []);
  assert.deepEqual(warnings, []);
  assert.deepEqual((await exportLesson(SAMPLE)).zip, zip, "the same input gives the same zip");
});

test("own HTML: adds the runtime without changing other bytes", async () => {
  // 0xB4 0xFA is Big5 text, which is not valid UTF-8.
  const page = Buffer.concat([Buffer.from("<!DOCTYPE html><html><head><title>"), Buffer.from([0xb4, 0xfa]), Buffer.from("</title></head></html>")]);
  const dir = await folder({ "web/start page.html": page, ".git/x": "x", "Thumbs.db": "x" });
  const { zip, files, warnings } = await exportLesson(dir, config({ launch: "web/start page.html", completion: "quiz", masteryScore: 60 }));
  const out = Buffer.from(unzipSync(zip)["web/start page.html"]!).toString("latin1");
  const tag = '<script src="../_scorm/scorm12.js" data-rule="quiz" data-mastery="60"></script>';
  assert.ok(out.includes(`<head>${tag}`));
  assert.equal(out.replace(tag, ""), page.toString("latin1"));
  assert.deepEqual(files, ["imsmanifest.xml", "_scorm/scorm12.js", "web/start page.html"]);
  assert.match(warnings.join(), /reportQuiz/);
});

test("own HTML that already uses SCORM is left alone", async () => {
  const html = "<html><head><script>API.LMSInitialize('')</script></head></html>";
  const { zip, warnings } = await exportLesson(await folder({ "index.html": html }), config({ launch: "index.html" }));
  assert.equal(strFromU8(unzipSync(zip)["index.html"]!), html);
  assert.match(warnings.join(), /already talks to SCORM/);
});

test("pages: slides sort by number, and video and PDF are accepted", async () => {
  const dir = await folder({ "s/10.png": "x", "s/2.png": "x", "v.mp4": "x", "d.pdf": "x" });
  const { zip } = await exportLesson(dir, config({ pages: [{ file: "s" }, { file: "v.mp4" }, { file: "d.pdf" }] }));
  const lesson = strFromU8(unzipSync(zip)["_scorm/lesson.js"]!);
  assert.ok(lesson.indexOf("s/2.png") < lesson.indexOf("s/10.png"));
  assert.match(lesson, /"kind":"video"/);
});

test("export explains what is wrong with the content", async () => {
  const dir = await folder({ "a.html": "x", "deck.pptx": "x", "bad.json": '{"questions":[{"text":"q","options":["a","b"],"answer":5}]}', "q.json": QUIZ });
  const fails = (extra: Partial<LessonConfig>, why: RegExp) => assert.rejects(exportLesson(dir, config(extra)), why);
  await fails({ launch: "missing.html" }, /Launch file not found/);
  await fails({ pages: [{ file: "missing.md" }] }, /Page not found/);
  await fails({ pages: [{ file: "deck.pptx" }] }, /images or PDF/);
  await fails({ pages: [{ file: "bad.json" }] }, /question 1: answer/);
  await fails({ pages: [{ file: "a.html" }], completion: "quiz", masteryScore: 50 }, /no page is a quiz/);
  await assert.rejects(exportLesson(await folder({ "_scorm/x.js": "x", "a.html": "x" }), config({ launch: "a.html" })), /reserved/);
});

test("validator: reports each broken package", () => {
  const xml = buildManifest({ identifier: "m", title: "M", version: "1", scos: [{ identifier: "s", title: "S", launch: "a b.html", files: ["a b.html", "c.js"] }] });
  const pack = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
  const good = { "imsmanifest.xml": xml, "a b.html": "x", "c.js": "x" };
  assert.deepEqual(codes(pack(good)), []);
  assert.deepEqual(codes(pack({ "imsmanifest.xml": xml, "c.js": "x" })), ["listed-file-missing", "launch-missing"]);
  assert.deepEqual(codes(pack({ ...good, "extra.png": "x" })), ["file-not-in-manifest"]);
  assert.deepEqual(codes(pack({ "lesson/imsmanifest.xml": xml, "lesson/a b.html": "x" })), ["manifest-not-at-root"]);
  assert.deepEqual(codes(pack({ "a.html": "x" })), ["manifest-missing"]);
  assert.deepEqual(codes(pack({ ...good, "imsmanifest.xml": "<manifest><a></manifest>" })), ["manifest-invalid-xml"]);
  assert.deepEqual(codes(pack({ ...good, "imsmanifest.xml": xml.replace(">1.2<", ">2004 4th Edition<") })), ["wrong-version"]);
  assert.deepEqual(codes(pack({ ...good, "imsmanifest.xml": xml.replace('identifierref="s-res"', 'identifierref="nope"') })), ["resource-missing"]);
  assert.ok(codes(pack({ ...good, "dir\\x.js": "x" })).includes("backslash-path"));
  assert.deepEqual(codes(strToU8("not a zip")), ["bad-zip"]);
});

test("CLI: exports, validates and returns useful exit codes", async () => {
  const dir = await folder({ "bad.zip": zipSync({ "a.html": strToU8("x") }) });
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [join(ROOT, "dist/src/cli.js"), ...args]);
  const out = join(dir, "new/sample.zip");
  assert.match((await run("export", SAMPLE, "--out", out)).stdout, /Wrote/);
  assert.deepEqual(validatePackage(await readFile(out)), []);
  assert.match((await run("validate", out)).stdout, /valid/);
  await assert.rejects(run("validate", join(dir, "bad.zip")), { code: 1 });
  await assert.rejects(run("export", dir), { code: 1 });
  await assert.rejects(run(), { code: 2 });
});
