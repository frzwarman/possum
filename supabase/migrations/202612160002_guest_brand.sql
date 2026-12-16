-- The guest page is co-branded ("Takar x <the venue>"): the venue's name and logo come with the guest's cards, and, once
-- signed in, from a receipt code that has not been used yet (the claim screen shows whose card it is). Never to anon.
create or replace function public.my_cards() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('memberId',m.id,'restaurant',r.settings->>'name','logo',r.logo,'name',m.name,'phone',m.phone,'cards',public.stamp_state(m.restaurant_id,m.id))),'[]'::jsonb)
 from public.members m join public.restaurants r on r.id=m.restaurant_id where m.user_id=auth.uid()
$$;
create function public.claim_venue(code text) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('name',r.settings->>'name','logo',r.logo)
 from public.claim_codes cc join public.restaurants r on r.id=cc.restaurant_id
 where cc.code_hash=encode(sha256(convert_to(coalesce(code,''),'UTF8')),'hex') and cc.used_at is null
$$;
revoke all on function public.claim_venue(text) from public,anon;
grant execute on function public.claim_venue(text) to authenticated;
