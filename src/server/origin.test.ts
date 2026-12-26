import { expect, test } from "@jest/globals";
import { isOwnOrigin } from "./origin.ts";

test.each([
  ["127.0.0.1:4780", undefined],
  ["127.0.0.1:4780", "http://127.0.0.1:4780"],
  ["localhost:4780", "http://localhost:4780"],
  ["LOCALHOST:4780", "http://localhost:4780"],
])("host %s with origin %s is accepted", (host, origin) => {
  expect(isOwnOrigin(host, origin, false)).toBe(true);
  expect(isOwnOrigin(host, origin, true)).toBe(true);
});

test.each([
  ["192.168.1.5:4780", "http://192.168.1.5:4780"],
  ["printers.local:4780", undefined],
  // Behind an HTTPS proxy. The service itself gets plain HTTP.
  ["printers.example.com", "https://printers.example.com"],
  ["printers.example.com:443", "https://printers.example.com"],
  ["printers.example.com:8443", "https://printers.example.com:8443"],
])("host %s with origin %s is accepted only with a login", (host, origin) => {
  expect(isOwnOrigin(host, origin, true)).toBe(true);
  expect(isOwnOrigin(host, origin, false)).toBe(false);
});

test.each([
  ["192.168.1.5:4780", "https://example.com"],
  ["192.168.1.5:4780", "http://192.168.1.5:3000"],
  ["192.168.1.5:4780", "http://192.168.1.5"],
  ["192.168.1.5:4780", "http://192.168.1.5:4780.example.com"],
  ["printers.example.com", "https://example.com"],
  ["printers.example.com", "null"],
  ["printers.example.com", ""],
  ["printers.example.com", "file://printers.example.com"],
  ["", undefined],
  [undefined, undefined],
])("host %s with origin %s is refused with a login too", (host, origin) => {
  expect(isOwnOrigin(host, origin, true)).toBe(false);
});

test.each([
  ["127.0.0.1:4780", "https://example.com"],
  ["127.0.0.1:4780", "null"],
  ["127.0.0.1:4780", ""],
  // Another program on this computer, and other spellings.
  ["127.0.0.1:4780", "http://127.0.0.1:3000"],
  ["127.0.0.1:4780", "https://127.0.0.1:4780"],
  ["127.0.0.1:4780", "http://127.0.0.1:4780.example.com"],
  // A website that points its own name at this computer.
  ["example.com:4780", "http://example.com:4780"],
  ["example.com:4780", undefined],
  ["localhost.example.com", undefined],
  ["127.0.0.1@example.com", undefined],
  ["", undefined],
  [undefined, undefined],
])("host %s with origin %s is refused", (host, origin) => {
  expect(isOwnOrigin(host, origin, false)).toBe(false);
});
