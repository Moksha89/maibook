-- Per-employee site / upline-group assignments (Employees only; ignored for Manager / Admin / SuperAdmin).
CREATE TABLE IF NOT EXISTS "user_site_access" (
    "user_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "level" "AccessLevel" NOT NULL,

    CONSTRAINT "user_site_access_pkey" PRIMARY KEY ("user_id","site_id")
);

CREATE TABLE IF NOT EXISTS "user_upline_group_access" (
    "user_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "level" "AccessLevel" NOT NULL,

    CONSTRAINT "user_upline_group_access_pkey" PRIMARY KEY ("user_id","group_id")
);

CREATE INDEX IF NOT EXISTS "user_site_access_site_id_level_idx" ON "user_site_access"("site_id", "level");
CREATE INDEX IF NOT EXISTS "user_upline_group_access_group_id_level_idx" ON "user_upline_group_access"("group_id", "level");

DO $$ BEGIN
  ALTER TABLE "user_site_access" ADD CONSTRAINT "user_site_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "user_site_access" ADD CONSTRAINT "user_site_access_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "user_upline_group_access" ADD CONSTRAINT "user_upline_group_access_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "user_upline_group_access" ADD CONSTRAINT "user_upline_group_access_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "upline_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Access / manage rights for sites and upline groups (create keys already exist). Held by SuperAdmin, Admin and Manager through the role; Employees default off.
INSERT INTO "permissions" ("id", "key", "module", "action")
SELECT gen_random_uuid(), v.key, v.module, v.action
FROM (VALUES
  ('sites.read', 'sites', 'read'),
  ('sites.update', 'sites', 'update'),
  ('upline_groups.read', 'upline_groups', 'read'),
  ('upline_groups.update', 'upline_groups', 'update')
) AS v(key, module, action)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r.id, p.id
FROM "roles" r
JOIN "permissions" p ON p.key IN ('sites.read', 'sites.update', 'upline_groups.read', 'upline_groups.update')
WHERE r.key IN ('superadmin', 'admin', 'manager')
ON CONFLICT DO NOTHING;

-- Hide Owners / Partners from the Employee role (personal overrides are still refused in code).
DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.key = 'employee' AND p.key IN ('owners.read', 'owners.create', 'owners.update', 'owners.delete');
