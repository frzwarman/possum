-- Stamp cards: the manager sets the rules, the cashier attaches a guest's phone number to a paid order, the guest sees their
-- stamps on a public page. Checks: scripts/db-checks/qa-stamps.mjs. Nothing here touches apply_operation: a stamp is credited by
-- attach_member after the paid order has synced (online only, by design), and a card's reward is a saved discount
-- ('stamp:<card id>') written into the restaurant's settings, so the till prices it like any other discount.
-- Guests are ordinary Supabase auth users with no membership row: every staff policy and function checks membership, so a
-- guest reads nothing but their own member rows through the guest functions below.
create table public.stamp_cards (
 restaurant_id uuid not null references public.restaurants(id), id uuid not null default gen_random_uuid(),
 name text not null check(length(name) between 1 and 60),
 earn text not null check(earn in ('unit','amount')), step bigint not null default 0 check(step between 0 and 100000000),
 needed integer not null check(needed between 2 and 50),
 valid_from date not null, valid_to date check(valid_to is null or valid_to>=valid_from),
 scope text not null default 'any' check(scope in ('any','category','items')),
 category text check(category in ('food','beverage','snack')), item_ids jsonb not null default '[]' check(jsonb_typeof(item_ids)='array' and jsonb_array_length(item_ids)<=200),
 min_spend bigint not null default 0 check(min_spend between 0 and 100000000), one_per_bill boolean not null default false, needs_approval boolean not null default false,
 reward_label text not null check(length(reward_label) between 1 and 60), reward_kind text not null check(reward_kind in ('amount','percent')),
 reward_value bigint not null check(reward_value between 1 and 100000000 and (reward_kind='amount' or reward_value<=100)),
 active boolean not null default true, created_at timestamptz not null default now(),
 primary key(restaurant_id,id),
 check(earn='unit' or step>0), check(scope<>'category' or category is not null)
);
create table public.members (
 restaurant_id uuid not null references public.restaurants(id), id uuid not null default gen_random_uuid(),
 phone text not null check(phone ~ '^62[0-9]{8,13}$'), name text not null default '' check(length(name)<=60),
 user_id uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
 primary key(restaurant_id,id), unique(restaurant_id,phone), unique(restaurant_id,user_id)
);
create table public.stamp_entries (
 restaurant_id uuid not null, id uuid not null default gen_random_uuid(), member_id uuid not null, card_id uuid not null, order_id uuid not null,
 qty integer not null check(qty between -50 and 50 and qty<>0), kind text not null check(kind in ('earn','redeem','unearn','unredeem')),
 at timestamptz not null default now(),
 primary key(restaurant_id,id), unique(restaurant_id,card_id,order_id,kind),
 foreign key(restaurant_id,member_id) references public.members(restaurant_id,id) on delete cascade,
 foreign key(restaurant_id,card_id) references public.stamp_cards(restaurant_id,id)
);
create index stamp_entries_member on public.stamp_entries(restaurant_id,member_id);
create table public.claim_codes (
 restaurant_id uuid not null, member_id uuid not null, order_id uuid not null, code_hash text not null unique, used_at timestamptz,
 created_at timestamptz not null default now(),
 foreign key(restaurant_id,member_id) references public.members(restaurant_id,id) on delete cascade
);
do $$ declare t text; begin
 foreach t in array array['stamp_cards','members','stamp_entries','claim_codes'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from anon, authenticated',t);
 end loop;
end $$;
grant select on public.stamp_cards,public.members,public.stamp_entries to authenticated;
create policy staff_read on public.stamp_cards for select to authenticated using (public.member_role(restaurant_id) is not null);
create policy manager_read on public.members for select to authenticated using (public.member_role(restaurant_id) in ('owner','manager') or user_id=auth.uid());
create policy manager_read on public.stamp_entries for select to authenticated using (public.member_role(restaurant_id) in ('owner','manager'));
-- claim_codes: no policy and no grant; only the functions below touch it.

-- Phone numbers are kept as digits with 62 in front: 0812-3456 7890, 62812… and +62 812… are one number.
create function public.norm_phone(raw text) returns text language plpgsql immutable set search_path='' as $$
declare d text:=regexp_replace(coalesce(raw,''),'[^0-9]','','g');
begin
 if d like '0%' then d:='62'||substr(d,2); elsif d like '8%' then d:='62'||d; end if;
 if d !~ '^62[0-9]{8,13}$' then raise exception 'Nomor telepon tidak valid'; end if;
 return d;
end $$;
-- The restaurant of the signed-in staff member, if their role is one of roles.
create function public.stamp_rid(roles text[]) returns uuid language plpgsql stable security definer set search_path='' as $$
declare r uuid;rl text;
begin
 select restaurant_id,role into r,rl from public.memberships where user_id=auth.uid() and active;
 if r is null or not rl=any(roles) then raise exception 'Not allowed'; end if;
 return r;
end $$;
-- Every active card with the member's stamps on it (mid null: a number not seen before, all zero).
create function public.stamp_state(rid uuid, mid uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'needed',c.needed,'reward',c.reward_label,
  'stamps',coalesce((select sum(e.qty) from public.stamp_entries e where e.restaurant_id=c.restaurant_id and e.member_id=mid and e.card_id=c.id),0)) order by c.created_at),'[]'::jsonb)
 from (select (now() at time zone coalesce((select r.settings->>'timezone' from public.restaurants r where r.id=rid),'UTC'))::date as today) d,
  public.stamp_cards c where c.restaurant_id=rid and c.active and c.valid_from<=d.today and (c.valid_to is null or c.valid_to>=d.today)
