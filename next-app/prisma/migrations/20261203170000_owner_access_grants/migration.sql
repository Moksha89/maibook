-- Per-partner (owner / business partner) grants for Employee and Manager users, mirroring company_access (additive).
CREATE TABLE IF NOT EXISTS "owner_access" (
    "user_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "level" "AccessLevel" NOT NULL,
    "permissions" JSONB,
    CONSTRAINT "owner_access_pkey" PRIMARY KEY ("user_id","owner_id")
);
CREATE INDEX IF NOT EXISTS "owner_access_owner_id_level_idx" ON "owner_access"("owner_id", "level");
DO $$ BEGIN
  ALTER TABLE "owner_access" ADD CONSTRAINT "owner_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "owner_access" ADD CONSTRAINT "owner_access_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "owners"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Keep every existing Manager's partner access exactly as before (derived from their company grants), as explicit rows:
-- visible = partners they created, linked to one of their companies, or a shareholder (same name) of one of their companies → READ;
-- FULL where they created it or hold FULL on one of those companies. permissions NULL = derive from level (role still caps it).
INSERT INTO "owner_access" ("user_id", "owner_id", "level", "permissions")
SELECT u."id", o."id",
  CASE WHEN bool_or(o."created_by_id" = u."id" OR ca."level" = 'FULL') THEN 'FULL'::"AccessLevel" ELSE 'READ'::"AccessLevel" END,
  NULL
FROM "users" u
JOIN "user_roles" ur ON ur."user_id" = u."id"
JOIN "roles" r ON r."id" = ur."role_id" AND r."key" = 'manager'
JOIN "owners" o ON TRUE
LEFT JOIN "company_access" ca ON ca."user_id" = u."id" AND (
  EXISTS (SELECT 1 FROM "owner_companies" oc WHERE oc."owner_id" = o."id" AND oc."company_id" = ca."company_id")
  OR EXISTS (SELECT 1 FROM "shareholders" s WHERE s."deleted_at" IS NULL AND s."normalized_name" = o."normalized_name" AND s."company_id" = ca."company_id")
)
WHERE o."created_by_id" = u."id" OR ca."user_id" IS NOT NULL
GROUP BY u."id", o."id"
ON CONFLICT DO NOTHING;

-- Employee role: may now view partners and add/edit partner entries, but only on partners whose grant switches that on. Never delete.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" IN ('owners.read', 'owners.update') WHERE r."key" = 'employee'
ON CONFLICT DO NOTHING;

-- Per-role "Send WhatsApp reports" switch: a new permission. Roles that could send reports before (held whatsapp.send) keep it; the
-- Users page's role switches own it from now on (the seed never resets it). Report sends need it instead of whatsapp.send.
-- Only on an already-seeded database: on a fresh one the seed creates it with its defaults (SuperAdmin, Admin, Manager on; Employee off).
INSERT INTO "permissions" ("id", "key", "module", "action", "description")
SELECT gen_random_uuid(), 'reports.whatsapp', 'reports', 'whatsapp', 'Send WhatsApp reports (per-role switch)'
WHERE EXISTS (SELECT 1 FROM "permissions" WHERE "key" = 'whatsapp.send')
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT rp."role_id", p."id" FROM "role_permissions" rp
JOIN "permissions" ws ON ws."id" = rp."permission_id" AND ws."key" = 'whatsapp.send'
JOIN "permissions" p ON p."key" = 'reports.whatsapp'
ON CONFLICT DO NOTHING;

-- Entry-level deletes for Employee and Manager (soft delete / reverse; restorable). Record deletes (agents, IDs, partners, companies,
-- upline groups) stay Admin/SuperAdmin only. Each grant still decides per company / partner (entries_delete, settlements_delete).
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" IN ('ledger.delete', 'settlements.reverse', 'expenses.delete')
WHERE r."key" IN ('employee', 'manager')
ON CONFLICT DO NOTHING;
