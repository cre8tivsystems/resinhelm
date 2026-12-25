import { writeFileSync } from "node:fs";
import { openApiText } from "./openapi.ts";

writeFileSync(
  new URL("../../docs/openapi.json", import.meta.url),
  await openApiText(),
);