$$;

create function public.save_stamp_card(card jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare rid uuid:=public.stamp_rid(array['owner','manager']);cid uuid;c public.stamp_cards%rowtype;disc jsonb;
begin
 if jsonb_typeof(card)<>'object' then raise exception 'Invalid stamp card';end if;
 cid:=coalesce(nullif(card->>'id','')::uuid,gen_random_uuid());
 insert into public.stamp_cards(restaurant_id,id,name,earn,step,needed,valid_from,valid_to,scope,category,item_ids,min_spend,one_per_bill,needs_approval,reward_label,reward_kind,reward_value,active)
 values(rid,cid,trim(card->>'name'),card->>'earn',coalesce((card->>'step')::bigint,0),(card->>'needed')::int,(card->>'validFrom')::date,nullif(card->>'validTo','')::date,
  coalesce(card->>'scope','any'),nullif(card->>'category',''),coalesce(card->'itemIds','[]'),coalesce((card->>'minSpend')::bigint,0),coalesce((card->>'onePerBill')::boolean,false),
  coalesce((card->>'needsApproval')::boolean,false),trim(card->>'rewardLabel'),card->>'rewardKind',(card->>'rewardValue')::bigint,coalesce((card->>'active')::boolean,true))
 on conflict(restaurant_id,id) do update set name=excluded.name,earn=excluded.earn,step=excluded.step,needed=excluded.needed,valid_from=excluded.valid_from,valid_to=excluded.valid_to,
  scope=excluded.scope,category=excluded.category,item_ids=excluded.item_ids,min_spend=excluded.min_spend,one_per_bill=excluded.one_per_bill,needs_approval=excluded.needs_approval,
  reward_label=excluded.reward_label,reward_kind=excluded.reward_kind,reward_value=excluded.reward_value,active=excluded.active
 returning * into c;
 disc:=jsonb_build_object('id','stamp:'||c.id,'name',c.name||' · hadiah','note',c.reward_label,'kind',c.reward_kind,'value',c.reward_value,'scope','order',
  'from',to_char(c.valid_from,'YYYY-MM-DD'),'to',coalesce(to_char(c.valid_to,'YYYY-MM-DD'),'9999-12-31'),'approval',c.needs_approval,'ended',not c.active);
 update public.restaurants set settings=jsonb_set(settings,'{discounts}',
  coalesce((select jsonb_agg(d) from jsonb_array_elements(coalesce(settings->'discounts','[]'::jsonb)) d where d->>'id'<>'stamp:'||c.id),'[]'::jsonb)||jsonb_build_array(disc)),catalog_at=now() where id=rid;
 insert into public.audit_events(restaurant_id,kind,actor,payload) values(rid,'stampcard.save',auth.uid(),jsonb_build_object('id',c.id,'name',c.name,'active',c.active));
 return jsonb_build_object('id',c.id);
end $$;

create function public.list_stamp_cards() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare rid uuid:=public.stamp_rid(array['owner','manager','cashier']);
begin
 return coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'earn',c.earn,'step',c.step,'needed',c.needed,'validFrom',c.valid_from,'validTo',c.valid_to,
  'scope',c.scope,'category',c.category,'itemIds',c.item_ids,'minSpend',c.min_spend,'onePerBill',c.one_per_bill,'needsApproval',c.needs_approval,
  'rewardLabel',c.reward_label,'rewardKind',c.reward_kind,'rewardValue',c.reward_value,'active',c.active,
  'members',(select count(distinct e.member_id) from public.stamp_entries e where e.restaurant_id=c.restaurant_id and e.card_id=c.id)) order by c.created_at)
  from public.stamp_cards c where c.restaurant_id=rid),'[]'::jsonb);
