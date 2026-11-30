import { z } from "zod";
import { optionalUpperRemarks } from "./common";

/** FormData.get() returns null when a field is omitted; optional strings must accept that. */
const optionalDay = z.preprocess(
  (value) => (value == null || value === "" ? undefined : value),
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").optional(),
);
const optionalTime = z.preprocess(
  (value) => (value == null || value === "" ? undefined : value),
  z.string().regex(/^\d{2}:\d{2}$/, "Choose a time.").optional(),
);

export const transferSchema = z.object({
  fromOwnerId: z.string().uuid(),
  toOwnerId: z.string().uuid(),
  entryDate: optionalDay,
  entryTime: optionalTime,
  amount: z.coerce.number({ message: "Enter an amount." }).positive("Amount must be more than 0.").max(1_000_000_000),
  remarks: optionalUpperRemarks,
});

export const updateTransferSchema = transferSchema.extend({ entryId: z.string().uuid() });
