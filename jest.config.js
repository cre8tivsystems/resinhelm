export default {
  testEnvironment: "node",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.test.ts"],
  // Node strips the types itself, so no transformer is needed.
  transform: {},
  extensionsToTreatAsEsm: [".ts"],
};
