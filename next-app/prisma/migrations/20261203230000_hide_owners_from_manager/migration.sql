-- Hide Owners / Partners from the Manager role as well as Employee (only Admin / SuperAdmin keep the module).
DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.key = 'manager' AND p.key LIKE 'owners.%';
