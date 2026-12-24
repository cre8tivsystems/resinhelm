import { find } from "./udp.ts";

const target = process.argv[2] ?? "255.255.255.255";
console.log(`Asking ${target} on UDP port 3000...`);
const printers = await find(target);
if (printers.length === 0) {
  console.log("No printers replied. Try: node src/discover.ts <printer IP>");
  console.log("A firewall, a VPN or a separate network can block the broadcast.");
  process.exitCode = 1;
}
for (const p of printers) {
  console.log(`${p.ip}  ${p.model}  "${p.name}"  firmware ${p.firmware}  protocol ${p.protocol}`);
}
