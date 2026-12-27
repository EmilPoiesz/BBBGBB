-- Whoever started a tournament or league looks after it, as its group's admins do: they may delete it (a league with
-- its seasons), delete one of a league's seasons, and change or delete a recorded game that counts only for
-- tournaments and seasons they started (as well as whoever recorded it, and the admins). A game that also counts for
-- someone else's tournament stays theirs to change; deleting your tournament just stops it counting there.
-- See docs/ARCHITECTURE.md ("Who may do what"). Run once per project, after the earlier migrations.

-- A recorded game: whoever recorded it, the group's admins, and whoever started everything it counts for (at least
-- one tournament or season).
create or replace function app_private.can_edit_play(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.plays x
    where x.id = p and auth.uid() is not null and (
      x.recorded_by = auth.uid()
      or app_private.is_admin(x.group_id)
      or (exists (select 1 from public.play_tournaments pt where pt.play_id = x.id)
          and not exists (select 1 from public.play_tournaments pt join public.tournaments t on t.id = pt.tournament_id
                          where pt.play_id = x.id and t.created_by is distinct from auth.uid()))))
$$;

-- Deleting a tournament, a league or a season: whoever started it (a season: whoever started its league), or an admin.
drop policy "tournaments: delete" on public.tournaments;
create policy "tournaments: delete" on public.tournaments for delete to authenticated using (
  app_private.is_admin(group_id) or created_by = auth.uid()
);
drop function if exists app_private.season_is_empty(text);