end $$;

-- The till asks while the cashier types a number: who is it, how many stamps, is a reward waiting.
create function public.lookup_member(phone text) returns jsonb language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_column
declare rid uuid:=public.stamp_rid(array['owner','manager','cashier']);ph text:=public.norm_phone(phone);m public.members%rowtype;
begin
 select * into m from public.members where restaurant_id=rid and members.phone=ph;
 return jsonb_build_object('known',found,'name',coalesce(m.name,''),'phone',ph,'cards',public.stamp_state(rid,m.id));
end $$;

-- After the paid order has synced: start the member if new, take the reward's stamps, earn the new ones, hand back a one-time
-- claim code for the receipt QR. Safe to call twice for one order: an entry is unique per (card, order, kind).
create function public.attach_member(order_id uuid, phone text) returns jsonb language plpgsql security definer set search_path='' as $$
#variable_conflict use_column
declare rid uuid:=public.stamp_rid(array['owner','manager','cashier']);o public.orders%rowtype;doc jsonb;ph text:=public.norm_phone(phone);m public.members%rowtype;
 c public.stamp_cards%rowtype;tz text;today date;qty bigint;amt bigint;total bigint;earned int;bal bigint;code text;redeemed boolean;cid uuid;
begin
 select * into o from public.orders where restaurant_id=rid and id=order_id;
 if not found or o.status<>'paid' then raise exception 'Pesanan belum dibayar';end if;
 doc:=o.snapshot;
 select settings->>'timezone' into tz from public.restaurants where id=rid;
 today:=(now() at time zone coalesce(tz,'UTC'))::date;
 insert into public.members(restaurant_id,phone) values(rid,ph) on conflict(restaurant_id,phone) do nothing;
 select * into m from public.members where restaurant_id=rid and members.phone=ph;
 total:=(public.order_total(doc)->>'total')::bigint;
 if doc->>'discountId' like 'stamp:%' then
  begin cid:=substr(doc->>'discountId',7)::uuid;exception when others then cid:=null;end;
  select * into c from public.stamp_cards where restaurant_id=rid and id=cid;
  if found then
   bal:=coalesce((select sum(e.qty) from public.stamp_entries e where e.restaurant_id=rid and e.member_id=m.id and e.card_id=c.id),0);
   if bal>=c.needed then insert into public.stamp_entries(restaurant_id,member_id,card_id,order_id,qty,kind) values(rid,m.id,c.id,o.id,-c.needed,'redeem') on conflict do nothing;end if;
  end if;
 end if;
 redeemed:=exists(select 1 from public.stamp_entries e where e.restaurant_id=rid and e.order_id=o.id and e.kind='redeem');
 for c in select * from public.stamp_cards k where k.restaurant_id=rid and k.active and k.valid_from<=today and (k.valid_to is null or k.valid_to>=today) loop
  select coalesce(sum(t.q),0),coalesce(sum(t.v),0) into qty,amt from (
   select (l->>'qty')::bigint q,((l->>'price')::bigint+coalesce((select sum((x->>'price')::bigint) from jsonb_array_elements(coalesce(l->'modifiers','[]'::jsonb)) x),0))*(l->>'qty')::bigint v,l
   from jsonb_array_elements(doc->'lines') l where not coalesce((l->>'cancelled')::boolean,false)) t
  where c.scope='any' or (c.scope='items' and c.item_ids ? (t.l->>'itemId'))
   or (c.scope='category' and exists(select 1 from public.catalog_versions v where v.restaurant_id=rid and v.item_id=t.l->>'itemId' and v.version=(t.l->>'catalogVersion')::int and coalesce(v.snapshot->>'type',case when v.snapshot->>'category' ~* '\m(minum(an)?|drinks?|kopi|coffee|tea|teh|juice|jus)\M' then 'beverage' when v.snapshot->>'category' ~* 'camilan|snack|tambahan|side' then 'snack' else 'food' end)=c.category));
  earned:=case when c.min_spend>0 and total<c.min_spend then 0
   when c.earn='unit' then case when qty<=0 then 0 when c.one_per_bill then 1 else least(qty,50)::int end
   else case when amt<c.step then 0 when c.one_per_bill then 1 else least(amt/c.step,50)::int end end;
  if earned>0 then insert into public.stamp_entries(restaurant_id,member_id,card_id,order_id,qty,kind) values(rid,m.id,c.id,o.id,earned,'earn') on conflict do nothing;end if;
 end loop;
 if m.user_id is null then
  code:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  insert into public.claim_codes(restaurant_id,member_id,order_id,code_hash) values(rid,m.id,o.id,encode(sha256(convert_to(code,'UTF8')),'hex'));
 end if;
 return jsonb_build_object('memberId',m.id,'name',m.name,'phone',ph,'claimed',m.user_id is not null,'code',code,'redeemed',redeemed,'cards',public.stamp_state(rid,m.id));
