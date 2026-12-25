import { expect, test } from "@jest/globals";
import { isPrivateAddress } from "./addresses.ts";

test.each([
  "10.0.0.1",
  "10.255.255.254",
  "172.16.0.1",
  "172.31.255.254",
  "192.168.0.1",
])("%s is private", (address) => {
  expect(isPrivateAddress(address)).toBe(true);
});

test.each([
  "9.255.255.255",
  "11.0.0.1",
  "172.15.255.255",
  "172.32.0.1",
  "192.167.0.1",
  "192.169.0.1",
  "192.0.2.1",
  "127.0.0.1",
  "0.0.0.0",
  "169.254.0.1",
  "100.64.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::1",
  "fd00::1",
  "::ffff:10.0.0.1",
  "localhost",
  "printer.example",
  "010.0.0.1",
  "0x0a.0.0.1",
  "167772161",
  "10.0.0",
  "10.0.0.1:80",
  "10.0.0.1/path",
  "10.0.0.1@192.0.2.1",
  " 10.0.0.1",
  "",
])("%j is refused", (address) => {
  expect(isPrivateAddress(address)).toBe(false);
});
