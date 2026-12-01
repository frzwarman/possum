-- Stock counts go to Telegram by themselves (2026-12-02). A count that a cashier, or anyone below manager, sends for review
-- now messages every linked owner and manager at once, listing each item with the quantity typed, under Setujui and Tolak.
-- Setujui records the count on the server exactly as a manager's PIN on the till would (count.record through apply_operation,
-- as the person who counted, carrying the approval), so stock follows the count even when the tablet is already off.
-- A count request stays open 12 hours (a shift's length), not the 5 minutes of a request the till sits waiting on.

create or replace function public.request_life(action text) returns interval language sql immutable set search_path='' as $$
 select case when action='count' then interval '12 hours' else interval '5 minutes' end $$;

-- The till's polling answer: unchanged but for the count's longer life.
create or replace function public.approval_request(request uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.approval_requests%rowtype;who text;begin
 select * into r from public.approval_requests a where a.id=request and a.requested_by=auth.uid();
 if r.id is null then raise exception 'Approval request not found' using errcode='42501';end if;
 select m.name into who from public.memberships m where m.restaurant_id=r.restaurant_id and m.user_id=r.decided_by;
 return jsonb_build_object('status',case when r.status='pending' and r.created_at<=now()-public.request_life(r.action) then 'expired' else r.status end,'id',r.approval_id,'by',who);
end $$;

-- What the bot shows: a count now carries its items and the quantities typed, one per line, by name (quantities are
-- thousandths of the base unit, shown with the decimal comma).
create or replace function public.telegram_request(request uuid) returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('action',r.action,'amount',r.amount,'what',r.what,'by',m.name,
  'order',(select jsonb_build_object('receipt',o.snapshot->>'receiptId','label',o.snapshot->>'label','status',o.status,'total',(o.snapshot->'totals'->>'total')::bigint,
    'items',(select string_agg((x.value->>'qty')||'× '||(x.value->>'name'),', ') from jsonb_array_elements(o.snapshot->'lines') x where not coalesce((x.value->>'cancelled')::boolean,false)))
   from public.orders o where o.restaurant_id=r.restaurant_id and o.id=r.order_id),
  'line',(select jsonb_build_object('name',x.value->>'name','qty',(x.value->>'qty')::bigint,'total',public.line_value(x.value))
   from public.orders o,jsonb_array_elements(o.snapshot->'lines') x where o.restaurant_id=r.restaurant_id and o.id=r.order_id and r.line_id is not null and x.value->>'id'=r.line_id::text),
  'count',(select jsonb_build_object('area',c.area,'lines',jsonb_array_length(c.lines),
    'items',(select string_agg(coalesce(i.name,x.value->>'stockId')||': '||replace(trim_scale((x.value->>'counted')::numeric/1000)::text,'.',',')||coalesce(' '||i.unit,''),E'\n' order by coalesce(i.name,x.value->>'stockId'))
     from jsonb_array_elements(c.lines) x left join public.inventory_items i on i.restaurant_id=c.restaurant_id and i.id=x.value->>'stockId'))
   from public.counts c where c.restaurant_id=r.restaurant_id and c.id=r.order_id),
  'chats',(select coalesce(jsonb_agg(l.chat_id),'[]') from public.telegram_links l join public.memberships a on a.restaurant_id=l.restaurant_id and a.user_id=l.user_id
   where l.restaurant_id=r.restaurant_id and a.active and a.role in ('owner','manager')))
 from public.approval_requests r join public.memberships m on m.restaurant_id=r.restaurant_id and m.user_id=r.requested_by
 where r.id=request and r.status='pending' and r.created_at>now()-public.request_life(r.action) $$;

-- A manager's tap in Telegram. For a count: one approved in the app meanwhile is reported as such (booked once); one sent
-- again after this message went out is refused as stale (the manager saw other numbers); otherwise the approval is used at
-- once to record the count as the person who counted it, from the device that sent it. If that cannot be done (the device was
-- unpaired, an item removed), the approval still stands and the count waits for the app, as before.
create or replace function public.decide_approval(request uuid,telegram_id bigint,accept boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.approval_requests%rowtype;who uuid;whoname text;granted uuid;c public.counts%rowtype;dev uuid;prev text;recorded boolean:=false;begin
 select * into r from public.approval_requests a where a.id=request for update;
 if r.id is null then return '{"error":"missing"}';end if;
 select l.user_id,m.name into who,whoname from public.telegram_links l join public.memberships m on m.restaurant_id=l.restaurant_id and m.user_id=l.user_id
 where l.telegram_id=decide_approval.telegram_id and l.restaurant_id=r.restaurant_id and m.active and m.role in ('owner','manager');
 if who is null then return '{"error":"role"}';end if;
 if r.status<>'pending' then
  return jsonb_build_object('status',r.status,'by',(select m.name from public.memberships m where m.restaurant_id=r.restaurant_id and m.user_id=r.decided_by),'already',true);
 end if;
 if r.created_at<=now()-public.request_life(r.action) then return '{"status":"expired"}';end if;
 if r.action='count' then
  select * into c from public.counts where restaurant_id=r.restaurant_id and id=r.order_id for update;
  -- Either way the request is closed here, so it neither lingers for 12 hours nor counts against the cashier's three open.
  if c.status='approved' then
   update public.approval_requests a set status='approved',decided_by=who,decided_at=now() where a.id=r.id;
   return jsonb_build_object('status','approved','by',c.approver,'already',true);
  end if;
  if c.id is not null and c.received_at>r.created_at then
   update public.approval_requests a set status='rejected',decided_by=who,decided_at=now() where a.id=r.id;
   return '{"status":"stale"}';
  end if;
 end if;
 if accept then
  insert into public.approvals(restaurant_id,approver,requested_by,action,order_id,amount,line_id) values(r.restaurant_id,who,r.requested_by,r.action,r.order_id,r.amount,r.line_id) returning id into granted;
 end if;
 update public.approval_requests a set status=case when accept then 'approved' else 'rejected' end,approval_id=granted,decided_by=who,decided_at=now() where a.id=r.id;
 if accept and c.status='submitted' then
  select s.device_id into dev from public.sync_operations s where s.restaurant_id=r.restaurant_id and s.id=c.operation_id;
  prev:=current_setting('request.jwt.claim.sub',true);
  begin
   -- apply_operation takes its actor from auth.uid(); for this one statement that is the person who counted.
   perform set_config('request.jwt.claim.sub',r.requested_by::text,true);
   perform public.apply_operation(jsonb_build_object('id',gen_random_uuid(),'kind','count.record','actor',r.requested_by,'restaurantId',r.restaurant_id,'deviceId',dev,'occurredAt',public.iso(now()),
    'payload',jsonb_build_object('id',c.id,'area',c.area,'approval',granted,
     'lines',(select jsonb_agg(jsonb_build_object('stockId',x.value->>'stockId','counted',(x.value->>'counted')::bigint,'reason',coalesce(x.value->>'reason',''))) from jsonb_array_elements(c.lines) x))));
   recorded:=coalesce((select k.status='approved' from public.counts k where k.restaurant_id=r.restaurant_id and k.id=c.id),false);
  exception when others then
   raise warning 'decide_approval: count % not recorded: %',c.id,sqlerrm;
   recorded:=false;
  end;
  perform set_config('request.jwt.claim.sub',coalesce(prev,''),true);
 end if;
 return jsonb_build_object('status',case when accept then 'approved' else 'rejected' end,'by',whoname)
  ||case when r.action='count' and accept then jsonb_build_object('recorded',recorded) else '{}'::jsonb end;
end $$;

-- A count sent for review (first time or a recount) by someone below manager opens a request and pings the edge function,
-- which holds the bot token, the way pg_cron does; pg_net sends it after commit, so a count that never lands sends nothing.
-- Without linked managers nothing is opened. Any failure here is a warning: it must never stop a count from being saved.
create or replace function public.count_to_telegram() returns trigger language plpgsql security definer set search_path='' as $$
declare made uuid;url text;secret text;begin
 if new.status<>'submitted' or (tg_op='UPDATE' and old.status='submitted' and old.lines is not distinct from new.lines) then return null;end if;
 if (select m.role from public.memberships m where m.restaurant_id=new.restaurant_id and m.user_id=new.actor) in ('owner','manager') then return null;end if;
 if not exists(select 1 from public.telegram_links l join public.memberships m on m.restaurant_id=l.restaurant_id and m.user_id=l.user_id
  where l.restaurant_id=new.restaurant_id and m.active and m.role in ('owner','manager')) then return null;end if;
 begin
  insert into public.approval_requests(restaurant_id,requested_by,action,order_id,what)
  values(new.restaurant_id,new.actor,'count',new.id,left('Hitung stok '||new.area||' dikirim untuk ditinjau',300)) returning id into made;
  if to_regclass('vault.decrypted_secrets') is not null and to_regnamespace('net') is not null then
   execute $q$select decrypted_secret from vault.decrypted_secrets where name='telegram_url'$q$ into url;
   execute $q$select decrypted_secret from vault.decrypted_secrets where name='telegram_cron_secret'$q$ into secret;
   if url is not null and secret is not null then
    execute 'select net.http_post(url:=$1,body:=$2,headers:=$3)' using url,jsonb_build_object('job','count','request',made),jsonb_build_object('Content-Type','application/json','x-cron-secret',secret);
   end if;
  end if;
 exception when others then
  raise warning 'count_to_telegram: %',sqlerrm;
 end;
 return null;
end $$;
revoke all on function public.count_to_telegram() from public,anon,authenticated;
revoke all on function public.request_life(text) from public,anon;
create trigger count_to_telegram after insert or update of lines,status on public.counts for each row execute function public.count_to_telegram();
