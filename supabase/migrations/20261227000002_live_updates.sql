-- BBBGBB database: live updates. See docs/ARCHITECTURE.md (Several people at once).
-- Every save adds a row to the change log (public.changes). The site listens for new rows through Supabase Realtime
-- and loads the latest, so everyone's screen follows along. Realtime applies the table's rules: a row only goes to
-- those allowed to read it (members of its group). Run once per project.

alter publication supabase_realtime add table public.changes;
