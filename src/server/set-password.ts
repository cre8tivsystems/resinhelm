import { createInterface, type Interface } from "node:readline";
import { Writable } from "node:stream";
import { savePassword } from "./access/password.ts";
import { readDataFolder } from "./config.ts";

// Asks for the password, rather than taking it as an argument, which would stay
// in the shell's history.

const typed = process.stdin.isTTY === true;

function ask(lines: Interface, question: string): Promise<string> {
  process.stdout.write(question);
  return new Promise((resolve, reject) => {
    lines.once("close", () => reject(new Error("Nothing was changed.")));
    lines.once("line", (line) => {
      process.stdout.write("\n");
      resolve(line);
    });
  });
}

async function setPassword(): Promise<void> {
  const lines = createInterface({
    input: process.stdin,
    // Doesn't show what is typed.
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: typed,
  });
  try {
    const password = await ask(lines, "New password: ");
    if (typed && (await ask(lines, "Same password again: ")) !== password) {
      throw new Error("The two passwords differ. Nothing was changed.");
    }
    await savePassword(readDataFolder(process.env.RESINHELM_DATA), password);
  } finally {
    lines.close();
  }
}

try {
  await setPassword();
  console.log("The password is set. If ResinHelm is running, restart it now.");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
