import { DOMParser, type Element } from "@xmldom/xmldom";
import { unzipSync } from "fflate";

export interface Issue {
  level: "error" | "warning";
  code: string;
  message: string;
}

/** The attribute that marks a SCO, by version. Its namespace and its capital T both changed. */
const SCO_12 = ["http://www.adlnet.org/xsd/adlcp_rootv1p2", "scormtype"] as const;
const SCO_2004 = ["http://www.adlnet.org/xsd/adlcp_v1p3", "scormType"] as const;
const VERSIONS_2004 = ["2004 4th Edition", "2004 3rd Edition"];

/** Turns a manifest href into a path in the zip. Returns undefined for external URLs. */
function hrefToPath(base: string, href: string): string | undefined {
  const full = base + href;
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(full)) return undefined;
  const clean = full.replace(/[?#].*$/, "");
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

/** Checks a SCORM 1.2 or 2004 zip for the mistakes that stop an LMS from importing or launching it. */
export function validatePackage(zip: Uint8Array): Issue[] {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], code: string, message: string): void => { issues.push({ level, code, message }); };

  const names: string[] = [];
  let manifestData: Uint8Array | undefined;
  try {
    const found = unzipSync(zip, {
      filter: (entry) => {
        names.push(entry.name);
        return entry.name === "imsmanifest.xml";
      },
    });
    manifestData = found["imsmanifest.xml"];
  } catch {
    add("error", "bad-zip", "The file is not a readable zip");
    return issues;
  }

  for (const name of names) if (name.includes("\\")) add("error", "backslash-path", `Zip path uses backslashes: ${name}`);
  const files = new Set(names.filter((name) => !name.endsWith("/")));

  if (!manifestData) {
    const nested = names.find((name) => /(^|[\\/])imsmanifest\.xml$/i.test(name));
    if (nested) add("error", "manifest-not-at-root", `imsmanifest.xml must be at the top of the zip, but it is at ${nested}`);
    else add("error", "manifest-missing", "The zip has no imsmanifest.xml");
    return issues;
  }

  let root: Element | null = null;
  try {
    const parser = new DOMParser({ onError: (_level, message) => { throw new Error(message); } });
    root = parser.parseFromString(new TextDecoder().decode(manifestData), "text/xml").documentElement;
  } catch (error) {
    add("error", "manifest-invalid-xml", `imsmanifest.xml is not valid XML: ${(error as Error).message}`);
    return issues;
  }
  if (!root || root.localName !== "manifest") {
    add("error", "manifest-invalid-xml", "The top element of imsmanifest.xml must be <manifest>");
    return issues;
  }

  const all = (name: string): Element[] => Array.from(root.getElementsByTagNameNS("*", name));
  const version = all("schemaversion")[0]?.textContent?.trim();
  const is2004 = VERSIONS_2004.includes(version ?? "");
  const knownVersion = version === "1.2" || is2004;
  if (!knownVersion) {
    add("error", "wrong-version", `schemaversion must be "1.2" or "${VERSIONS_2004.join('" or "')}", found ${version || "nothing"}`);
  }
  const [scoNamespace, scoAttribute] = is2004 ? SCO_2004 : SCO_12;

  const seen = new Set<string>();
  for (const element of [root, ...all("organization"), ...all("item"), ...all("resource")]) {
    const id = element.getAttribute("identifier");
    if (!id) add("error", "identifier-missing", `<${element.localName}> has no identifier`);
    else if (seen.has(id)) add("error", "identifier-duplicate", `Identifier is used twice: ${id}`);
    else seen.add(id);
  }

  const listed = new Set<string>(["imsmanifest.xml"]);
  const resources = new Map<string, Element>();
  const baseOf = (element: Element): string => element.getAttribute("xml:base") ?? "";
  const packageBase = baseOf(root) + (all("resources")[0] ? baseOf(all("resources")[0]!) : "");
  for (const resource of all("resource")) {
    resources.set(resource.getAttribute("identifier") ?? "", resource);
    const base = packageBase + baseOf(resource);
    for (const file of Array.from(resource.getElementsByTagNameNS("*", "file"))) {
      const path = hrefToPath(base, file.getAttribute("href") ?? "");
      if (path === undefined) continue;
      listed.add(path);
      if (!files.has(path)) add("error", "listed-file-missing", `The manifest lists a file that is not in the zip: ${path}`);
    }
  }

  const launchable = all("item").filter((item) => item.getAttribute("identifierref"));
  if (!launchable.length) add("error", "no-launchable-item", "The manifest has no item that launches a resource");
  for (const item of launchable) {
    const ref = item.getAttribute("identifierref")!;
    const resource = resources.get(ref);
    if (!resource) {
      add("error", "resource-missing", `An item points to a resource that does not exist: ${ref}`);
      continue;
    }
    if (knownVersion && resource.getAttributeNS(scoNamespace, scoAttribute) !== "sco") {
      add("warning", "not-a-sco", `Resource ${ref} is not marked adlcp:${scoAttribute}="sco" for this SCORM version, so its score will not be tracked`);
    }
    const href = resource.getAttribute("href");
    const launch = hrefToPath(packageBase + baseOf(resource), href ?? "");
    if (!href) add("error", "launch-missing", `Resource ${ref} has no launch file`);
    else if (launch !== undefined && !files.has(launch)) {
      add("error", "launch-missing", `The launch file is not in the zip: ${launch}`);
    }
  }

  for (const name of files) {
    if (!listed.has(name) && !name.includes("\\")) {
      add("error", "file-not-in-manifest", `A file in the zip is not listed in the manifest: ${name}`);
    }
  }
  return issues;
}
