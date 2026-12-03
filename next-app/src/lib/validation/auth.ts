import { z } from "zod";

export const loginSchema = z.object({
  identifier: z.string().trim().min(1, "Enter your username, email, or phone.").max(254),
  password: z.string().min(1, "Enter your password.").max(128),
});

export const passwordSchema = z
  .string()
  .min(8, "Use at least 8 characters.")
  .max(128, "Use no more than 128 characters.");

export type LoginInput = z.infer<typeof loginSchema>;
