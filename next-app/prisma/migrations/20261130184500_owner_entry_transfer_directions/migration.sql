-- Widen the owner_entries direction check so partner internal transfers can be stored.
-- Existing PAID / RECEIVED rows remain valid.
ALTER TABLE "owner_entries" DROP CONSTRAINT "owner_entries_direction_check";
ALTER TABLE "owner_entries" ADD CONSTRAINT "owner_entries_direction_check" CHECK ("direction" IN ('PAID', 'RECEIVED', 'TRANSFER_OUT', 'TRANSFER_IN'));
