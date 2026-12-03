-- "Can create sites" / "Can create upline groups" (3 Dec 2026): creating a site or an upline group is now its own permission (sites.create,
-- upline_groups.create) so it can be granted to one user as a personal override. SuperAdmin, Admin and Manager hold both through their role, exactly
-- as they held uplines.create before; Employee holds neither. Insert-only; nothing is deleted or changed.
INSERT INTO "permissions" ("id", "key", "module", "action")
SELECT gen_random_uuid(), v.key, v.module, v.action FROM (VALUES
  ('sites.create', 'sites', 'create'),
  ('upline_groups.create', 'upline_groups', 'create')
) AS v(key, module, action)
ON CONFLICT DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM "roles" r JOIN "permissions" p ON p."key" IN ('sites.create', 'upline_groups.create')
WHERE r."key" IN ('superadmin', 'admin', 'manager')
ON CONFLICT DO NOTHING;
