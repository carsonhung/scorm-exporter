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

export function buildManifest(input: ManifestInput): string {
  if (input.scos.length === 0) throw new Error("A package needs at least one SCO");
  const ids = [input.identifier, `${input.identifier}-org`];
  for (const sco of input.scos) {
    ids.push(`${sco.identifier}-item`, `${sco.identifier}-res`);
    if (!sco.files.includes(sco.launch)) throw new Error(`Launch file is not in the file list: ${sco.launch}`);
  }
  if (new Set(ids).size !== ids.length) throw new Error("SCO identifiers must be unique");

  const org = escapeXml(`${input.identifier}-org`);
  const items = input.scos.map((sco) => {
    const mastery = sco.masteryScore === undefined
      ? "" : `\n        <adlcp:masteryscore>${sco.masteryScore}</adlcp:masteryscore>`;
    const id = escapeXml(sco.identifier);
    return `      <item identifier="${id}-item" identifierref="${id}-res" isvisible="true">
        <title>${escapeXml(sco.title)}</title>${mastery}
      </item>`;
  });
  const resources = input.scos.map((sco) => {
    const files = [...new Set(sco.files)].sort()
      .map((file) => `      <file href="${escapeXml(toHref(file))}"/>`).join("\n");
    return `    <resource identifier="${escapeXml(sco.identifier)}-res" type="webcontent" adlcp:scormtype="sco" href="${escapeXml(toHref(sco.launch))}">
${files}
    </resource>`;
  });

  // No xsi:schemaLocation: it would point at XSD files that are not in the package.
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="${escapeXml(input.identifier)}" version="${escapeXml(input.version)}"
  xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="${org}">
    <organization identifier="${org}">
      <title>${escapeXml(input.title)}</title>
${items.join("\n")}
    </organization>
  </organizations>
  <resources>
${resources.join("\n")}
  </resources>
</manifest>
`;
}
