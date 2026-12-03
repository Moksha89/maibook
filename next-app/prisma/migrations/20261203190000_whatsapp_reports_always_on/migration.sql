-- "Send WhatsApp reports" is always on for Admin, Manager and Employee (the Users page role switch was removed, 3 Dec 2026).
-- Who may actually send is still decided per company / partner by each grant's Send WhatsApp toggle. Insert-only; nothing is deleted.
INSERT INTO "permissions" ("id", "key", "module", "action", "description")
SELECT gen_random_uuid(), 'reports.whatsapp', 'reports', 'whatsapp', 'Send WhatsApp reports'
WHERE EXISTS (SELECT 1 FROM "roles")
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" = 'reports.whatsapp'
WHERE r."key" IN ('superadmin', 'admin', 'manager', 'employee')
ON CONFLICT DO NOTHING;
