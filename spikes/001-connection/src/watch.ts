import { spawnSync } from "node:child_process";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { CameraMode } from "./sdcp.ts";
import { Session } from "./session.ts";
import { find } from "./udp.ts";

const usage = `Usage: node src/watch.ts <printer IP> [options]

  --camera <print|now|off>   print: from layer 3 to the end of a print (default)
                             now: also while the printer is idle
                             off: status only
  --video-command            ask the printer to enable the stream first (command 386)
  --camera-timeout <n>       seconds that ffmpeg waits for the printer (default 15)
  --seconds <n>              stop after n seconds
  --mainboard-id <id>        only if the printer doesn't answer the lookup`;

function fail(text: string): never {
  console.error(`${text}\n\n${usage}`);
  process.exit(2);
}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        camera: { type: "string", default: "print" },
        "video-command": { type: "boolean", default: false },
        "camera-timeout": { type: "string", default: "15" },
        seconds: { type: "string" },
        "mainboard-id": { type: "string" },
      },
    });
  } catch (err) {
    fail((err as Error).message);
  }
}

const { values, positionals } = readArgs();
const ip = positionals[0] ?? "";
if (!isIPv4(ip)) fail("Give the printer's IP address.");
if (!["print", "now", "off"].includes(values.camera)) fail("--camera must be print, now or off.");
const seconds = values.seconds === undefined ? undefined : Number(values.seconds);
if (seconds !== undefined && !(seconds > 0)) fail("--seconds must be a positive number.");
const timeoutSeconds = Number(values["camera-timeout"]);
if (!(Number.isFinite(timeoutSeconds) && timeoutSeconds > 0)) fail("--camera-timeout must be a positive number.");
if (values.camera !== "off" && spawnSync("ffmpeg", ["-version"]).status !== 0) {
  fail("ffmpeg was not found. Install it, or use --camera off.");
}

mkdirSync("logs", { recursive: true });
const base = join("logs", new Date().toISOString().replace(/[:.]/g, "-"));
const file = createWriteStream(`${base}.jsonl`);
const log = (line: string, raw?: unknown) => {
  const time = new Date().toISOString();
  file.write(`${JSON.stringify(raw === undefined ? { time, event: line } : { time, raw })}\n`);
  if (line) console.log(`${new Date().toLocaleTimeString()}  ${line}`);
};

log("looking up the printer");
const printer = (await find(ip).catch(() => []))[0];
if (!printer) log("no reply to the lookup; connecting anyway");
else log(`${printer.model}, firmware ${printer.firmware}, protocol ${printer.protocol}`);

const session = new Session({
  connection: {
    url: `ws://${ip}:3030/websocket`,
    mainboardId: values["mainboard-id"] ?? printer?.mainboardId ?? "",
    connectionId: printer?.connectionId ?? "",
  },
  camera: { url: `rtsp://${ip}:554/video`, timeoutSeconds },
  mode: values.camera as CameraMode,
  videoCommand: values["video-command"],
  log,
  confirmKill: async () => {
    if (!process.stdin.isTTY) {
      log("still waiting; not forcing it because nobody is here to agree");
      return false;
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    prompt.on("SIGINT", () => console.log('\nType "kill", or press Enter to keep waiting.'));
    const answer = await prompt.question('Forcing ffmpeg to stop can leave a camera slot stuck until a power cycle.\nType "kill" to force it, or press Enter to keep waiting: ');
    prompt.close();
    return answer.trim().toLowerCase() === "kill";
  },
});

let ending = false;
async function end(why: string, code = 0): Promise<void> {
  if (ending) return log("already stopping; please wait so the camera slot is released");
  ending = true;
  log(`stopping: ${why}`);
  await session.stop();
  const summary = session.summary();
  writeFileSync(`${base}-summary.json`, `${JSON.stringify(summary, null, 2)}\n`);
  console.log("\nSummary");
  console.table(summary);
  console.log(`Saved ${base}.jsonl and ${base}-summary.json`);
  file.end(() => process.exit(code));
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) process.on(signal, () => void end(signal));
process.on("uncaughtException", (err) => void end(`unexpected error: ${err.stack ?? err.message}`, 1));
process.on("unhandledRejection", (err) => void end(`unexpected error: ${String(err)}`, 1));

session.start();
if (seconds) setTimeout(() => void end(`${seconds}s are up`), seconds * 1000);
