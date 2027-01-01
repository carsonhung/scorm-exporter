#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exportLessonToFile } from "./export.js";
import { FORMATS, type PackageFormat } from "./manifest.js";
import { validatePackage } from "./validate.js";

const USAGE = `Usage:
  scorm-exporter export <lesson-folder> [--format scorm12|scorm2004] [--out <file.zip>]
  scorm-exporter validate <file.zip>`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { format: { type: "string", short: "f", default: "scorm12" }, out: { type: "string", short: "o" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const [command, target] = positionals;
  if (positionals.length !== 2 || !target || (command !== "export" && command !== "validate")) {
    console.error(USAGE);
    return 2;
  }
  if (command === "export") {
    const format = values.format as PackageFormat;
    if (!FORMATS.includes(format)) {
      console.error(`Unknown format "${format}". Use one of: ${FORMATS.join(", ")}`);
      return 2;
    }
    const out = resolve(values.out ?? `${basename(resolve(target))}-${format}.zip`);
    const result = await exportLessonToFile(target, out, { format });
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
    console.log(`Wrote ${out} (${result.files.length} files)`);
    return 0;
  }
  const issues = validatePackage(await readFile(target));
  for (const issue of issues) console.log(`${issue.level}: ${issue.message} [${issue.code}]`);
  const errors = issues.filter((issue) => issue.level === "error").length;
  console.log(errors ? `${errors} error(s) found` : "The package is valid");
  return errors ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
