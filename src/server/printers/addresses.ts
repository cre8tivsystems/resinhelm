import { BlockList, isIPv4 } from "node:net";

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8);
PRIVATE.addSubnet("172.16.0.0", 12);
PRIVATE.addSubnet("192.168.0.0", 16);

/** True for an IPv4 address that only exists on a local network. */
export function isPrivateAddress(address: string): boolean {
  return isIPv4(address) && PRIVATE.check(address);
}
