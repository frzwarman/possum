-- Realtime nudge: when an operation is saved, tell the devices of that restaurant to pull now. The message carries no
-- data (the pull stays the only source of truth); polling keeps running, slower, as the backup if the websocket drops.
-- The hosted project has the realtime schema; the local PGlite test database does not, so the wiring is skipped there.
create function public.can_hear_nudge(topic text) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 return topic like 'restaurant:%' and public.member_role(substr(topic,12)::uuid) is not null;
exception when others then return false; -- a topic that is not a restaurant id
end $$;
revoke all on function public.can_hear_nudge(text) from public,anon;grant execute on function public.can_hear_nudge(text) to authenticated;
create function public.nudge_devices() returns trigger language plpgsql security definer set search_path='' as $$
begin
 begin
  perform realtime.send(jsonb_build_object('at',now()),'sync','restaurant:'||new.restaurant_id,true);
 exception when others then null; -- a nudge that fails must never fail the sale
 end;
 return null;
end $$;
revoke all on function public.nudge_devices() from public,anon,authenticated;
do $$ begin
 if to_regnamespace('realtime') is not null then
  create policy nudge_listen on realtime.messages for select to authenticated using (realtime.messages.extension='broadcast' and public.can_hear_nudge(realtime.topic()));
  create trigger nudge_devices after insert on public.sync_operations for each row execute function public.nudge_devices();
 end if;
end $$;
