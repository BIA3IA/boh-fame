import { z } from "zod";

/** Public runtime facts the UI needs, such as whether this is a demo deploy (spec §24.5). */
export const AppMeta = z.object({
  name: z.literal("Boh, fame."),
  demoMode: z.boolean(),
  engineVersion: z.string(),
  apiVersion: z.literal("v1"),
});
export type AppMeta = z.infer<typeof AppMeta>;
