-- Agent commission (CM) per assignment row, and the total commission posted with a settlement.
ALTER TABLE "identifier_agent_assignments" ADD COLUMN "commission_mode" TEXT;
ALTER TABLE "identifier_agent_assignments" ADD COLUMN "commission_percentage" DECIMAL(7,4);
ALTER TABLE "settlements" ADD COLUMN "commission" DECIMAL(30,8) NOT NULL DEFAULT 0;
