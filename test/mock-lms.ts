/** Opens an exported zip in a mock LMS for checking by hand: npm run preview -- lesson.zip */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { validatePackage } from "../src/index.js";

const TYPES: Record<string, string> = {
  ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".pdf": "application/pdf",
};
const zip = readFileSync(process.argv[2] ?? "out/sample-lesson-scorm12.zip");
const errors = validatePackage(zip).filter((issue) => issue.level === "error");
if (errors.length) throw new Error(errors.map((issue) => issue.message).join("\n"));
const files = unzipSync(zip);
const manifest = new DOMParser().parseFromString(strFromU8(files["imsmanifest.xml"]!), "text/xml");
const launch = manifest.getElementsByTagNameNS("*", "resource")[0]!.getAttribute("href")!;
const mastery = manifest.getElementsByTagNameNS("*", "masteryscore")[0]?.textContent ?? "";

const is2004 = manifest.getElementsByTagNameNS("*", "schemaversion")[0]?.textContent !== "1.2";

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><title>Mock LMS</title>
<style>body{margin:0;font:14px system-ui;display:grid;grid-template-columns:1fr 20rem;height:100vh}iframe{width:100%;height:100%;border:0}aside{padding:.5rem;overflow:auto;border-left:1px solid #999}pre{white-space:pre-wrap;word-break:break-all}</style>
<div id="stage"></div><aside><b>Mock LMS record</b><br><button id="close">Close lesson</button> <button id="reset">New attempt</button><pre id="log"></pre></aside>
<script type="module">
import { MockApi } from "/mock-api.js";
import { MockApi2004 } from "/mock-api-2004.js";
const is2004 = ${is2004};
const KEY = "mock-lms:" + is2004 + ${JSON.stringify(launch)};
const mastery = ${JSON.stringify(mastery)};
const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
const api = window[is2004 ? "API_1484_11" : "API"] = is2004 ? new MockApi2004(saved) : new MockApi(saved, mastery);
const show = () => { document.getElementById("log").textContent = JSON.stringify(api.data, null, 1) + "\\n" + api.calls.join("\\n"); };
for (const name of is2004 ? ["Commit", "Terminate"] : ["LMSCommit", "LMSFinish"]) {
  const real = api[name].bind(api);
  api[name] = (arg) => { const result = real(arg); localStorage.setItem(KEY, JSON.stringify(api.data)); return result; };
}
setInterval(show, 300);
const frame = document.createElement("iframe");
frame.src = "/content/" + ${JSON.stringify(launch)};
document.getElementById("stage").append(frame);
document.getElementById("close").onclick = () => { frame.src = "about:blank"; };
document.getElementById("reset").onclick = () => { frame.src = "about:blank"; setTimeout(() => { localStorage.removeItem(KEY); location.reload(); }, 300); };
</script>`;

const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
  const send = (type: string, body: string | Uint8Array): void => { response.writeHead(200, { "content-type": type }).end(body); };
  if (path === "/") return send("text/html", PAGE);
  if (path === "/mock-api.js" || path === "/mock-api-2004.js") {
    return send("text/javascript", readFileSync(new URL(`.${path}`, import.meta.url)));
  }
  const name = path.replace(/^\/content\//, "");
  if (path.startsWith("/content/") && Object.hasOwn(files, name)) {
    return send(TYPES[extname(name).toLowerCase()] ?? "application/octet-stream", files[name]!);
  }
  response.writeHead(404).end("Not found");
});
server.listen(Number(process.env.PORT ?? 4173), "127.0.0.1", () => console.log(`Mock LMS: http://localhost:${process.env.PORT ?? 4173}`));
