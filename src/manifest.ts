export interface ScoInput {
  identifier: string;
  title: string;
  /** Launch file, relative to the package root, with forward slashes. */
  launch: string;
  /** Every file this SCO needs, including the launch file. */
  files: string[];
  masteryScore?: number;
}

export interface ManifestInput {
  identifier: string;
  title: string;
  version: string;
  /** The exporter writes one SCO today; the manifest already allows several. */
  scos: ScoInput[];
}

export function escapeXml(text: string): string {
  return text
    // Characters that XML 1.0 forbids, even when escaped.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Manifest hrefs are URLs, so spaces, '#', '%' and so on must be encoded. */
export function toHref(path: string): string {
  return path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
}

/** Each output format has its own manifest builder, so adding a format does not touch the exporter's other steps. */
export type PackageFormat = "scorm12" | "scorm2004";

/** The manifest's file name at the top of the zip. */
export const MANIFEST_FILE: Record<PackageFormat, string> = { scorm12: "imsmanifest.xml", scorm2004: "imsmanifest.xml" };

interface ScormDialect {
  schemaVersion: string;
  namespaces: Record<string, string>;
  scormType: string;
  /** Extra XML after an item's title. */
  item(sco: ScoInput): string;
  /** Extra XML after the organization's items. */
  organization: string;
}

const DIALECTS: Record<PackageFormat, ScormDialect> = {
  scorm12: {
    schemaVersion: "1.2",
    namespaces: {
      xmlns: "http://www.imsproject.org/xsd/imscp_rootv1p1p2",
      "xmlns:adlcp": "http://www.adlnet.org/xsd/adlcp_rootv1p2",
    },
    scormType: "scormtype",
    item: (sco) => (sco.masteryScore === undefined
      ? "" : `\n        <adlcp:masteryscore>${sco.masteryScore}</adlcp:masteryscore>`),
    organization: "",
  },
  // 4th Edition. The lesson itself decides pass or fail, so there is no pass mark here.
  scorm2004: {
    schemaVersion: "2004 4th Edition",
    namespaces: {
      xmlns: "http://www.imsglobal.org/xsd/imscp_v1p1",
      "xmlns:adlcp": "http://www.adlnet.org/xsd/adlcp_v1p3",
      "xmlns:imsss": "http://www.imsglobal.org/xsd/imsss",
    },
    scormType: "scormType",
    // Stops the LMS from marking a lesson complete or passed by itself when it has not heard yet.
    item: () => `
        <imsss:sequencing>
          <imsss:deliveryControls completionSetByContent="true" objectiveSetByContent="true"/>
        </imsss:sequencing>`,
    // Lets the LMS start the lesson with either "start" or a click in its menu.
    organization: `
      <imsss:sequencing>
        <imsss:controlMode choice="true" flow="true"/>
      </imsss:sequencing>`,
  },
};

export const FORMATS = Object.keys(DIALECTS) as PackageFormat[];

export function buildManifest(input: ManifestInput, format: PackageFormat = "scorm12"): string {
  const dialect = DIALECTS[format];
  if (!dialect) throw new Error(`Unknown package format: ${format}`);
  if (input.scos.length === 0) throw new Error("A package needs at least one SCO");
  const ids = [input.identifier, `${input.identifier}-org`];
  for (const sco of input.scos) {
    ids.push(`${sco.identifier}-item`, `${sco.identifier}-res`);
    if (!sco.files.includes(sco.launch)) throw new Error(`Launch file is not in the file list: ${sco.launch}`);
  }
  if (new Set(ids).size !== ids.length) throw new Error("SCO identifiers must be unique");

  const org = escapeXml(`${input.identifier}-org`);
  const items = input.scos.map((sco) => {
    const id = escapeXml(sco.identifier);
    return `      <item identifier="${id}-item" identifierref="${id}-res" isvisible="true">
        <title>${escapeXml(sco.title)}</title>${dialect.item(sco)}
      </item>`;
  });
  const resources = input.scos.map((sco) => {
    const files = [...new Set(sco.files)].sort()
      .map((file) => `      <file href="${escapeXml(toHref(file))}"/>`).join("\n");
    return `    <resource identifier="${escapeXml(sco.identifier)}-res" type="webcontent" adlcp:${dialect.scormType}="sco" href="${escapeXml(toHref(sco.launch))}">
${files}
    </resource>`;
  });

  const namespaces = Object.entries(dialect.namespaces).map(([name, uri]) => `${name}="${uri}"`).join("\n  ");
  // No xsi:schemaLocation: it would point at XSD files that are not in the package.
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="${escapeXml(input.identifier)}" version="${escapeXml(input.version)}"
  ${namespaces}>
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>${dialect.schemaVersion}</schemaversion>
  </metadata>
  <organizations default="${org}">
    <organization identifier="${org}">
      <title>${escapeXml(input.title)}</title>
${items.join("\n")}${dialect.organization}
    </organization>
  </organizations>
  <resources>
${resources.join("\n")}
  </resources>
</manifest>
`;
}
