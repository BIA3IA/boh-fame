import { z } from "zod";

/** Public runtime facts the UI needs, such as whether this is a demo deploy (spec §24.5). */
export const AppMeta = z.object({
  name: z.literal("Boh, fame."),
  demoMode: z.boolean(),
  engineVersion: z.string(),
  apiVersion: z.literal("v1"),
  /**
   * Sign-in through the OpenID provider (PocketID): whether the server has it
   * configured (otherwise guests only) and the name the button shows.
   */
  auth: z.object({ enabled: z.boolean(), name: z.string() }),
});
export type AppMeta = z.infer<typeof AppMeta>;
