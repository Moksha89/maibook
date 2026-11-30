-- Company type: SELF or WHATSAPP. Existing companies use today's (WhatsApp) interface, so they default to WHATSAPP.
CREATE TYPE "CompanyType" AS ENUM ('SELF', 'WHATSAPP');
ALTER TABLE "companies" ADD COLUMN "company_type" "CompanyType" NOT NULL DEFAULT 'WHATSAPP';
