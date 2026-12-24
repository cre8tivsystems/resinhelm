import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isObject, parseMessage } from "./sdcp.ts";

// Text is replaced unless it is listed here, so a field we didn't expect stays private.
const KEEP = new Set(["FirmwareVersion", "ProtocolVersion", "MachineName", "BrandName", "Resolution", "XYZsize", "Capabilities", "SupportFileType"]);

export function sanitise(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => sanitise(v, key));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitise(v, k)]));
  if (typeof value === "string") {
    if (KEEP.has(key) || value === "") return value;
    if (key === "Topic") return `${value.split("/").slice(0, 2).join("/")}/0000000000000000`;
    if (key === "MainboardID") return "0000000000000000";
    return `example-${key.toLowerCase() || "text"}`;
  }
  if (typeof value === "number" && /time|date/i.test(key) && value > 1_000_000_000) return 1_700_000_000;
  return value;
}

/** One example of each distinct kind of message and printer state. */
export function pickSamples(lines: string[]): Map<string, unknown> {
  const picked = new Map<string, unknown>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const { raw } = JSON.parse(line) as { raw?: unknown };
    if (!isObject(raw) || typeof raw.Topic !== "string") continue;
    const m = parseMessage(raw);
    const topic = raw.Topic.split("/")[1]?.replace(/[^a-z]/gi, "") || "unknown";
    const detail = m.kind === "status" ? `-${m.status.machine.join("+")}-${m.status.print ?? "x"}` : m.kind === "response" ? `-${m.cmd ?? "x"}` : "";
    const name = `${topic}${detail}`;
    if (!picked.has(name)) picked.set(name, sanitise(raw));
  }
  return picked;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const input = process.argv[2];
  if (!input) {
    console.error("Usage: node src/samples.ts logs/<file>.jsonl");
    process.exit(2);
  }
  mkdirSync("samples", { recursive: true });
  for (const [name, message] of pickSamples(readFileSync(input, "utf8").split("\n"))) {
    writeFileSync(join("samples", `${name}.json`), `${JSON.stringify(message, null, 2)}\n`);
    console.log(`samples/${name}.json`);
  }
  console.log("Read each file before you share it.");
}
