import { z } from "zod";

import { isTemplateName } from "@/lib/whatsapp/templates";

/** Admin "send test" form. The recipient must be one of WHATSAPP_TEST_RECIPIENTS (own numbers), checked in the action. */
export const testSendSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("TEXT"), recipient: z.string().trim().min(8, "Pick a number.").max(20), body: z.string().trim().min(1, "Enter a message.").max(1000) }),
  z.object({ mode: z.literal("TEMPLATE"), recipient: z.string().trim().min(8, "Pick a number.").max(20), template: z.string().refine(isTemplateName, "Unknown template."), params: z.string().max(1000).optional().default("") }),
]);

export type TestSendInput = z.infer<typeof testSendSchema>;
