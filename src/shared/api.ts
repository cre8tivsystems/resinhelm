import Type from "typebox";

/** Response of GET /api/v1/health. */
export const Health = Type.Object({
  status: Type.Literal("ok"),
});

export type Health = Type.Static<typeof Health>;
