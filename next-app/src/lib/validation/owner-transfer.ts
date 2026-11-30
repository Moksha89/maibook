import { z } from "zod";
import { optionalDay, optionalTime, optionalUpperRemarks } from "./common";

export const transferSchema = z.object({
  fromOwnerId: z.string().uuid(),
  toOwnerId: z.string().uuid(),
  entryDate: optionalDay,
  entryTime: optionalTime,
  amount: z.coerce.number({ message: "Enter an amount." }).positive("Amount must be more than 0.").max(1_000_000_000),
  remarks: optionalUpperRemarks,
});

export const updateTransferSchema = transferSchema.extend({ entryId: z.string().uuid() });
