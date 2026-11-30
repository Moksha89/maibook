import { z } from "zod";
import { optionalDay, optionalTime } from "./common";

export const ownerEntrySchema = z.object({
  ownerId: z.string().uuid(),
  entryDate: optionalDay,
  entryTime: optionalTime,
  direction: z.enum(["PAID", "RECEIVED"]),
  amount: z.coerce.number({ message: "Enter an amount." }).positive("Amount must be more than 0.").max(1_000_000_000),
  remarks: z.string().trim().max(500).transform((v) => v.toUpperCase()),
});

export const updateOwnerEntrySchema = ownerEntrySchema.extend({ entryId: z.string().uuid() });
