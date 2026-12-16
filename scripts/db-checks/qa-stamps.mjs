// Stamp cards (2026-12-16): who may set a card up, what a paid order earns, a payment attached twice, a refund taking the stamp
// back, the reward as a saved discount, and that a guest (a signed-in user with no membership) sees only their own card.
// Run by scripts/test-db.mjs.
export default async ({ db, read, test, send, assert, randomUUID, menu, line, world }) => {
  const q = async (sql, params) => (await db.query(sql, params)).rows[0];
  const card = (more = {}) => ({
    name: "Coffee lovers",
    earn: "unit",
    needed: 3,
    validFrom: "2020-01-01",
    scope: "any",
    rewardLabel: "Free coffee",
    rewardKind: "amount",
    rewardValue: 25000,
    ...more,
  });
  // A restaurant with the cashier's shift; paid(n) puts a paid order of n nasi straight into the table, as a synced payment leaves it.
  async function shop(name) {
    const w = await world(name);
    await w.as(w.people.cashier);
    w.shift = randomUUID();
    await send(w.op("shift.open", { id: w.shift, opening: 0 }));
    w.paid = async (n, more = {}) => {
      const id = randomUUID(),
        lines = Array.from({ length: n }, () => line(menu, 1, 25000)).map((l) => ({ ...l, prepared: true })),
        sub = 25000 * n,
        doc = {
          ...w.order(w.shift, lines, { subtotal: sub, discount: 0, service: 0, tax: 0, total: sub }).payload.order,
          id,
          status: "paid",
          ...more,
        };
      await read(
        "insert into public.orders(restaurant_id,id,shift_id,actor,revision,status,created_at,updated_at,snapshot) values($1,$2,$3,$4,2,'paid',now(),now(),$5)",
        [w.rid, id, w.shift, w.people.cashier, JSON.stringify(doc)],
      );
      return id;
    };
    w.save = async (c) => {
      await w.as(w.people.manager);
      const r = await q("select public.save_stamp_card($1::jsonb) as r", [JSON.stringify(c)]);
      await w.as(w.people.cashier);
      return r.r.id;
    };
    return w;
  }
  const stamps = (r, id) => Number(r.cards.find((c) => c.id === id)?.stamps);

  await test("stamps: only an owner or manager sets a card up; the reward becomes a saved discount that the cashier can read", async () => {
    const w = await shop("Warung Kartu");
    await assert.rejects(db.query("select public.save_stamp_card($1::jsonb)", [JSON.stringify(card())]), /Not allowed/);
    const id = await w.save(card());
    const s = (await read("select settings from public.restaurants where id=$1", [w.rid])).rows[0].settings;
    const d = s.discounts.find((x) => x.id === `stamp:${id}`);
    assert.ok(d && d.kind === "amount" && d.value === 25000 && d.scope === "order" && d.to === "9999-12-31");
    await w.save(card({ id, rewardValue: 30000 }));
    const s2 = (await read("select settings from public.restaurants where id=$1", [w.rid])).rows[0].settings;
    assert.equal(
      s2.discounts.filter((x) => x.id === `stamp:${id}`).length,
      1,
      "saving again replaces, never duplicates",
    );
    assert.equal(s2.discounts.find((x) => x.id === `stamp:${id}`).value, 30000);
    assert.equal((await q("select jsonb_array_length(public.list_stamp_cards()) as n")).n, 1);
    await assert.rejects(w.save(card({ needed: 1 })), /stamp_cards_needed_check|violates check/);
  });

  await test("stamps: a paid order earns per drink or one per bill, twice attached still earns once, other numbers formats are one member", async () => {
    const w = await shop("Warung Stamp");
    const each = await w.save(card());
    const bill = await w.save(card({ name: "Per bill", onePerBill: true }));
    const o = await w.paid(2);
    const r = (await q("select public.attach_member($1,$2) as r", [o, "0812-3456 7890"])).r;
    assert.equal(stamps(r, each), 2);
    assert.equal(stamps(r, bill), 1);
    assert.equal(r.phone, "6281234567890");
    assert.ok(r.code && r.code.length >= 60 && r.claimed === false);
    const again = (await q("select public.attach_member($1,$2) as r", [o, "+62 812 3456 7890"])).r;
    assert.equal(stamps(again, each), 2, "the same payment attached again adds nothing");
    assert.equal(again.memberId, r.memberId, "08…, 62… and +62… are one member");
    const look = (await q("select public.lookup_member($1) as r", ["081234567890"])).r;
    assert.equal(look.known, true);
    assert.equal((await q("select public.lookup_member($1) as r", ["085500001111"])).r.known, false);
    for (const bad of ["12345", "abc", "", "0812 34"])
      await assert.rejects(q("select public.lookup_member($1)", [bad]), /tidak valid/);
    await assert.rejects(q("select public.attach_member($1,$2)", [randomUUID(), "081234567890"]), /belum dibayar/);
  });

  await test("stamps: scope and rules decide what counts (category, minimum spend, dates, ended)", async () => {
    const w = await shop("Warung Aturan");
    const drinks = await w.save(card({ name: "Minuman", scope: "category", category: "beverage" }));
    const food = await w.save(card({ name: "Makanan", scope: "category", category: "food" }));
    const min = await w.save(card({ name: "Min", minSpend: 100000 }));
    const old = await w.save(card({ name: "Lama", validFrom: "2020-01-01", validTo: "2020-02-01" }));
    const off = await w.save(card({ name: "Mati", active: false }));
    const o = await w.paid(2);
    const r = (await q("select public.attach_member($1,$2) as r", [o, "081200000001"])).r;
    assert.equal(stamps(r, food), 2, "nasi uji is food");
    assert.equal(stamps(r, drinks), 0);
    assert.equal(stamps(r, min), 0, "a 50.000 bill is under the 100.000 minimum");
    assert.equal(
      r.cards.find((c) => c.id === old),
      undefined,
    );
    assert.equal(
      r.cards.find((c) => c.id === off),
      undefined,
    );
  });

  await test("stamps: a full card's reward takes the stamps once; a refund gives stamps back and takes the earned one away", async () => {
    const w = await shop("Warung Hadiah");
    const id = await w.save(card({ needed: 2 }));
    const phone = "081200000002";
    const first = await w.paid(2);
    assert.equal(stamps((await q("select public.attach_member($1,$2) as r", [first, phone])).r, id), 2);
    const prize = await w.paid(1, { discountId: `stamp:${id}`, discount: 25000 });
    const r = (await q("select public.attach_member($1,$2) as r", [prize, phone])).r;
    assert.equal(r.redeemed, true);
    assert.equal(stamps(r, id), 1, "2 used by the reward, 1 earned on the same bill");
    assert.equal(
      stamps((await q("select public.attach_member($1,$2) as r", [prize, phone])).r, id),
      1,
      "replay does not redeem twice",
    );
    await read("update public.orders set status='refunded' where restaurant_id=$1 and id=$2", [w.rid, prize]);
    assert.equal(
      stamps((await q("select public.lookup_member($1) as r", [phone])).r, id),
      2,
      "the refund returned the reward's stamps and took the earned one",
    );
    await read("update public.orders set status='void' where restaurant_id=$1 and id=$2", [w.rid, first]);
    assert.equal(stamps((await q("select public.lookup_member($1) as r", [phone])).r, id), 0);
    await assert.rejects(q("select public.attach_member($1,$2)", [prize, phone]), /belum dibayar/);
  });

  await test("stamps: a guest claims a number once with the receipt code and sees only their own card; others and anonymous see nothing", async () => {
    const other = await shop("Warung Lain"),
      w = await shop("Warung Tamu");
    const id = await w.save(card());
    const guestA = randomUUID(),
      guestB = randomUUID();
    await read("insert into auth.users select unnest($1::uuid[])", [[guestA, guestB]]);
    const mine = (await q("select public.attach_member($1,$2) as r", [await w.paid(1), "081200000003"])).r;
    await q("select public.attach_member($1,$2)", [await w.paid(1), "081200000004"]);
    await w.as(guestA);
    await assert.rejects(db.query("select public.lookup_member('081200000003')"), /Not allowed/);
    await assert.rejects(db.query("select public.attach_member($1,'081200000003')", [randomUUID()]), /Not allowed/);
    await assert.rejects(db.query("select public.save_stamp_card($1::jsonb)", [JSON.stringify(card())]), /Not allowed/);
    assert.equal(
      (await db.query("select * from public.members")).rows.length,
      0,
      "no member is readable before claiming",
    );
    assert.equal((await db.query("select * from public.stamp_entries")).rows.length, 0);
    assert.equal((await db.query("select * from public.stamp_cards")).rows.length, 0);
    await assert.rejects(db.query("select public.claim_member('nope')"), /Kode tidak valid/);
    // Before sign-in, anonymous: an unused code names the venue (name and logo only); a wrong one names nothing.
    await db.exec("reset role");
    await db.exec("set role anon");
    const venue = (await db.query("select public.claim_venue($1) as v", [mine.code])).rows[0].v;
    assert.deepEqual(Object.keys(venue).sort(), ["logo", "name"]);
    assert.equal((await db.query("select public.claim_venue('nope') as v")).rows[0].v, null);
    const rid = (await db.query("select public.venue_info(gen_random_uuid()) as v")).rows[0].v;
    assert.equal(rid, null, "an unknown venue id names nothing");
    await db.exec("reset role");
    await db.exec("set role authenticated");
    await db.query("select public.claim_member($1,$2)", [mine.code, "Budi"]);
    assert.equal(
      (await db.query("select public.claim_venue($1) as v", [mine.code])).rows[0].v,
      null,
      "a used code names nothing",
    );
    const cards = (await q("select public.my_cards() as r")).r;
    assert.equal(cards.length, 1);
    assert.equal(cards[0].name, "Budi");
    assert.equal(stamps(cards[0], id), 1);
    assert.equal((await q("select public.my_history() as r")).r.length, 1);
    assert.equal(
      (await db.query("select * from public.members")).rows.length,
      1,
      "a guest reads only their own member row",
    );
    await assert.rejects(db.query("select * from public.claim_codes"), /permission denied/);
    await assert.rejects(db.query("delete from public.members"), /permission denied/);
    await assert.rejects(
      db.query("select public.claim_member($1)", [mine.code]),
      /Kode tidak valid/,
      "a used code is dead",
    );
    await w.as(guestB);
    assert.equal((await q("select public.my_cards() as r")).r.length, 0);
    assert.equal((await q("select public.my_history() as r")).r.length, 0);
    const second = (
      await (async () => {
        await w.as(w.people.cashier);
        return q("select public.attach_member($1,$2) as r", [await w.paid(1), "081200000003"]);
      })()
    ).r;
    assert.equal(second.claimed, true);
    assert.equal(second.code, null, "a claimed number gets no new claim code");
    await w.as(guestB);
    await assert.rejects(
      db.query("select public.claim_member($1)", [(await read("select 'x' as c")).rows[0].c]),
      /Kode tidak valid/,
    );
    await w.as(guestA);
    await db.query("select public.delete_my_data()");
    assert.equal(
      (await q("select public.my_cards() as r")).r.length,
      0,
      "deleting my data forgets the member and the history",
    );
    await other.as(other.people.owner);
    assert.equal(
      (await db.query("select * from public.members")).rows.length,
      0,
      "another restaurant's owner sees none of this restaurant's members",
    );
    await db.exec("reset role");
    await db.exec("set role anon");
    await assert.rejects(db.query("select public.my_cards()"), /permission denied/);
    await assert.rejects(db.query("select * from public.members"), /permission denied/);
  });
};
