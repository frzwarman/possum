-- A shareable guest link (/kartu?v=<restaurant id>) shows "Takar x <venue>" before sign-in. The venue's name and logo
-- are already public (printed on every receipt); this returns nothing else. Allowed to anon by name in qa-security.mjs.
create function public.venue_info(v uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('name',r.settings->>'name','logo',r.logo) from public.restaurants r where r.id=v
$$;
revoke all on function public.venue_info(uuid) from public;
grant execute on function public.venue_info(uuid) to anon,authenticated;
