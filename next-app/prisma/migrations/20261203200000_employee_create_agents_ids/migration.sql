-- Employee may create, edit, assign and deactivate agents and IDs (3 Dec 2026): the role ceiling now includes agents.create / agents.update and
-- identifiers.create / identifiers.update, so Full access (or the Custom agents_create / agents_edit / identifiers_create / identifiers_edit toggles)
-- on a company lets an Employee do these there. Permanent delete (agents.delete / identifiers.delete) stays off. Insert-only; nothing is deleted.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" IN ('agents.create', 'identifiers.create', 'agents.update', 'identifiers.update')
WHERE r."key" = 'employee'
ON CONFLICT DO NOTHING;
