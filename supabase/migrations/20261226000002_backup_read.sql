-- BBBGBB database: let the nightly backup read everything. See docs/ARCHITECTURE.md (Backups).
-- The backup signs in with the secret key, as the service_role. That role skips the row rules, but still needs
-- permission to read the tables. Reading only: the backup never changes anything, so neither can the key it uses.
-- Run once per project.

grant usage on schema public to service_role;
grant select on all tables in schema public to service_role;
