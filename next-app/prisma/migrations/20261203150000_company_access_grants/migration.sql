-- Per-company granular grants for Employee/Manager users (additive; NULL keeps every existing row working via its READ/FULL level).
ALTER TABLE "company_access" ADD COLUMN IF NOT EXISTS "permissions" JSONB;

-- Employee role: view-only on companies/agents/IDs/reports; entries and settlements can be created/edited only where a company grant allows it.
-- No delete/reverse, no WhatsApp, no settings/users. Idempotent: rebuilt from this list every time. (No-op on a fresh database; the seed does the same.)
DELETE FROM "role_permissions" WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "key" = 'employee');
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" IN (
  'dashboard.read', 'companies.read', 'agents.read', 'identifiers.read',
  'ledger.read', 'ledger.create', 'ledger.update',
  'settlements.read', 'settlements.create',
  'reports.read', 'reports.export'
) WHERE r."key" = 'employee'
ON CONFLICT DO NOTHING;

-- Manager role: security-sensitive audit log is not part of day-to-day operations either (settings, users/roles, backups and database were never granted).
DELETE FROM "role_permissions" WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "key" = 'manager')
  AND "permission_id" IN (SELECT "id" FROM "permissions" WHERE "module" = 'audit');
