import { expect, test } from "@jest/globals";
import { isOwnOrigin } from "./origin.ts";

test.each([
  ["127.0.0.1:4780", undefined],
  ["127.0.0.1:4780", "http://127.0.0.1:4780"],
  ["localhost:4780", "http://localhost:4780"],
  ["LOCALHOST:4780", "http://localhost:4780"],
])("host %s with origin %s is accepted", (host, origin) => {
  expect(isOwnOrigin(host, origin)).toBe(true);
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
  expect(isOwnOrigin(host, origin)).toBe(false);
});