end $$;

-- A refunded or voided order takes its stamps back (and gives back the stamps a reward used).
create function public.stamp_reverse() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.stamp_entries(restaurant_id,member_id,card_id,order_id,qty,kind)
 select e.restaurant_id,e.member_id,e.card_id,e.order_id,-e.qty,case e.kind when 'earn' then 'unearn' else 'unredeem' end
 from public.stamp_entries e where e.restaurant_id=new.restaurant_id and e.order_id=new.id and e.kind in ('earn','redeem') on conflict do nothing;
 return null;
end $$;
create trigger stamp_reverse after update of status on public.orders for each row when (new.status in ('void','refunded') and old.status='paid') execute function public.stamp_reverse();

-- The guest side. These read and change only the caller's own member rows.
create function public.my_cards() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('memberId',m.id,'restaurant',r.settings->>'name','name',m.name,'phone',m.phone,'cards',public.stamp_state(m.restaurant_id,m.id))),'[]'::jsonb)
 from public.members m join public.restaurants r on r.id=m.restaurant_id where m.user_id=auth.uid()
$$;
create function public.my_history() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(h order by (h->>'at') desc),'[]'::jsonb) from (
  select jsonb_build_object('at',e.at,'kind',e.kind,'qty',e.qty,'card',c.name,'receipt',o.snapshot->>'receiptId','total',(public.order_total(o.snapshot)->>'total')::bigint) h
  from public.stamp_entries e join public.members m on m.restaurant_id=e.restaurant_id and m.id=e.member_id
  join public.stamp_cards c on c.restaurant_id=e.restaurant_id and c.id=e.card_id
  join public.orders o on o.restaurant_id=e.restaurant_id and o.id=e.order_id
  where m.user_id=auth.uid() order by e.at desc limit 100) x
$$;
create function public.claim_member(code text, display_name text default '') returns jsonb language plpgsql security definer set search_path='' as $$
declare cc public.claim_codes%rowtype;m public.members%rowtype;
begin
 if auth.uid() is null or exists(select 1 from public.memberships where user_id=auth.uid()) then raise exception 'Not allowed';end if;
 select * into cc from public.claim_codes where code_hash=encode(sha256(convert_to(coalesce(code,''),'UTF8')),'hex') and used_at is null;
 if not found then raise exception 'Kode tidak valid';end if;
 select * into m from public.members where restaurant_id=cc.restaurant_id and id=cc.member_id for update;
 if m.user_id is not null and m.user_id<>auth.uid() then raise exception 'Nomor ini sudah diklaim';end if;
 if exists(select 1 from public.members x where x.restaurant_id=m.restaurant_id and x.user_id=auth.uid() and x.id<>m.id) then raise exception 'Akun ini sudah memegang nomor lain';end if;
 update public.members set user_id=auth.uid(),name=left(coalesce(nullif(trim(display_name),''),name),60) where restaurant_id=m.restaurant_id and id=m.id;
 update public.claim_codes set used_at=now() where restaurant_id=m.restaurant_id and member_id=m.id and used_at is null;
 return jsonb_build_object('ok',true);
end $$;
create function public.delete_my_data() returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception 'Not allowed';end if;
 delete from public.members where user_id=auth.uid();
end $$;

revoke all on function public.norm_phone(text),public.stamp_rid(text[]),public.stamp_state(uuid,uuid),public.stamp_reverse() from public,anon,authenticated;
revoke all on function public.save_stamp_card(jsonb),public.list_stamp_cards(),public.lookup_member(text),public.attach_member(uuid,text),
 public.my_cards(),public.my_history(),public.claim_member(text,text),public.delete_my_data() from public,anon;
grant execute on function public.save_stamp_card(jsonb),public.list_stamp_cards(),public.lookup_member(text),public.attach_member(uuid,text),
 public.my_cards(),public.my_history(),public.claim_member(text,text),public.delete_my_data() to authenticated;
