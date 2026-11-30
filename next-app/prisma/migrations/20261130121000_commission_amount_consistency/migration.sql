-- company_share is stored net of agent commission (CM): a gain loses the commission, a loss grows by it.
-- Check the share split on the gross company share (company_share + commission, sign-aware) so CM settlements are valid.
ALTER TABLE "settlements" DROP CONSTRAINT IF EXISTS "settlements_amount_consistency";
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_amount_consistency" CHECK (
  "absolute_amount" = ABS("amount")
  AND "agent_share" >= 0
  AND "upline_share" >= 0
  AND "commission" >= 0
  AND (
    (("company_share" + CASE WHEN "amount" < 0 THEN -"commission" ELSE "commission" END) >= 0
      AND ("agent_share" + "upline_share" + "company_share" + CASE WHEN "amount" < 0 THEN -"commission" ELSE "commission" END) = "absolute_amount")
    OR
    (("upline_share" + "company_share" + CASE WHEN "amount" < 0 THEN -"commission" ELSE "commission" END) = "agent_share")
  )
);
