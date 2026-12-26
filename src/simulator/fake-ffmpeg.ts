import { readFileSync } from "node:fs";
import { connect } from "node:net";

// Stands in for ffmpeg with a simulated camera, so that tests and development
// don't need ffmpeg. It takes the same arguments, and stops with "q" too.

const args = process.argv.slice(2);
if (args.includes("-version")) process.exit(0);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const after = (name: string) => args[args.indexOf(name) + 1] ?? "";
if (after("-rtsp_transport") !== "udp") fail("Only UDP keeps the slots free");
const { hostname, port } = new URL(after("-i"));

const pictures = [1, 2, 3, 4].map((n) =>
  readFileSync(new URL(`./samples/camera-${n}.jpg`, import.meta.url)),
);
let shown = 0;

const socket = connect(Number(port), hostname, () => socket.write("PLAY\n"));
let connected = false;
socket.on("connect", () => {
  connected = true;
});
socket.on("data", (data) => {
  const text = String(data);
  if (text.includes("REFUSED")) fail("The camera refused another viewer");
  if (text.includes("BYE")) process.exit(0);
  if (!text.includes("PICTURE")) return;
  const jpeg = pictures[shown++ % pictures.length] as Buffer;
  process.stdout.write(
    `--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: ${jpeg.length}\r\n\r\n`,
  );
  process.stdout.write(jpeg);
  process.stdout.write("\r\n");
});
// Like ffmpeg with UDP, it doesn't notice that the printer is gone.
socket.on("error", (error) => {
  if (!connected) fail(error.message);
});

process.stdin.on("data", (data) => {
  if (String(data).includes("q")) socket.write("TEARDOWN\n");
});
// Keeps it running, whatever happens to the connection.
setInterval(() => {}, 60_000);
