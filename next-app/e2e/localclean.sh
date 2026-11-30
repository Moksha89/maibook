psql "$E2E_DATABASE_URL" -q -c "delete from sessions; delete from device_registrations;"
