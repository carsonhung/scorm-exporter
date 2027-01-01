import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, type Zippable } from "fflate";
import { marked } from "marked";
import { CONFIG_FILE, RESERVED_DIR, parseConfig, type LessonConfig } from "./config.js";
import { MANIFEST_FILE, buildManifest, escapeXml, toHref, type PackageFormat } from "./manifest.js";
import { parseQuiz, type Question } from "./quiz.js";
import { validatePackage } from "./validate.js";

export interface ExportResult {
  zip: Uint8Array;
  files: string[];
  warnings: string[];
}

interface PlayerPage {
  title: string;
  kind: "frame" | "image" | "video" | "quiz";
  src?: string;
  questions?: Question[];
}

const BROWSER_DIR = fileURLToPath(new URL("../browser/", import.meta.url));
const IMAGES = [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"];
const VIDEOS = [".mp4", ".webm"];
const STORED = new Set([...VIDEOS, ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp3", ".zip", ".woff2"]);
const IGNORED = new Set(["node_modules", "thumbs.db", "desktop.ini", "__macosx"]);

async function readFolder(root: string, warnings: string[]): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const walk = async (prefix: string): Promise<void> => {
    const entries = await readdir(join(root, prefix), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = prefix + entry.name;
      if (entry.name.startsWith(".") || IGNORED.has(entry.name.toLowerCase())) continue;
      if (entry.isDirectory()) await walk(`${path}/`);
      else if (entry.isFile()) files.set(path, await readFile(join(root, path)));
      else warnings.push(`Skipped ${path}: links are not followed`);
    }
  };
  await walk("");
  return files;
}

const text = (data: Uint8Array): string => new TextDecoder().decode(data);
const bytes = (data: string): Uint8Array => new TextEncoder().encode(data);

/** Adds the runtime to an HTML page byte for byte, so pages in any ASCII-based encoding survive. */
function injectRuntime(html: Uint8Array, launch: string, config: LessonConfig, format: PackageFormat): Uint8Array {
  if ((html[0] === 0xff && html[1] === 0xfe) || (html[0] === 0xfe && html[1] === 0xff)) {
    throw new Error(`${launch} is UTF-16. Save it as UTF-8 first.`);
  }
  const source = Buffer.from(html).toString("latin1");
  const up = "../".repeat(launch.split("/").length - 1);
  const mastery = config.masteryScore === undefined ? "" : ` data-mastery="${config.masteryScore}"`;
  const tag = `<script src="${up}${RESERVED_DIR}/tracker.js" data-format="${format}" data-rule="${config.completion}"${mastery}></script>`;
  const at = /<head(\s[^>]*)?>/i.exec(source) ?? /<html(\s[^>]*)?>/i.exec(source) ?? /<!doctype[^>]*>/i.exec(source);
  const cut = at ? at.index + at[0].length : source.startsWith("\xEF\xBB\xBF") ? 3 : 0;
  return Buffer.from(source.slice(0, cut) + tag + source.slice(cut), "latin1");
}

function prepareLaunch(files: Map<string, Uint8Array>, config: LessonConfig, format: PackageFormat, warnings: string[]): string {
  const launch = config.launch!;
  const page = files.get(launch);
  if (!page) throw new Error(`Launch file not found: ${launch}`);
  if (!/\.html?$/i.test(launch)) throw new Error(`Launch file must be an HTML page: ${launch}`);
  const scripts = [...files].filter(([name]) => /\.(html?|m?js)$/i.test(name)).map(([, data]) => text(data));
  const mentions = (pattern: RegExp): boolean => scripts.some((source) => pattern.test(source));
  const own = { scorm12: mentions(/LMSInitialize/), scorm2004: mentions(/API_1484_11/) };
  if (own.scorm12 || own.scorm2004) {
    if (!own[format]) {
      throw new Error(`This content has its own ${own.scorm12 ? "SCORM 1.2" : "SCORM 2004"} code, so it cannot be exported as ${format}`);
    }
    warnings.push("This content already talks to SCORM, so the runtime was not added to the launch page");
  } else {
    files.set(launch, injectRuntime(page, launch, config, format));
    if (config.completion === "quiz" && !mentions(/reportQuiz/)) {
      warnings.push("No page calls LessonTracker.session.reportQuiz(score), so the LMS will never get a score");
    }
    if (config.completion === "viewed" && !mentions(/LessonTracker\.session\.complete/)) {
      warnings.push("No page calls LessonTracker.session.complete(), so the LMS will never mark this lesson complete");
    }
  }
  return launch;
}

function markdownPage(title: string, source: string): string {
  const body = marked.parse(source, { async: false });
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escapeXml(title)}</title>
<style>body{font:1.05rem/1.6 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:1.5rem;color:#1c2430}
img{max-width:100%}pre{overflow:auto;background:#f2f4f7;padding:1rem}table{border-collapse:collapse}
td,th{border:1px solid #c5ccd6;padding:.4rem .6rem}</style></head>
<body>
${body}</body></html>
`;
}

function preparePages(files: Map<string, Uint8Array>, config: LessonConfig): PlayerPage[] {
  const pages: PlayerPage[] = [];
  const sources: string[] = [];
  for (const { file, title } of config.pages!) {
    const folder = `${file.replace(/\/$/, "")}/`;
    const data = files.get(file);
    if (!data) {
      const slides = [...files.keys()]
        .filter((name) => name.startsWith(folder) && IMAGES.includes(extname(name).toLowerCase()))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      if (!slides.length) throw new Error(`Page not found: ${file}`);
      slides.forEach((slide, i) => pages.push({
        title: `${title ?? "Slide"} ${i + 1}`, kind: "image", src: `../${toHref(slide)}`,
      }));
      continue;
    }
    const ext = extname(file).toLowerCase();
    const name = title ?? file.split("/").pop()!.replace(/\.[^.]+$/, "");
    const src = `../${toHref(file)}`;
    if (ext === ".md") {
      const target = `${file}.html`;
      if (files.has(target) && !sources.includes(file)) throw new Error(`${target} would be overwritten. Rename it.`);
      files.set(target, bytes(markdownPage(name, text(data))));
      sources.push(file);
      pages.push({ title: name, kind: "frame", src: `../${toHref(target)}` });
    } else if (ext === ".json") {
      pages.push({ title: name, kind: "quiz", questions: parseQuiz(text(data), file) });
      sources.push(file);
    } else if ([".html", ".htm", ".pdf"].includes(ext)) pages.push({ title: name, kind: "frame", src });
    else if (IMAGES.includes(ext)) pages.push({ title: name, kind: "image", src });
    else if (VIDEOS.includes(ext)) pages.push({ title: name, kind: "video", src });
    else if ([".ppt", ".pptx", ".key", ".odp"].includes(ext)) {
      throw new Error(`Browsers cannot show ${file}. Export the slides as images or PDF and list those instead.`);
    } else throw new Error(`Unsupported page type: ${file}`);
  }
  // Their content is now in the generated pages.
  for (const source of sources) files.delete(source);
  if (config.completion === "quiz" && !pages.some((page) => page.kind === "quiz")) {
    throw new Error('completion is "quiz" but no page is a quiz file (.json)');
  }
  return pages;
}

export interface ExportOptions {
  /** Used instead of the folder's scorm.json. */
  config?: LessonConfig;
  /** Default: "scorm12", the version that Moodle supports. */
  format?: PackageFormat;
}

/** Builds a package in memory from a lesson folder. The same folder works for every format. */
export async function exportLesson(folder: string, options: ExportOptions = {}): Promise<ExportResult> {
  const format = options.format ?? "scorm12";
  let config = options.config;
  const warnings: string[] = [];
  const files = await readFolder(folder, warnings);
  if (!config) {
    const raw = files.get(CONFIG_FILE);
    if (!raw) throw new Error(`No ${CONFIG_FILE} in ${folder}`);
    try {
      config = JSON.parse(text(raw)) as LessonConfig;
    } catch (error) {
      throw new Error(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`);
    }
  }
  const lesson = parseConfig(config);
  files.delete(CONFIG_FILE);
  for (const name of files.keys()) {
    if (name.toLowerCase() === "imsmanifest.xml") throw new Error("The folder already has an imsmanifest.xml. Remove it first.");
    if (name.toLowerCase().startsWith(`${RESERVED_DIR}/`)) throw new Error(`The folder name ${RESERVED_DIR} is reserved`);
  }

  const asset = (name: string): Promise<Uint8Array> => readFile(join(BROWSER_DIR, name));
  let launch: string;
  if (lesson.launch) launch = prepareLaunch(files, lesson, format, warnings);
  else {
    const pages = preparePages(files, lesson);
    const data = { title: lesson.title, rule: lesson.completion, mastery: lesson.masteryScore ?? null, format, pages };
    launch = `${RESERVED_DIR}/index.html`;
    files.set(launch, bytes(text(await asset("player.html")).replace("{{title}}", () => escapeXml(lesson.title))));
    files.set(`${RESERVED_DIR}/lesson.js`, bytes(`window.LESSON = ${JSON.stringify(data)};\n`));
    files.set(`${RESERVED_DIR}/player.js`, await asset("player.js"));
    files.set(`${RESERVED_DIR}/player.css`, await asset("player.css"));
  }
  files.set(`${RESERVED_DIR}/tracker.js`, await asset("tracker.js"));

  const names = [...files.keys()].sort();
  const manifest = buildManifest({
    identifier: lesson.identifier, title: lesson.title, version: lesson.version,
    scos: [{
      identifier: `${lesson.identifier}-sco1`, title: lesson.title, launch, files: names,
      ...(lesson.masteryScore === undefined ? {} : { masteryScore: lesson.masteryScore }),
    }],
  }, format);

  // A fixed date makes the same input give the same zip.
  const mtime = new Date(2020, 0, 1);
  const entries: Zippable = { [MANIFEST_FILE[format]]: [bytes(manifest), { mtime }] };
  for (const name of names) {
    entries[name] = [files.get(name)!, { mtime, level: STORED.has(extname(name).toLowerCase()) ? 0 : 6 }];
  }
  const zip = zipSync(entries);
  const errors = validatePackage(zip).filter((issue) => issue.level === "error");
  if (errors.length) throw new Error(`The package failed validation:\n- ${errors.map((e) => e.message).join("\n- ")}`);
  return { zip, files: [MANIFEST_FILE[format], ...names], warnings };
}

export async function exportLessonToFile(folder: string, out: string, options: ExportOptions = {}): Promise<ExportResult> {
  const result = await exportLesson(folder, options);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, result.zip);
  return result;
}
