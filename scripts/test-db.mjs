import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const db = new PGlite({ extensions: { pgcrypto } });
let passed = 0,
  failed = 0;
await db.exec(
  `create schema auth;create schema extensions;create role anon;create role authenticated;create role service_role;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;`,
);
for (const file of (await readdir("supabase/migrations")).filter((f) => f.endsWith(".sql")).sort()) {
  try {
    await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
  } catch (e) {
    console.error(`Migration failed: ${file}`, e.message);
    process.exit(1);
  }
}
const rid = randomUUID(),
  other = randomUUID(),
  owner = randomUUID(),
  cashier = randomUUID(),
  outsider = randomUUID(),
  device = randomUUID();
const settings = {
  id: "settings",
  appName: "Meja",
  name: "Warung Uji",
  address: "",
  phone: "",
  footer: "Terima kasih",
  timezone: "Asia/Jakarta",
  cutoff: 4,
  taxBps: 0,
  serviceBps: 0,
  receiptWidth: 80,
  printableWidth: 72,
  goLive: "2026-09-21",
  packaging: [],
};
await db.query("insert into auth.users values ($1),($2),($3)", [owner, cashier, outsider]);
await db.query("insert into public.restaurants(id,settings) values($1,$3),($2,$3)", [
  rid,
  other,
  JSON.stringify(settings),
]);
await db.query(
  "insert into public.memberships values($1,$2,'owner','Owner',true),($1,$3,'cashier','Kasir',true),($4,$5,'owner','Other',true)",
  [rid, owner, cashier, other, outsider],
);
let actor = owner;
async function login(id) {
  actor = id;
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
  await db.exec("set role authenticated");
}
// Test introspection reads as the superuser: a cashier's own reads are limited by RLS on purpose.
async function read(sql, params) {
  const me = actor;
  await db.exec("reset role");
  try {
    return await db.query(sql, params);
  } finally {
    await login(me);
  }
}
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}:`, e);
    failed++;
  }
}
const op = (kind, payload, id = randomUUID()) => ({
  id,
  kind,
  payload,
  actor,
  restaurantId: rid,
  deviceId: device,
  occurredAt: new Date().toISOString(),
});
const send = (o) => db.query("select public.apply_operation($1::jsonb) as result", [JSON.stringify(o)]);
await login(owner);
await db.query("select public.enroll_device($1)", [device]);
const menu = {
  id: "nasi",
  name: "Nasi uji",
  category: "Makanan",
  price: 25000,
  active: true,
  soldOut: false,
  favorite: true,
  recipe: [{ stockId: "rice", qty: 100000 }],
  modifiers: [
    {
      id: "egg",
      name: "Telur",
      price: 5000,
      recipe: [{ stockId: "egg", qty: 1000 }],
    },
  ],
  version: 1,
};
await send(
  op("catalog.publish", {
    menu: [menu],
    stock: [
      { id: "rice", name: "Beras", unit: "g", threshold: 1000000 },
      { id: "egg", name: "Telur", unit: "pcs", threshold: 1000 },
    ],
  }),
);
await test("RLS blocks cross restaurant reads", async () => {
  const { rows } = await db.query("select id from public.restaurants");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, rid);
});
await test("Direct financial writes are denied", async () => {
  await assert.rejects(
    db.exec("insert into public.payments(restaurant_id) values('" + rid + "')"),
    /permission denied/,
  );
});
await login(cashier);
await test("Cashier cannot publish catalog or change own role", async () => {
  await assert.rejects(send(op("catalog.publish", { menu: [menu], stock: [] })), /Manager permission/);
  await assert.rejects(db.exec("update public.memberships set role='owner'"), /permission denied/);
  await assert.rejects(db.query("select public.sales_report('2026-09-21','2026-09-21')"), /Manager required/);
});
const shift = randomUUID();
await send(op("shift.open", { id: shift, opening: 200000 }));
function makeOrder() {
  const o = op("order.save", {});
  const order = {
    id: randomUUID(),
    restaurantId: rid,
    shiftId: shift,
    actor,
    cashier: "Kasir",
    revision: 1,
    receiptId: "MJ-" + o.id.toUpperCase(),
    label: "Meja 03",
    mode: "dinein",
    lines: [
      {
        id: randomUUID(),
        itemId: "nasi",
        name: menu.name,
        price: 25000,
        qty: 1,
        modifiers: [menu.modifiers[0]],
        note: "Tidak pedas",
        recipe: menu.recipe,
        catalogVersion: 1,
        prepared: false,
        cancelled: false,
      },
    ],
    status: "open",
    prep: "new",
    discount: 0,
    discountReason: "",
    settings,
    totals: { subtotal: 30000, discount: 0, service: 0, tax: 0, total: 30000 },
    createdAt: o.occurredAt,
    updatedAt: o.occurredAt,
  };
  o.payload = { order, expectedRevision: 0 };
  return o;
}
const orderOp = makeOrder(),
  order = orderOp.payload.order;
await test("Order and line saved atomically", async () => {
  await send(orderOp);
  const { rows } = await read("select * from public.order_lines");
  assert.equal(rows.length, 1);
});
await test("Duplicate operation replay returns same receipt", async () => {
  const a = await send(orderOp),
    b = await send(orderOp);
  assert.deepEqual(a.rows, b.rows);
  assert.equal((await read("select count(*)::int as n from public.orders")).rows[0].n, 1);
});
await test("Same ID with changed payload is rejected", async () => {
  const altered = structuredClone(orderOp);
  altered.payload.order.label = "changed";
  await assert.rejects(send(altered), /reused with different payload/);
});
await test("Rollback includes partial line failure", async () => {
  const bad = makeOrder();
  bad.payload.order.lines.push({
    ...bad.payload.order.lines[0],
    id: "not-a-uuid",
  });
  bad.payload.order.totals = {
    subtotal: 60000,
    discount: 0,
    service: 0,
    tax: 0,
    total: 60000,
  };
  await assert.rejects(send(bad));
  assert.equal((await read("select count(*)::int as n from public.orders")).rows[0].n, 1);
});
await test("Server rejects client price tampering", async () => {
  const bad = makeOrder();
  bad.payload.order.lines[0].price = 1;
  await assert.rejects(send(bad), /Catalog snapshot mismatch/);
});
await test("Cashier discount without a manager approval is denied", async () => {
  const bad = makeOrder();
  bad.payload.order.discount = 1000;
  bad.payload.order.discountReason = "test";
  bad.payload.order.totals = { ...bad.payload.order.totals, discount: 1000, total: 29000 };
  await assert.rejects(send(bad), /Manager approval required/);
});
const prep = op("order.prepare", {
  id: order.id,
  expectedRevision: 1,
  lineIds: order.lines.map((l) => l.id),
});
await test("Preparation consumes recipe plus modifiers once", async () => {
  await send(prep);
  await send(prep);
  const { rows } = await read("select stock_id,qty::float8 as qty from public.stock_movements order by stock_id");
  assert.deepEqual(rows, [
    { stock_id: "egg", qty: -1000 },
    { stock_id: "rice", qty: -100000 },
  ]);
  await assert.rejects(send(op("order.prepare", { ...prep.payload, expectedRevision: 2 })), /already prepared/);
});
await test("Insufficient tender does not commit payment", async () => {
  await assert.rejects(
    send(
      op("payment.record", {
        id: order.id,
        expectedRevision: 2,
        method: "cash",
        tendered: 1,
        verified: true,
      }),
    ),
    /Insufficient/,
  );
  assert.equal((await read("select count(*)::int as n from public.payments")).rows[0].n, 0);
});
const payment = op("payment.record", {
  id: order.id,
  expectedRevision: 2,
  method: "cash",
  tendered: 50000,
  verified: true,
});
await test("Commit then lost acknowledgment is safe to retry", async () => {
  await send(payment);
  await send(payment);
  assert.equal((await read("select count(*)::int as n from public.payments")).rows[0].n, 1);
});
await test("Completed financial records cannot be changed", async () => {
  const bad = structuredClone(orderOp);
  bad.id = randomUUID();
  bad.payload.expectedRevision = 3;
  bad.payload.order.revision = 4;
  await assert.rejects(send(bad), /revision\/state conflict/);
});
await test("Cashier refund without a manager approval is denied", async () => {
  await assert.rejects(
    send(op("refund.record", { id: order.id, expectedRevision: 3, reason: "uji" })),
    /Manager approval required/,
  );
});
const snapshot = (await read("select snapshot from public.orders")).rows[0].snapshot;
await login(owner);
await test("Server rejects remote or unbounded menu photos", async () => {
  await assert.rejects(
    send(
      op("catalog.publish", {
        menu: [{ ...menu, photo: "https://example.com/menu.jpg", version: 2 }],
        stock: [],
      }),
    ),
    /Invalid menu photo/,
  );
});
await test("Compressed optional photo syncs while historical receipt remains unchanged", async () => {
  const photo = "data:image/webp;base64,UklGRg==";
  await send(
    op("catalog.publish", {
      menu: [{ ...menu, photo, price: 35000, version: 2 }],
      stock: [],
    }),
  );
  assert.deepEqual((await db.query("select snapshot from public.orders")).rows[0].snapshot, snapshot);
  assert.equal(
    (
      await db.query(
        "select snapshot->>'photo' as photo from public.catalog_versions where restaurant_id=$1 and item_id='nasi' and version=2",
        [rid],
      )
    ).rows[0].photo,
    photo,
  );
});
await login(outsider);
await test("Cross restaurant operation denied", async () => {
  await assert.rejects(
    send(op("order.void", { id: order.id, expectedRevision: 3, reason: "attack" })),
    /Membership denied/,
  );
  assert.equal((await db.query("select count(*)::int as n from public.orders")).rows[0].n, 0);
});
await login(cashier);
await test("Cash purchase cannot double deduct drawer", async () => {
  await assert.rejects(
    send(
      op("stock.record", {
        stockId: "rice",
        kind: "purchase",
        qty: 1000,
        cost: 10000,
        fromDrawer: true,
        shiftId: shift,
        reason: "test",
      }),
    ),
    /Manager permission/,
  );
});
const approve = async (approver, pin, action, orderId = null, amount = null) =>
  (await db.query("select public.approve($1,$2,$3,$4,$5) as r", [approver, pin, action, orderId, amount])).rows[0].r;
const discounted = (amount, approval) => {
  const o = makeOrder();
  Object.assign(o.payload.order, {
    discount: amount,
    discountReason: "Langganan",
    totals: { ...o.payload.order.totals, discount: amount, total: 30000 - amount },
  });
  if (approval) o.payload.approval = approval;
  return o;
};
await login(owner);
await test("Managers set their own 6-digit approval PIN; cashiers cannot, and nobody reads hashes", async () => {
  await assert.rejects(db.query("select public.set_approval_pin('111111')"), /not trivial/);
  await assert.rejects(db.query("select public.set_approval_pin('12345')"), /6 digits/);
  await db.query("select public.set_approval_pin('482915')");
  await assert.rejects(db.query("select * from public.approval_pins"), /permission denied/);
  await login(cashier);
  await assert.rejects(db.query("select public.set_approval_pin('482915')"), /Manager or admin required/);
});
await test("A cashier voids only with a manager's PIN approval for that very order", async () => {
  const o = makeOrder();
  await send(o);
  const id = o.payload.order.id;
  const voiding = (approval) =>
    op("order.void", { id, expectedRevision: 1, reason: "Salah meja", ...(approval && { approval }) });
  await assert.rejects(send(voiding()), /Manager approval required/);
  assert.deepEqual(await approve(owner, "000001", "void", id), { error: "wrong-pin" });
  await assert.rejects(approve(cashier, "482915", "void", id), /active owner, manager or admin/);
  const elsewhere = await approve(owner, "482915", "void", randomUUID());
  await assert.rejects(send(voiding(elsewhere.id)), /Manager approval required/);
  const granted = await approve(owner, "482915", "void", id);
  assert.equal(granted.by, "Owner");
  await send(voiding(granted.id));
  const { rows } = await read(
    "select snapshot->>'status' as status,snapshot->>'voidApprovedBy' as by from public.orders where id=$1",
    [id],
  );
  assert.deepEqual(rows, [{ status: "void", by: "Owner" }]);
});
await test("A discount approval covers one order with exactly the approved amount", async () => {
  const granted = await approve(owner, "482915", "discount", null, 5000);
  await assert.rejects(send(discounted(4000, granted.id)), /Manager approval required/);
  const first = discounted(5000, granted.id);
  await send(first);
  await assert.rejects(send(discounted(5000, granted.id)), /Manager approval required/);
  const { rows } = await read("select snapshot->>'discountApprovedBy' as by from public.orders where id=$1", [
    first.payload.order.id,
  ]);
  assert.deepEqual(rows, [{ by: "Owner" }]);
  // Saving the order again without changing the discount keeps the approver; the client cannot rename it.
  const again = op("order.save", {
    order: { ...first.payload.order, revision: 2, label: "Meja 7", discountApprovedBy: "Kasir" },
    expectedRevision: 1,
  });
  await send(again);
  assert.deepEqual(
    (
      await read("select snapshot->>'discountApprovedBy' as by from public.orders where id=$1", [
        first.payload.order.id,
      ])
    ).rows,
    [{ by: "Owner" }],
  );
  const cancel = await approve(owner, "482915", "void", first.payload.order.id);
  await send(
    op("order.void", { id: first.payload.order.id, expectedRevision: 2, reason: "Uji selesai", approval: cancel.id }),
  );
});
await test("Cash out by a cashier needs an approval for that amount; cash in does not", async () => {
  await assert.rejects(
    send(op("shift.cash", { shiftId: shift, amount: -5000, reason: "Es batu" })),
    /Manager approval required/,
  );
  const granted = await approve(owner, "482915", "cashout", null, 5000);
  await send(op("shift.cash", { shiftId: shift, amount: -5000, reason: "Es batu", approval: granted.id }));
  await send(op("shift.cash", { shiftId: shift, amount: 5000, reason: "Kembalian ditukar" }));
});
await test("Wrong PINs lock the asker's approvals, even with the right PIN", async () => {
  // One wrong PIN already failed above; the third failure in five minutes locks.
  for (let i = 0; i < 2; i++) assert.equal((await approve(owner, "000002", "void", order.id)).error, "wrong-pin");
  assert.deepEqual(await approve(owner, "482915", "void", order.id), { error: "locked" });
});
await test("Shift closes with expected cash derived from payments", async () => {
  await send(op("shift.close", { id: shift, counted: 230000 }));
  const { rows } = await read("select expected::int,variance::int from public.shifts");
  assert.deepEqual(rows, [{ expected: 230000, variance: 0 }]);
});
await test("A cashier reads no sales history from the API, and bootstrap closes the drawer blind", async () => {
  assert.equal((await db.query("select count(*)::int as n from public.payments")).rows[0].n, 0);
  const boot = (await db.query("select public.bootstrap($1) as b", [device])).rows[0].b;
  assert.deepEqual(
    boot.shifts.map((s) => [s.counted, s.expected, s.variance]),
    [[230000, null, null]],
  );
  assert.deepEqual(boot.orders, []);
  await login(owner);
  assert.equal((await db.query("select count(*)::int as n from public.payments")).rows[0].n, 1);
  const own = (await db.query("select public.bootstrap($1) as b", [device])).rows[0].b;
  assert.deepEqual(
    own.shifts.map((s) => s.expected),
    [230000],
  );
  assert.deepEqual(
    own.cash.filter((c) => c.amount < 0).map((c) => c.approvedBy),
    ["Owner"],
  );
  await login(cashier);
});
const phone = randomUUID();
await login(cashier);
await test("Cashier cannot claim the till device", async () => {
  await assert.rejects(db.query("select public.enroll_device($1)", [phone]), /Manager required/);
});
await login(owner);
await test("Owner moves the till device to any other device, shift and audit follow", async () => {
  // Sif disiapkan sebagai superuser: klien memang tidak punya hak tulis ke tabel mana pun.
  const shiftId = randomUUID();
  await db.exec("reset role");
  await db.query(
    "insert into public.shifts(restaurant_id,id,actor,device_id,opened_at,expires_at,opening,cashier,catalog) values($1,$2,$3,$4,now(),now()+interval '12 hours',0,'Owner','{}')",
    [rid, shiftId, owner, device],
  );
  await login(owner);
  await db.query("select public.enroll_device($1)", [phone]);
  assert.equal(
    (await read("select primary_device_id from public.restaurants where id=$1", [rid])).rows[0].primary_device_id,
    phone,
  );
  assert.notEqual(
    (await db.query("select revoked_at from public.devices where restaurant_id=$1 and id=$2", [rid, device])).rows[0]
      .revoked_at,
    null,
  );
  assert.equal((await db.query("select device_id from public.shifts where id=$1", [shiftId])).rows[0].device_id, phone);
  assert.equal(
    (await db.query("select count(*)::int n from public.device_handovers where restaurant_id=$1", [rid])).rows[0].n,
    1,
  );
  await db.exec("reset role");
  await db.query("update public.shifts set closed_at=now() where id=$1", [shiftId]);
  await login(owner);
  await db.query("select public.enroll_device($1)", [device]);
});
await login(cashier);
await test("Cashier cannot manage staff", async () => {
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [cashier, "owner", true]), /Owner required/);
});
await login(owner);
await test("Owner changes staff role and access, never their own", async () => {
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "manager", false]);
  assert.deepEqual((await db.query("select role,active from public.memberships where user_id=$1", [cashier])).rows, [
    { role: "manager", active: false },
  ]);
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [owner, "cashier", true]), /own access/);
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [outsider, "cashier", true]), /not found/);
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "cashier", true]);
});
const qty = async (stock, restaurant = rid) =>
  (
    await read(
      "select coalesce(sum(qty),0)::float8 as q from public.stock_movements where restaurant_id=$1 and stock_id=$2",
      [restaurant, stock],
    )
  ).rows[0].q;
const row = async (table, id) => (await read(`select status,snapshot from public.${table} where id=$1`, [id])).rows[0];
const purchaseOrder = (lines, supplier = "Pasar Cihapit", extra = {}) => {
  const o = op("purchase.save", {});
  const order = {
    id: randomUUID(),
    number: "PO-" + o.id.slice(0, 8).toUpperCase(),
    supplier,
    note: "",
    lines,
    total: lines.reduce((n, l) => n + l.cost, 0),
    receipts: [],
    payments: [],
    status: "ordered",
    revision: 1,
    createdAt: o.occurredAt,
    updatedAt: o.occurredAt,
    ...extra,
  };
  o.payload = { order, expectedRevision: 0 };
  return o;
};
const ownerShift = randomUUID();
await test("Suppliers keep contact details, and a purchase order can name one", async () => {
  const supplier = {
    id: randomUUID(),
    name: "CV Beras Makmur",
    phone: "+62 812-3456-7890",
    address: "Jl. Pasar 1",
    note: "",
    active: true,
  };
  await assert.rejects(
    send(op("supplier.save", { supplier: { ...supplier, phone: "telepon saja" } })),
    /Invalid supplier/,
  );
  await send(op("supplier.save", { supplier }));
  await send(op("supplier.save", { supplier: { ...supplier, note: "Tempo 14 hari" } }));
  assert.equal(
    (await read("select snapshot->>'note' as note from public.suppliers where id=$1", [supplier.id])).rows[0].note,
    "Tempo 14 hari",
  );
  await assert.rejects(
    send(purchaseOrder([{ stockId: "rice", qty: 1000, cost: 1 }], "Entah", { supplierId: randomUUID() })),
    /Invalid purchase order/,
  );
  await send(purchaseOrder([{ stockId: "rice", qty: 1000, cost: 1 }], supplier.name, { supplierId: supplier.id }));
});
await test("A purchase order arrives in several deliveries, is paid in parts, and completes once all arrived", async () => {
  await send(op("shift.open", { id: ownerShift, opening: 100000 }));
  const save = purchaseOrder([
    { stockId: "rice", qty: 10000000, cost: 150000 },
    { stockId: "egg", qty: 30000, cost: 60000 },
  ]);
  const po = save.payload.order;
  await send(save);
  const rice = await qty("rice");
  const first = op("purchase.receive", {
    id: po.id,
    expectedRevision: 1,
    lines: [{ stockId: "rice", qty: 5000000, cost: 75000 }],
    payment: "drawer",
    shiftId: ownerShift,
  });
  await send(first);
  await send(first);
  assert.equal((await qty("rice")) - rice, 5000000);
  assert.equal((await row("purchase_orders", po.id)).status, "partial");
  await assert.rejects(
    send(
      op("purchase.receive", {
        id: po.id,
        expectedRevision: 2,
        lines: [
          { stockId: "rice", qty: 1000, cost: 1 },
          { stockId: "nasi-goreng", qty: 1000, cost: 1 },
        ],
        payment: "unpaid",
      }),
    ),
    /Invalid purchase line|not on the purchase order/,
  );
  await assert.rejects(
    send(op("purchase.save", { order: { ...po, revision: 2 }, expectedRevision: 2 })),
    /revision\/state conflict/,
  );
  await send(
    op("purchase.receive", {
      id: po.id,
      expectedRevision: 2,
      lines: [
        { stockId: "rice", qty: 5000000, cost: 75000 },
        { stockId: "egg", qty: 30000, cost: 60000 },
      ],
      payment: "unpaid",
    }),
  );
  const done = await row("purchase_orders", po.id);
  assert.deepEqual(
    [done.status, done.snapshot.receipts.length, done.snapshot.payments.map((x) => x.amount)],
    ["received", 2, [75000]],
  );
  await assert.rejects(
    send(op("purchase.pay", { id: po.id, expectedRevision: 3, amount: 135001, payment: "outside" })),
    /not payable/,
  );
  await send(op("purchase.pay", { id: po.id, expectedRevision: 3, amount: 100000, payment: "outside" }));
  await send(op("purchase.pay", { id: po.id, expectedRevision: 4, amount: 35000, payment: "outside" }));
  await assert.rejects(
    send(op("purchase.pay", { id: po.id, expectedRevision: 5, amount: 1, payment: "outside" })),
    /not payable/,
  );
  assert.deepEqual((await read("select amount::int from public.cash_movements where shift_id=$1", [ownerShift])).rows, [
    { amount: -75000 },
  ]);
});
await test("A purchase order closed short stops waiting; one never delivered is cancelled", async () => {
  const short = purchaseOrder([{ stockId: "egg", qty: 30000, cost: 60000 }], "CV Telur Jaya");
  await send(short);
  await send(
    op("purchase.receive", {
      id: short.payload.order.id,
      expectedRevision: 1,
      lines: [{ stockId: "egg", qty: 20000, cost: 40000 }],
      payment: "unpaid",
    }),
  );
  await send(op("purchase.cancel", { id: short.payload.order.id, expectedRevision: 2, reason: "Sisa tidak tersedia" }));
  const closed = await row("purchase_orders", short.payload.order.id);
  assert.deepEqual([closed.status, closed.snapshot.closeReason], ["received", "Sisa tidak tersedia"]);
  const never = purchaseOrder([{ stockId: "rice", qty: 1000000, cost: 15000 }]);
  await send(never);
  const rice = await qty("rice");
  await send(op("purchase.cancel", { id: never.payload.order.id, expectedRevision: 1, reason: "Pemasok tutup" }));
  await assert.rejects(
    send(
      op("purchase.receive", {
        id: never.payload.order.id,
        expectedRevision: 2,
        lines: never.payload.order.lines,
        payment: "outside",
      }),
    ),
    /Invalid purchase receipt/,
  );
  assert.equal(await qty("rice"), rice);
});
await test("Production costs a batch at the latest input prices; a recipe cannot use itself", async () => {
  const sambal = {
    id: "sambal",
    name: "Sambal ijo (porsi)",
    unit: "pcs",
    threshold: 0,
    production: { inputs: [{ stockId: "egg", qty: 2000 }], output: 10000 },
  };
  await assert.rejects(
    send(
      op("catalog.publish", {
        menu: [],
        stock: [{ ...sambal, production: { inputs: [{ stockId: "sambal", qty: 1000 }], output: 1000 } }],
      }),
    ),
    /Invalid production recipe/,
  );
  await send(op("catalog.publish", { menu: [], stock: [sambal] }));
  const egg = await qty("egg");
  await send(
    op("production.record", {
      stockId: "sambal",
      qty: 20000,
      inputs: [{ stockId: "egg", qty: 4000 }],
      note: "2 batch",
    }),
  );
  assert.deepEqual([await qty("sambal"), egg - (await qty("egg"))], [20000, 4000]);
  // Latest egg price: 20 eggs for Rp40.000, so 4 eggs cost Rp8.000.
  assert.deepEqual((await read("select reason,cost::int from public.stock_movements where stock_id='sambal'")).rows, [
    { reason: "Produksi Sambal ijo (porsi) · 2 batch", cost: 8000 },
  ]);
  await assert.rejects(
    send(op("production.record", { stockId: "sambal", qty: 1000, inputs: [{ stockId: "sambal", qty: 1000 }] })),
    /Invalid production/,
  );
});
const salesOrder = (lines, extra = {}) => {
  const o = op("salesorder.save", {});
  const subtotal = lines.reduce((n, l) => n + l.qty * l.price, 0);
  const order = {
    id: randomUUID(),
    number: "SO-" + o.id.slice(0, 8).toUpperCase(),
    customer: { name: "PT Maju Jaya", phone: "0812 1111 2222", address: "Jl. Asia Afrika 8" },
    deliverAt: new Date(Date.now() + 86400000).toISOString(),
    lines,
    discount: 0,
    note: "",
    totals: { subtotal, discount: 0, service: 0, tax: 0, total: subtotal },
    payments: [],
    status: "confirmed",
    revision: 1,
    createdAt: o.occurredAt,
    updatedAt: o.occurredAt,
    ...extra,
  };
  o.payload = { order, expectedRevision: 0 };
  return o;
};
const catering = () => [
  { id: randomUUID(), itemId: "nasi", name: "Nasi uji", qty: 40, price: 20000, catalogVersion: 2 },
];
await test("A catering order takes a down payment, uses its recipes from stock on delivery, and is settled later", async () => {
  const bad = salesOrder(catering());
  bad.payload.order.totals = { ...bad.payload.order.totals, total: 1 };
  await assert.rejects(send(bad), /total mismatch/);
  const save = salesOrder(catering()),
    id = save.payload.order.id;
  await send(save);
  await assert.rejects(
    send(op("salesorder.pay", { id, expectedRevision: 1, amount: 800001, payment: "outside" })),
    /not payable/,
  );
  await send(op("salesorder.pay", { id, expectedRevision: 1, amount: 300000, payment: "drawer", shiftId: ownerShift }));
  assert.deepEqual(
    (await read("select amount::int from public.cash_movements where shift_id=$1 and amount>0", [ownerShift])).rows,
    [{ amount: 300000 }],
  );
  const rice = await qty("rice");
  await send(op("salesorder.deliver", { id, expectedRevision: 2 }));
  assert.equal(rice - (await qty("rice")), 40 * 100000);
  await assert.rejects(
    send(op("salesorder.cancel", { id, expectedRevision: 3, reason: "Batal" })),
    /Invalid sales order cancellation/,
  );
  await send(op("salesorder.pay", { id, expectedRevision: 3, amount: 500000, payment: "outside" }));
  const settled = await row("sales_orders", id);
  assert.deepEqual([settled.status, settled.snapshot.payments.map((x) => x.amount)], ["delivered", [300000, 500000]]);
});
await test("A cancelled catering order can return its down payment, never more than was paid", async () => {
  const save = salesOrder(catering()),
    id = save.payload.order.id;
  await send(save);
  await send(op("salesorder.pay", { id, expectedRevision: 1, amount: 100000, payment: "outside" }));
  await assert.rejects(
    send(
      op("salesorder.cancel", { id, expectedRevision: 2, reason: "Acara batal", refund: 100001, payment: "outside" }),
    ),
    /Invalid sales order cancellation/,
  );
  await send(
    op("salesorder.cancel", { id, expectedRevision: 2, reason: "Acara batal", refund: 100000, payment: "outside" }),
  );
  const cancelled = await row("sales_orders", id);
  assert.deepEqual(
    [cancelled.status, cancelled.snapshot.payments.map((x) => x.amount)],
    ["cancelled", [100000, -100000]],
  );
});
const device2 = randomUUID();
const atOther = (kind, payload) => ({
  id: randomUUID(),
  kind,
  payload,
  actor: outsider,
  restaurantId: other,
  deviceId: device2,
  occurredAt: new Date().toISOString(),
});
const transfer = (lines) => {
  const o = op("transfer.send", {});
  o.payload = {
    transfer: { id: randomUUID(), number: "TR-" + o.id.slice(0, 8).toUpperCase(), to: other, lines, note: "" },
  };
  return o;
};
await test("Linked outlets transfer stock: it leaves at once, the other outlet books it in; unlinked outlets cannot", async () => {
  await login(outsider);
  await db.query("select public.enroll_device($1)", [device2]);
  await send(
    atOther("catalog.publish", {
      menu: [],
      stock: [
        { id: "beras", name: "Beras", unit: "g", threshold: 0 },
        { id: "telor", name: "Telor", unit: "pcs", threshold: 0 },
      ],
    }),
  );
  await login(owner);
  await assert.rejects(send(transfer([{ stockId: "rice", qty: 2000000 }])), /not a linked outlet/);
  await db.exec("reset role");
  const group = randomUUID();
  await db.query("update public.restaurants set group_id=$1 where id in ($2,$3)", [group, rid, other]);
  await login(owner);
  const rice = await qty("rice");
  const sent = transfer([
      { stockId: "rice", qty: 2000000 },
      { stockId: "egg", qty: 10000 },
    ]),
    id = sent.payload.transfer.id;
  await send(sent);
  assert.equal(rice - (await qty("rice")), 2000000);
  await login(outsider);
  const seen = (await db.query("select public.outlet_transfers() as t")).rows[0].t;
  assert.deepEqual(
    [seen.outlets.map((o) => o.id), seen.transfers[0].lines.map((l) => [l.stockId, l.value])],
    [
      [rid],
      [
        ["rice", 30000],
        ["egg", 20000],
      ],
    ],
  );
  await assert.rejects(
    send(atOther("transfer.cancel", { id, reason: "bukan milik kami" })),
    /Invalid transfer cancellation/,
  );
  await assert.rejects(
    send(
      atOther("transfer.receive", {
        id,
        lines: [
          { stockId: "rice", target: "telor", qty: 2000000 },
          { stockId: "egg", target: "telor", qty: 10000 },
        ],
      }),
    ),
    /same unit/,
  );
  await send(
    atOther("transfer.receive", {
      id,
      lines: [
        { stockId: "rice", target: "beras", qty: 2000000 },
        { stockId: "egg", target: "telor", qty: 9000 },
      ],
    }),
  );
  assert.deepEqual([await qty("beras", other), await qty("telor", other)], [2000000, 9000]);
  assert.deepEqual(
    (await read("select cost::int from public.stock_movements where restaurant_id=$1 order by stock_id", [other])).rows,
    [{ cost: 30000 }, { cost: 18000 }],
  );
  await assert.rejects(send(atOther("transfer.receive", { id, lines: [] })), /not in transit/);
  await login(owner);
  const back = transfer([{ stockId: "egg", qty: 5000 }]);
  const eggs = await qty("egg");
  await send(back);
  await send(op("transfer.cancel", { id: back.payload.transfer.id, reason: "Kurir tidak datang" }));
  assert.equal(await qty("egg"), eggs);
});
await test("Managers get the back office at sign-in; a cashier gets none of it and cannot write it", async () => {
  const own = (await db.query("select public.bootstrap($1) as b", [device])).rows[0].b;
  assert.deepEqual(
    [own.suppliers.length, own.salesOrders.length, own.purchaseOrders.length, own.outletData.outlets.length],
    [1, 2, 4, 1],
  );
  assert.deepEqual(own.stock.find((x) => x.id === "sambal").production, {
    inputs: [{ stockId: "egg", qty: 2000 }],
    output: 10000,
  });
  assert.equal(own.stock.find((x) => x.id === "rice").production, undefined);
  assert.equal(own.costs.sambal, 0.4);
  await login(cashier);
  const theirs = (await db.query("select public.bootstrap($1) as b", [device])).rows[0].b;
  assert.deepEqual(
    [theirs.purchaseOrders, theirs.suppliers, theirs.salesOrders, theirs.outletData],
    [[], [], [], null],
  );
  await assert.rejects(send(purchaseOrder([{ stockId: "rice", qty: 1000, cost: 1 }])), /Manager permission/);
  await send(op("production.record", { stockId: "sambal", qty: 1000, inputs: [{ stockId: "egg", qty: 1000 }] })); // batches are the cashier's too
  await assert.rejects(send(salesOrder(catering())), /Manager permission/);
  await assert.rejects(send(transfer([{ stockId: "rice", qty: 1000 }])), /Manager permission/);
  await assert.rejects(db.query("select public.outlet_transfers()"), /Manager required/);
  await login(owner);
});
// ---- Takar (202611060009): roles, paired devices, stations, option deltas, counts, variance, pull, audit ----
const station = randomUUID(),
  laptop = randomUUID();
const kitchen = randomUUID(),
  admin = randomUUID(),
  chef = randomUUID(),
  mgr = randomUUID();
await db.exec("reset role");
await db.query("insert into auth.users values($1),($2),($3),($4)", [kitchen, admin, chef, mgr]);
await db.query(
  "insert into public.memberships values($1,$2,'kitchen','Dapur',true),($1,$3,'admin','Admin',true),($1,$4,'chef','Chef',true),($1,$5,'manager','Manajer',true)",
  [rid, kitchen, admin, chef, mgr],
);
await db.query("delete from public.approval_failures");
await login(owner);
const opOn = (dev, kind, payload) => ({ ...op(kind, payload), deviceId: dev });
const snap = async (id) => (await read("select revision,snapshot from public.orders where id=$1", [id])).rows[0];
await test("Pairing a station or office device never moves the till; only owners and managers pair", async () => {
  await db.query("select public.enroll_device($1,'station')", [station]);
  await db.query("select public.enroll_device($1,'office')", [laptop]);
  assert.equal(
    (await read("select primary_device_id from public.restaurants where id=$1", [rid])).rows[0].primary_device_id,
    device,
  );
  assert.deepEqual(
    (
      await read("select mode from public.devices where restaurant_id=$1 and id in ($2,$3) order by mode", [
        rid,
        station,
        laptop,
      ])
    ).rows,
    [{ mode: "office" }, { mode: "station" }],
  );
  await login(kitchen);
  await assert.rejects(db.query("select public.enroll_device($1,'station')", [randomUUID()]), /Manager required/);
  await login(owner);
});
const photo = "data:image/webp;base64,UklGRg==";
const nasiV2 = { ...menu, photo, price: 35000, version: 2 };
const oat = {
  id: "milk-oat",
  name: "Oat",
  price: 5000,
  recipe: [
    { stockId: "milk", qty: -195000 },
    { stockId: "oat", qty: 195000 },
  ],
  group: "milk",
};
const latte = {
  id: "latte",
  name: "Latte",
  category: "Minuman",
  type: "beverage",
  station: "bar",
  price: 30000,
  active: true,
  soldOut: false,
  favorite: false,
  recipe: [{ stockId: "milk", qty: 195000 }],
  groups: [{ id: "milk", name: "Susu", kind: "swap", required: true }],
  modifiers: [{ id: "milk-fresh", name: "Susu segar", price: 0, recipe: [], group: "milk", default: true }, oat],
  version: 1,
  tags: ["kopi"],
  aliases: ["kopi susu"],
  lowAt: 5,
};
const takarStock = [
  {
    id: "rice",
    name: "Beras",
    unit: "g",
    threshold: 1000000,
    area: "Dry store",
    packs: [{ name: "karung", qty: 25000000 }],
    aliases: ["nasi"],
  },
  { id: "egg", name: "Telur", unit: "pcs", threshold: 1000 },
  { id: "milk", name: "Susu segar", unit: "ml", threshold: 1000000, area: "Kulkas bar" },
  { id: "oat", name: "Susu oat", unit: "ml", threshold: 1000000, area: "Kulkas bar" },
];
await test("A catalog carries types, stations, packs and option deltas; a base recipe may not go negative", async () => {
  await assert.rejects(
    send(
      op("catalog.publish", {
        menu: [nasiV2, { ...latte, recipe: [{ stockId: "milk", qty: -1000 }] }],
        stock: takarStock,
      }),
    ),
    /Invalid ingredient/,
  );
  await assert.rejects(
    send(
      op("catalog.publish", {
        menu: [nasiV2, { ...latte, groups: [{ id: "milk", name: "Susu", kind: "giant" }] }],
        stock: takarStock,
      }),
    ),
    /Invalid menu/,
  );
  await send(op("catalog.publish", { menu: [nasiV2, latte], stock: takarStock }));
  const boot = (await db.query("select public.bootstrap($1) as b", [station])).rows[0].b;
  assert.deepEqual(boot.device, { mode: "station", enrolled: true, primary: false });
  assert.deepEqual(boot.stock.find((s) => s.id === "rice").packs, [{ name: "karung", qty: 25000000 }]);
  assert.ok(boot.team.some((m) => m.role === "kitchen" && m.name === "Dapur"));
  assert.ok(boot.now);
});
await test("Publishing an active item without a recipe is the chef's call only with a manager's PIN", async () => {
  await login(chef);
  const bare = { ...latte, id: "bare", name: "Bare", recipe: [], modifiers: [], groups: [] };
  await assert.rejects(
    send(opOn(laptop, "catalog.publish", { menu: [nasiV2, latte, bare], stock: [] })),
    /Manager approval required/,
  );
  await send(opOn(laptop, "catalog.publish", { menu: [nasiV2, latte, { ...bare, active: false }], stock: [] }));
  const granted = await approve(owner, "482915", "publish");
  await send(
    opOn(laptop, "catalog.publish", {
      menu: [nasiV2, latte, { ...bare, version: 2 }],
      stock: [],
      approval: granted.id,
    }),
  );
  // Re-sending the accepted version (as saving an ingredient does) needs no PIN.
  await send(opOn(laptop, "catalog.publish", { menu: [nasiV2, latte, { ...bare, version: 2 }], stock: [] }));
  await login(owner);
});
const ticket = () => {
  const o = op("order.save", {});
  const order = {
    id: randomUUID(),
    restaurantId: rid,
    shiftId: ownerShift,
    actor,
    cashier: "Owner",
    revision: 1,
    receiptId: "MJ-" + o.id.toUpperCase(),
    label: "Pager 7",
    mode: "dinein",
    status: "open",
    prep: "new",
    discount: 0,
    discountReason: "",
    settings,
    createdAt: o.occurredAt,
    updatedAt: o.occurredAt,
    lines: [
      {
        id: randomUUID(),
        itemId: "nasi",
        name: "Nasi uji",
        price: 35000,
        qty: 1,
        modifiers: [],
        note: "",
        recipe: menu.recipe,
        catalogVersion: 2,
        prepared: false,
        cancelled: false,
        station: "kitchen",
      },
      {
        id: randomUUID(),
        itemId: "latte",
        name: "Latte",
        price: 30000,
        qty: 1,
        modifiers: [oat],
        note: "",
        recipe: latte.recipe,
        catalogVersion: 1,
        prepared: false,
        cancelled: false,
        station: "bar",
      },
    ],
    totals: { subtotal: 70000, discount: 0, service: 0, tax: 0, total: 70000 },
  };
  o.payload = { order, expectedRevision: 0 };
  return o;
};
const t1 = ticket(),
  tid = t1.payload.order.id;
await test("Sending a ticket stamps the station and time, and a swap never pushes an ingredient below zero", async () => {
  await send(t1);
  const milk = await qty("milk"),
    oatMilk = await qty("oat");
  await send(op("order.prepare", { id: tid, expectedRevision: 1, lineIds: t1.payload.order.lines.map((l) => l.id) }));
  assert.deepEqual([milk - (await qty("milk")), oatMilk - (await qty("oat"))], [0, 195000]);
  const { snapshot } = await snap(tid);
  assert.ok(snapshot.lines.every((l) => l.prepared && l.preparedAt && ["kitchen", "bar"].includes(l.station)));
});
await test("A station marks only its own lines ready, leaves the revision alone, and the till's next save still lands", async () => {
  await login(kitchen);
  await send(opOn(station, "order.ready", { id: tid, station: "kitchen" }));
  let o = await snap(tid);
  assert.deepEqual(
    [o.revision, o.snapshot.prep, o.snapshot.lines.map((l) => Boolean(l.readyAt))],
    [2, "preparing", [true, false]],
  );
  await assert.rejects(
    send(
      opOn(station, "payment.record", {
        id: tid,
        expectedRevision: 2,
        method: "cash",
        tendered: 70000,
        verified: true,
      }),
    ),
    /Manager permission/,
  );
  await login(owner);
  const lines = o.snapshot.lines.map(({ readyAt, ...l }) => l);
  await send(
    op("order.save", {
      order: { ...o.snapshot, lines, label: "Pager 12", prep: "preparing", revision: 3 },
      expectedRevision: 2,
    }),
  );
  o = await snap(tid);
  assert.deepEqual(
    [o.revision, o.snapshot.label, Boolean(o.snapshot.lines[0].readyAt), o.snapshot.prep],
    [3, "Pager 12", true, "preparing"],
  );
  await send(op("payment.record", { id: tid, expectedRevision: 3, method: "qris", tendered: 0, verified: true }));
  // Ziggy pays at the counter first: the bar still serves the paid order and marks it ready.
  await send(opOn(station, "order.ready", { id: tid, station: "bar" }));
  o = await snap(tid);
  assert.deepEqual([o.revision, o.snapshot.status, o.snapshot.prep], [4, "paid", "ready"]);
});
await test("Station crew log waste and batches from the station tablet, nothing else", async () => {
  await login(kitchen);
  const rice = await qty("rice");
  await send(
    opOn(station, "stock.record", {
      stockId: "rice",
      kind: "waste",
      qty: 1000,
      cost: 0,
      fromDrawer: false,
      reason: "jatuh",
    }),
  );
  assert.equal(rice - (await qty("rice")), 1000);
  await assert.rejects(
    send(
      opOn(station, "stock.record", {
        stockId: "rice",
        kind: "purchase",
        qty: 1000,
        cost: 0,
        fromDrawer: false,
        reason: "beli",
      }),
    ),
    /Manager permission/,
  );
  await send(
    opOn(station, "production.record", {
      stockId: "sambal",
      qty: 1000,
      inputs: [{ stockId: "egg", qty: 100 }],
      note: "",
    }),
  );
  await assert.rejects(send(opOn(station, "order.save", t1.payload.order)), /Manager permission/);
  await login(admin);
  await assert.rejects(
    send(
      opOn(laptop, "stock.record", {
        stockId: "rice",
        kind: "adjustment",
        qty: 1000,
        cost: 0,
        fromDrawer: false,
        reason: "ubah",
      }),
    ),
    /Manager permission/,
  );
  await send(
    opOn(laptop, "stock.record", {
      stockId: "rice",
      kind: "purchase",
      qty: 1000,
      cost: 0,
      fromDrawer: false,
      reason: "beli",
    }),
  );
  await login(owner);
  await assert.rejects(
    send(opOn(station, "shift.cash", { shiftId: ownerShift, amount: 1000, reason: "tes" })),
    /Primary cashier device/,
  );
});
await test("A count becomes stock only with a manager's PIN, and every line leaves a movement and a record", async () => {
  await login(admin);
  const rice = await qty("rice"),
    eggs = await qty("egg"),
    id = randomUUID();
  const count = (approval) =>
    opOn(laptop, "count.record", {
      id,
      area: "Dry store",
      lines: [
        { stockId: "rice", counted: rice - 500000, reason: "tumpah" },
        { stockId: "egg", counted: eggs },
      ],
      ...(approval && { approval }),
    });
  await assert.rejects(send(count()), /Manager approval required/);
  const granted = await approve(owner, "482915", "count", id);
  await send(count(granted.id));
  assert.equal(rice - (await qty("rice")), 500000);
  assert.deepEqual(
    (
      await read(
        "select reason,qty::int as qty from public.stock_movements where operation_id=(select operation_id from public.counts where id=$1) order by stock_id",
        [id],
      )
    ).rows,
    [
      { reason: "Hitung Dry store", qty: 0 },
      { reason: "Hitung Dry store: tumpah", qty: -500000 },
    ],
  );
  assert.deepEqual(
    (await read("select approver,jsonb_array_length(lines)::int as n from public.counts where id=$1", [id])).rows,
    [{ approver: "Owner", n: 2 }],
  );
  await login(owner);
  await send(
    op("count.record", {
      id: randomUUID(),
      area: "Dry store",
      lines: [{ stockId: "rice", counted: await qty("rice") }],
    }),
  );
});
await test("Nobody approves their own request with their own PIN; the admin's count needs someone else", async () => {
  await login(admin);
  try {
    await db.query("select public.set_approval_pin('730416')");
    const id = randomUUID();
    await assert.rejects(approve(admin, "730416", "count", id), /Cannot approve your own request/);
    await login(kitchen);
    assert.equal((await approve(admin, "730416", "count", id)).by, "Admin");
  } finally {
    await login(owner);
  }
});
await test("A cashier's gap over the limit needs a PIN; an owner closes anyone's shift, also after the 12 hours", async () => {
  await send(op("shift.close", { id: ownerShift, counted: 0, note: "Selisih uji" }));
  await login(cashier);
  const s1 = randomUUID();
  await send(op("shift.open", { id: s1, opening: 100000 }));
  await assert.rejects(
    send(op("shift.close", { id: s1, counted: 200000, note: "Selisih uji" })),
    /Manager approval required/,
  );
  await send(op("shift.close", { id: s1, counted: 110000 }));
  const s2 = randomUUID();
  await send(op("shift.open", { id: s2, opening: 100000 }));
  const granted = await approve(owner, "482915", "variance", null, 100000);
  await send(op("shift.close", { id: s2, counted: 200000, note: "Selisih uji", approval: granted.id }));
  assert.deepEqual(
    (await read("select variance::int as v,variance_approved_by as by from public.shifts where id=$1", [s2])).rows,
    [{ v: 100000, by: "Owner" }],
  );
  const s3 = randomUUID();
  await send(op("shift.open", { id: s3, opening: 0 }));
  const left = ticket();
  left.payload.order.shiftId = s3;
  left.payload.order.cashier = "Kasir";
  left.payload.order.lines = [left.payload.order.lines[0]];
  left.payload.order.totals = { subtotal: 35000, discount: 0, service: 0, tax: 0, total: 35000 };
  await send(left);
  await send(
    op("order.prepare", { id: left.payload.order.id, expectedRevision: 1, lineIds: [left.payload.order.lines[0].id] }),
  );
  await db.exec("reset role");
  await db.query(
    "update public.shifts set opened_at=now()-interval '13 hours',expires_at=now()-interval '1 hour' where id=$1",
    [s3],
  );
  await login(cashier);
  await assert.rejects(send(ticket()), /No authorized shift/);
  await send(
    op("payment.record", {
      id: left.payload.order.id,
      expectedRevision: 2,
      method: "cash",
      tendered: 35000,
      verified: true,
    }),
  );
  const gone = ticket();
  gone.payload.order.shiftId = s3;
  gone.payload.order.cashier = "Kasir";
  await db.exec("reset role");
  await db.query(
    "update public.shifts set opened_at=now()-interval '1 hour',expires_at=now()+interval '1 hour' where id=$1",
    [s3],
  );
  await login(cashier);
  await send(gone);
  await login(owner);
  await send(op("order.void", { id: gone.payload.order.id, expectedRevision: 1, reason: "Pelanggan pergi" }));
  await send(op("shift.close", { id: s3, counted: 35000 }));
  assert.deepEqual((await read("select variance::int as v from public.shifts where id=$1", [s3])).rows, [{ v: 0 }]);
});
await test("pull() hands every paired device what changed since its last pull, filtered by role", async () => {
  const later = () => new Promise((r) => setTimeout(r, 5));
  const before = (await db.query("select now() as t")).rows[0].t;
  await later();
  const s4 = randomUUID();
  await send(op("shift.open", { id: s4, opening: 50000 }));
  const t2 = ticket();
  t2.payload.order.shiftId = s4;
  await send(t2);
  await send(
    op("stock.record", { stockId: "rice", kind: "waste", qty: 2000, cost: 0, fromDrawer: false, reason: "basi" }),
  );
  const pulled = (await db.query("select public.pull($1,$2) as p", [before, device])).rows[0].p;
  assert.deepEqual(
    [
      pulled.orders.map((o) => o.id),
      pulled.shifts.map((s) => s.id),
      pulled.movements.map((m) => [m.stockId, m.qty, m.kind]),
    ],
    [[t2.payload.order.id], [s4], [["rice", -2000, "waste"]]],
  );
  assert.deepEqual(pulled.device, { mode: "pos", enrolled: true, primary: true });
  assert.equal(pulled.catalog, undefined);
  await later();
  const again = (await db.query("select public.pull($1,$2) as p", [pulled.now, device])).rows[0].p;
  assert.deepEqual([again.orders, again.shifts, again.movements], [[], [], []]);
  await later();
  await send(op("catalog.publish", { menu: [nasiV2, { ...latte, price: 31000, version: 2 }], stock: [] }));
  assert.ok(
    (await db.query("select public.pull($1,$2) as p", [pulled.now, device])).rows[0].p.catalog.menu.length >= 2,
  );
  await login(kitchen);
  const crew = (await db.query("select public.pull($1,$2) as p", [before, device])).rows[0].p;
  assert.deepEqual([crew.orders.map((o) => o.id), crew.shifts.map((s) => s.expected)], [[t2.payload.order.id], [null]]);
  await login(owner);
  await send(op("order.void", { id: t2.payload.order.id, expectedRevision: 1, reason: "uji" }));
  await send(op("shift.close", { id: s4, counted: 50000 }));
});
await test("A late Siap on a void order is accepted and changes nothing; a fresh sign-in never double counts", async () => {
  const s5 = randomUUID();
  await send(op("shift.open", { id: s5, opening: 0 }));
  const t3 = ticket();
  t3.payload.order.shiftId = s5;
  await send(t3);
  await send(op("order.void", { id: t3.payload.order.id, expectedRevision: 1, reason: "uji" }));
  await send(opOn(station, "order.ready", { id: t3.payload.order.id, station: "kitchen" }));
  assert.equal((await snap(t3.payload.order.id)).snapshot.status, "void");
  await send(op("shift.close", { id: s5, counted: 0 }));
  await send(
    op("stock.record", { stockId: "egg", kind: "waste", qty: 500, cost: 0, fromDrawer: false, reason: "pecah" }),
  );
  const boot = (await db.query("select public.bootstrap($1) as b", [device])).rows[0].b;
  // Recent movements come by id from bootstrap (STK-06) and again from the first pull: the device upserts by id.
  const egg = new Map(boot.movements.filter((m) => m.stockId === "egg").map((m) => [m.id, m.qty]));
  const pulled = (
    await db.query("select public.pull($1,$2) as p", [new Date(Date.parse(boot.now) - 10000).toISOString(), device])
  ).rows[0].p;
  for (const m of pulled.movements.filter((m) => m.stockId === "egg")) egg.set(m.id, m.qty);
  assert.equal(
    [...egg.values()].reduce((n, q) => n + q, 0),
    await qty("egg"),
  );
  assert.ok(pulled.movements.some((m) => m.stockId === "egg" && m.qty === -500));
});
await test("The cashier records waste and batches and submits a count; the manager approves it from the laptop", async () => {
  await login(cashier);
  await send(
    op("stock.record", { stockId: "egg", kind: "waste", qty: 100, cost: 0, fromDrawer: false, reason: "pecah" }),
  );
  await send(
    op("production.record", { stockId: "sambal", qty: 1000, inputs: [{ stockId: "egg", qty: 100 }], note: "" }),
  );
  const id = randomUUID(),
    eggs = await qty("egg");
  await send(
    op("count.submit", { id, area: "Kulkas bar", lines: [{ stockId: "egg", counted: eggs - 1000, reason: "" }] }),
  );
  assert.deepEqual((await read("select status,approver from public.counts where id=$1", [id])).rows, [
    { status: "submitted", approver: null },
  ]);
  await assert.rejects(
    send(op("count.record", { id, area: "Kulkas bar", lines: [{ stockId: "egg", counted: eggs - 1000 }] })),
    /Manager approval required/,
  );
  await login(owner);
  const pulled = (
    await db.query("select public.pull($1,$2) as p", [new Date(Date.now() - 60000).toISOString(), laptop])
  ).rows[0].p;
  assert.ok(pulled.counts.some((c) => c.id === id && c.status === "submitted"));
  await send(
    opOn(laptop, "count.record", {
      id,
      area: "Kulkas bar",
      lines: [{ stockId: "egg", counted: eggs - 1000, reason: "hilang" }],
    }),
  );
  assert.deepEqual((await read("select status,approver from public.counts where id=$1", [id])).rows, [
    { status: "approved", approver: "Owner" },
  ]);
  assert.equal(await qty("egg"), eggs - 1000);
});
await test("Three wrong PINs pause that person's approvals for five minutes, and nobody else's", async () => {
  try {
    // The kitchen guessing at the owner's PIN pauses the kitchen, not the cashier at the till.
    await login(kitchen);
    for (let i = 0; i < 3; i++) assert.equal((await approve(owner, "000002", "void", tid)).error, "wrong-pin");
    assert.deepEqual(await approve(owner, "482915", "void", tid), { error: "locked" });
    await login(cashier);
    assert.equal((await approve(owner, "482915", "void", tid)).by, "Owner");
    for (let i = 0; i < 3; i++) assert.equal((await approve(owner, "000002", "void", tid)).error, "wrong-pin");
    assert.deepEqual(await approve(owner, "482915", "void", tid), { error: "locked" });
  } finally {
    await db.exec("reset role");
    await db.query("delete from public.approval_failures");
    await login(owner);
  }
});
await test("An approval is spent within 12 hours of when it was given, whatever time the operation claims", async () => {
  await login(cashier);
  try {
    const target = randomUUID(),
      kept = await approve(owner, "482915", "void", target),
      fresh = await approve(owner, "482915", "void", target);
    await read("update public.approvals set created_at=now()-interval '13 hours' where id=$1", [kept.id]);
    // An operation backdated to half an hour after the approval was given, sent 13 hours later.
    const use = (id, at) =>
      read(`select public.use_approval($1,$2,'void',$3,null,$4,${at},$5) as by`, [
        rid,
        cashier,
        target,
        randomUUID(),
        id,
      ]);
    await assert.rejects(
      use(kept.id, "(select a.created_at+interval '30 minutes' from public.approvals a where a.id=$5)"),
      /Manager approval required/,
    );
    assert.equal((await use(fresh.id, "now()")).rows[0].by, "Owner");
  } finally {
    await login(owner);
  }
});
await test("The audit log names who did what, from which device, and who approved it", async () => {
  const rows = (
    await db.query("select public.audit_log($1,$2) as a", [
      new Date(Date.now() - 86400000).toISOString().slice(0, 10),
      new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    ])
  ).rows[0].a;
  const count = rows.find((r) => r.kind === "count.record" && r.approvedBy === "Owner");
  assert.deepEqual([count.actorName, count.mode], ["Admin", "office"]);
  assert.ok(rows.some((r) => r.kind === "order.void" && r.actorName === "Owner"));
  assert.ok(rows.some((r) => r.kind === "stock.record" && r.actorName === "Dapur" && r.mode === "station"));
  await login(cashier);
  await assert.rejects(
    db.query("select public.audit_log('2026-01-01','2026-01-02')"),
    /Manager or accountant required/,
  );
  await login(owner);
});
await test("The accountant reads the books for a range, complete, and the audit log, and writes only the cash book", async () => {
  const range = [
    new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  ];
  const books = async () => (await db.query("select public.accounting_data($1,$2) as b", range)).rows[0].b;
  const mine = await books();
  // Every payment of the store falls in the range, and each order comes trimmed to what the ledger reads.
  const paid = (
    await read(
      "select count(*)::int as n,coalesce(sum(total),0)::int as total from public.payments where restaurant_id=$1",
      [rid],
    )
  ).rows[0];
  assert.ok(paid.n > 0);
  assert.equal(mine.orders.length, paid.n);
  assert.equal(
    mine.orders.reduce((n, o) => n + o.totals.total, 0),
    paid.total,
  );
  assert.ok(
    mine.orders.every(
      (o) =>
        o.payment.at &&
        !("settings" in o) &&
        o.lines.every((l) => Array.isArray(l.recipe) && Array.isArray(l.modifiers) && typeof l.cancelled === "boolean"),
    ),
  );
  assert.equal(
    mine.orders.filter((o) => o.refund).length,
    (await read("select count(*)::int as n from public.refunds where restaurant_id=$1", [rid])).rows[0].n,
  );
  // Opening stock plus the summed movements is the balance on hand, per ingredient.
  const stock = (
    await read(
      "select stock_id,sum(qty)::bigint as qty,sum(case when qty<0 then -cost else cost end)::bigint as cost from public.stock_movements where restaurant_id=$1 group by 1",
      [rid],
    )
  ).rows;
  assert.ok(stock.length > 0 && mine.moves.length > 0 && mine.moves.every((m) => /^\d{4}-\d\d-\d\d$/.test(m.day)));
  for (const s of stock) {
    const rows = mine.moves.filter((m) => m.stockId === s.stock_id);
    assert.equal((mine.opening[s.stock_id] ?? 0) + rows.reduce((n, m) => n + m.qty, 0), Number(s.qty));
    assert.equal(
      rows.reduce((n, m) => n + m.cost, 0),
      Number(s.cost),
    );
  }
  const used = (
    await read(
      "select coalesce(sum(m.qty),0)::bigint as qty from public.stock_movements m join public.orders o on o.restaurant_id=m.restaurant_id and o.id::text=m.record_id where m.restaurant_id=$1 and m.kind='preparation' and o.snapshot->>'mode'='compliment'",
      [rid],
    )
  ).rows[0];
  assert.equal(
    mine.moves.filter((m) => m.comp).reduce((n, m) => n + m.qty, 0),
    Number(used.qty),
  );
  assert.ok(
    mine.shifts.length > 0 &&
      mine.shifts.every((s) => s.status === "closed") &&
      mine.shifts.some((s) => typeof s.expected === "number" && typeof s.counted === "number"),
  );
  assert.ok(
    mine.purchaseOrders.length > 0 && mine.purchaseOrders.every((p) => p.receipts.every((r) => !("photo" in r))),
  );
  assert.ok(Object.keys(mine.costs).length > 0 && Array.isArray(mine.cash) && Array.isArray(mine.salesOrders));
  // Every shift opened in the range comes with the drawer count of the one before it; the very first has none.
  assert.equal(
    mine.opened.length,
    (await read("select count(*)::int as n from public.shifts where restaurant_id=$1", [rid])).rows[0].n,
  );
  assert.equal(mine.opened[0].prior, 0);
  assert.ok(
    mine.opened.every((o) => typeof o.opening === "number" && (o.prior === null || typeof o.prior === "number")) &&
      mine.opened.some((o) => o.prior > 0),
  );
  assert.deepEqual(mine.entries, []);
  await assert.rejects(db.query("select public.accounting_data('2026-01-01','2026-06-01')"), /93 days/);
  await assert.rejects(
    db.query("select public.accounting_rows($1,'2026-01-01','2026-01-02')", [rid]),
    /permission denied/,
  );
  // A cashier turned accountant reads the same books and the audit log; every write and the back office stay shut.
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "accountant", true]);
  await login(cashier);
  assert.equal((await books()).orders.length, paid.n);
  assert.ok((await db.query("select public.audit_log($1,$2) as a", range)).rows[0].a.length > 0);
  // The cash book is the one thing an accountant writes: rent paid from the bank, written once however often it is sent.
  const rent = { id: randomUUID(), day: range[0], kind: "rent", amount: 25000000, note: " November " };
  await db.query("select public.ledger_save($1::jsonb)", [JSON.stringify(rent)]);
  await db.query("select public.ledger_save($1::jsonb)", [JSON.stringify(rent)]);
  assert.deepEqual((await books()).entries, [
    { id: rent.id, day: range[0], kind: "rent", amount: 25000000, note: "November", by: "Kasir" },
  ]);
  await assert.rejects(
    db.query("select public.ledger_save($1::jsonb)", [JSON.stringify({ ...rent, id: randomUUID(), kind: "bribe" })]),
    /ledger_entries_kind_check/,
  );
  await assert.rejects(
    db.query("select public.ledger_save($1::jsonb)", [JSON.stringify({ ...rent, id: randomUUID(), amount: 0 })]),
    /ledger_entries_amount_check/,
  );
  await assert.rejects(
    db.query("select public.ledger_save($1::jsonb)", [
      JSON.stringify({ ...rent, id: randomUUID(), day: "2099-01-01" }),
    ]),
    /in the future/,
  );
  await assert.rejects(db.query("select * from public.ledger_entries"), /permission denied/);
  await db.query("select public.ledger_remove($1)", [rent.id]);
  await assert.rejects(db.query("select public.ledger_remove($1)", [rent.id]), /Entry not found/);
  assert.deepEqual((await books()).entries, []);
  assert.equal(
    (await read("select removed_by from public.ledger_entries where id=$1", [rent.id])).rows[0].removed_by,
    cashier,
  );
  await assert.rejects(
    send(op("stock.record", { stockId: "rice", kind: "waste", qty: 1000, reason: "Coba", cost: 0 })),
    /permission required/,
  );
  await assert.rejects(send(op("settings.update", { settings })), /permission required/);
  assert.deepEqual((await db.query("select public.bootstrap($1) as b", [device])).rows[0].b.purchaseOrders, []);
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [cashier, "owner", true]), /Owner required/);
  await login(owner);
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "cashier", true]);
  await login(cashier);
  await assert.rejects(books(), /Manager or accountant required/);
  await assert.rejects(
    db.query("select public.ledger_save($1::jsonb)", [JSON.stringify(rent)]),
    /Manager or accountant required/,
  );
  await login(owner);
});
await test("The accountant marks no station ticket ready either", async () => {
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "accountant", true]);
  await login(cashier);
  try {
    await assert.rejects(send(op("order.ready", { id: tid })), /permission required/);
  } finally {
    await login(owner);
    await db.query("select public.manage_staff($1,$2,$3)", [cashier, "cashier", true]);
  }
});
const dayOf = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10); // business day: Jakarta (UTC+7) minus the 04:00 cutoff
const backdated = (o, ms) => ({ ...o, occurredAt: new Date(ms).toISOString() });
await test("A past range prices stock at what was known by its end; a later purchase does not move it", async () => {
  const then = Date.now() - 3 * 86400000;
  await send(op("catalog.publish", { menu: [], stock: [{ id: "gula", name: "Gula", unit: "g", threshold: 0 }] }));
  await send(
    backdated(
      op("stock.record", {
        stockId: "gula",
        kind: "purchase",
        qty: 1000,
        cost: 10000,
        fromDrawer: false,
        reason: "Pasar",
      }),
      then,
    ),
  );
  await send(
    op("stock.record", {
      stockId: "gula",
      kind: "purchase",
      qty: 1000,
      cost: 20000,
      fromDrawer: false,
      reason: "Pasar",
    }),
  );
  assert.equal((await db.query("select public.accounting_data($1,$1) as b", [dayOf(then)])).rows[0].b.costs.gula, 10);
});
await test("The first shift after go-live brings its whole float in from outside the drawer", async () => {
  const current = (await read("select settings from public.restaurants where id=$1", [rid])).rows[0].settings;
  // A trial shift three days before go-live left 500.000 in the drawer; the books start the day before today.
  const trial = randomUUID(),
    then = Date.now() - 3 * 86400000;
  await send(backdated(op("shift.open", { id: trial, opening: 500000 }), then));
  await send(backdated(op("shift.close", { id: trial, counted: 500000 }), then + 3600000));
  await send(op("settings.update", { settings: { ...current, goLive: dayOf(Date.now() - 86400000) } }));
  try {
    const opened = (
      await db.query("select public.accounting_data($1,$2) as b", [
        dayOf(Date.now() - 86400000),
        dayOf(Date.now() + 86400000),
      ])
    ).rows[0].b.opened;
    assert.equal(opened[0].prior, 0);
    assert.ok(opened.slice(1).some((o) => o.prior > 0));
  } finally {
    await send(op("settings.update", { settings: current }));
  }
});
await test("A manager manages staff below the owner; the owner stays out of reach", async () => {
  await login(mgr);
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "barista", true]);
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [owner, "cashier", true]), /Owner required/);
  await assert.rejects(db.query("select public.manage_staff($1,$2,$3)", [cashier, "owner", true]), /Owner required/);
  await db.query("select public.manage_staff($1,$2,$3)", [cashier, "cashier", true]);
  await login(owner);
});
// Cashless pilot PRD (2026-11-13): EDC payments, compliments, one made line voided, the close matched per EDC.
await test("Cashless: card or QRIS on a named EDC, compliments priced by rule, a made line voided with a PIN, the close matched per EDC", async () => {
  await login(owner);
  const current = (await read("select settings from public.restaurants where id=$1", [rid])).rows[0].settings;
  await assert.rejects(
    send(op("settings.update", { settings: { ...current, edcs: [""] } })),
    /Invalid restaurant settings/,
  );
  const cfg = { ...current, cashless: true, edcs: ["BCA", "BRI"], complimentBudget: 3000000, taxBps: 1000 };
  await send(op("settings.update", { settings: cfg }));
  await login(cashier);
  const sC = randomUUID();
  await send(op("shift.open", { id: sC, opening: 0 }));
  const ln = (item, version, price) => ({
    id: randomUUID(),
    itemId: item.id,
    name: item.name,
    price,
    qty: 1,
    modifiers: [],
    note: "",
    recipe: item.recipe,
    catalogVersion: version,
    prepared: false,
    cancelled: false,
  });
  const build = (lines, totals, extra = {}) => {
    const o = op("order.save", {});
    o.payload = {
      order: {
        id: randomUUID(),
        restaurantId: rid,
        shiftId: sC,
        actor,
        cashier: "Kasir",
        revision: 1,
        receiptId: "MJ-" + o.id.toUpperCase(),
        label: "Pager 9",
        mode: "dinein",
        status: "open",
        prep: "new",
        discount: 0,
        discountReason: "",
        settings: cfg,
        createdAt: o.occurredAt,
        updatedAt: o.occurredAt,
        lines,
        totals,
        ...extra,
      },
      expectedRevision: 0,
    };
    return o;
  };
  const made = async (o) => {
    await send(o);
    const id = o.payload.order.id;
    const s = await snap(id);
    await send(
      op("order.prepare", {
        id,
        expectedRevision: s.revision,
        lineIds: s.snapshot.lines.filter((l) => !l.prepared).map((l) => l.id),
      }),
    );
    return id;
  };
  // An ordinary sale: no cash, card needs an EDC, the approval code is kept.
  const a = await made(
    build([ln(nasiV2, 2, 35000), ln(latte, 2, 31000)], {
      subtotal: 66000,
      discount: 0,
      service: 0,
      tax: 6600,
      total: 72600,
    }),
  );
  await assert.rejects(
    send(op("payment.record", { id: a, expectedRevision: 2, method: "cash", tendered: 100000, verified: true })),
    /Cashless outlet/,
  );
  await assert.rejects(
    send(op("payment.record", { id: a, expectedRevision: 2, method: "card", tendered: 0, verified: true })),
    /EDC required/,
  );
  await send(
    op("payment.record", {
      id: a,
      expectedRevision: 2,
      method: "card",
      tendered: 0,
      verified: true,
      edc: "BCA",
      approvalCode: "412093",
    }),
  );
  assert.deepEqual((await read("select method,edc,approval_code from public.payments where order_id=$1", [a])).rows, [
    { method: "card", edc: "BCA", approval_code: "412093" },
  ]);
  assert.deepEqual((await snap(a)).snapshot.payment.edc, "BCA");
  // Voiding one made line on the paid order: PIN, reason on the line, new total; the last line cannot go this way.
  const latteLine = (await snap(a)).snapshot.lines.find((l) => l.itemId === "latte").id;
  await assert.rejects(
    send(op("order.voidline", { id: a, lineId: latteLine, reason: "Salah menu", expectedRevision: 3 })),
    /Manager approval required/,
  );
  await send(
    op("order.voidline", {
      id: a,
      lineId: latteLine,
      reason: "Salah menu",
      expectedRevision: 3,
      approval: (await approve(owner, "482915", "void", a)).id,
    }),
  );
  let o = await snap(a);
  assert.deepEqual(
    [
      o.revision,
      o.snapshot.totals.total,
      o.snapshot.lines.find((l) => l.id === latteLine).voidApprovedBy,
      o.snapshot.lines.find((l) => l.id === latteLine).cancelled,
    ],
    [4, 38500, "Owner", true],
  );
  await assert.rejects(
    send(
      op("order.voidline", {
        id: a,
        lineId: o.snapshot.lines[0].id,
        reason: "x",
        expectedRevision: 4,
        approval: (await approve(owner, "482915", "void", a)).id,
      }),
    ),
    /Invalid line void/,
  );
  // Staff meal: drink free, food half price, no tax, no PIN; the rule is the server's, not the till's.
  const staff = (discount, total) =>
    build(
      [ln(nasiV2, 2, 35000), ln(latte, 2, 31000)],
      { subtotal: 66000, discount, service: 0, tax: 0, total },
      { mode: "compliment", compliment: { kind: "staff", who: "Raka" }, discount, discountReason: "Staff meal · Raka" },
    );
  await assert.rejects(send(staff(0, 66000)), /Invalid compliment/);
  await assert.rejects(
    send(
      build(
        [ln(nasiV2, 2, 35000)],
        { subtotal: 35000, discount: 0, service: 0, tax: 3500, total: 38500 },
        { compliment: { kind: "staff", who: "Raka" } },
      ),
    ),
    /Invalid compliment/,
  );
  await assert.rejects(
    send(
      build(
        [ln(nasiV2, 2, 35000)],
        { subtotal: 35000, discount: 0, service: 0, tax: 3500, total: 38500 },
        { name: "x".repeat(61) },
      ),
    ),
    /Invalid order/,
  );
  const b = await made(staff(48500, 17500));
  await send(
    op("payment.record", { id: b, expectedRevision: 2, method: "qris", tendered: 0, verified: true, edc: "BRI" }),
  );
  // Owner's family: free, no payment.
  const c = await made(
    build(
      [ln(nasiV2, 2, 35000)],
      { subtotal: 35000, discount: 35000, service: 0, tax: 0, total: 0 },
      {
        mode: "compliment",
        compliment: { kind: "family", who: "Rino" },
        discount: 35000,
        discountReason: "Keluarga pemilik · Rino",
      },
    ),
  );
  await assert.rejects(
    send(op("payment.record", { id: c, expectedRevision: 2, method: "card", tendered: 0, verified: true, edc: "BCA" })),
    /Invalid payment method/,
  );
  await send(op("payment.record", { id: c, expectedRevision: 2, method: "none", tendered: 0, verified: true }));
  // An open order with a voided line still takes more lines; the voided one rides along unchanged.
  const d = await made(
    build(
      [ln(nasiV2, 2, 35000), ln(latte, 2, 31000)],
      { subtotal: 66000, discount: 0, service: 0, tax: 6600, total: 72600 },
      { name: "Indra" },
    ),
  );
  const dLatte = (await snap(d)).snapshot.lines.find((l) => l.itemId === "latte").id;
  await send(
    op("order.voidline", {
      id: d,
      lineId: dLatte,
      reason: "Tumpah",
      expectedRevision: 2,
      approval: (await approve(owner, "482915", "void", d)).id,
    }),
  );
  o = await snap(d);
  const lines = [...o.snapshot.lines.map(({ readyAt, ...l }) => l), ln(nasiV2, 2, 35000)];
  await send(
    op("order.save", {
      order: {
        ...o.snapshot,
        lines,
        revision: 4,
        totals: { subtotal: 70000, discount: 0, service: 0, tax: 7000, total: 77000 },
      },
      expectedRevision: 3,
    }),
  );
  o = await snap(d);
  await send(op("order.prepare", { id: d, expectedRevision: 4, lineIds: [lines[2].id] }));
  await send(
    op("payment.record", { id: d, expectedRevision: 5, method: "card", tendered: 0, verified: true, edc: "BCA" }),
  );
  assert.equal(o.snapshot.lines.find((l) => l.id === dLatte).voidReason, "Tumpah");
  // Close: BCA expects 38.500 + 77.000, BRI 17.500. Offsetting gaps still count as their sum.
  const settlements = [
    { edc: "BCA", slip: 135500 },
    { edc: "BRI", slip: 0 },
  ];
  await assert.rejects(send(op("shift.close", { id: sC, counted: 1, settlements })), /Settlement total mismatch/);
  await assert.rejects(
    send(op("shift.close", { id: sC, counted: 135500, settlements, note: "Selisih uji" })),
    /Manager approval required/,
  );
  await send(
    op("shift.close", {
      id: sC,
      counted: 135500,
      settlements,
      note: "Selisih uji",
      approval: (await approve(owner, "482915", "variance", null, 37500)).id,
    }),
  );
  const closed = (await read("select settlements,variance::int as v from public.shifts where id=$1", [sC])).rows[0];
  assert.deepEqual(
    [closed.v, closed.settlements],
    [
      2500,
      [
        { edc: "BCA", expected: 115500, slip: 135500 },
        { edc: "BRI", expected: 17500, slip: 0 },
      ],
    ],
  );
  await login(owner);
  const today = new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const report = (await db.query("select public.sales_report($1,$2) as r", [today, tomorrow])).rows[0].r;
  assert.deepEqual([report.compliments, report.edcs.BRI, report.methods.none], [83500, 17500, 0]);
  assert.ok(
    (await db.query("select public.audit_log($1,$2) as a", [today, tomorrow])).rows[0].a.some(
      (r) => r.kind === "order.voidline" && r.approvedBy === "Owner",
    ),
  );
  await send(op("settings.update", { settings: current }));
});
await test("A store that takes cash and EDC: cash needs no machine, card does, and the close counts drawer and slips together", async () => {
  await login(owner);
  const current = (await read("select settings from public.restaurants where id=$1", [rid])).rows[0].settings;
  const cfg = { ...current, cashless: false, edcs: ["BCA"], lockMinutes: 5 };
  await assert.rejects(
    send(op("settings.update", { settings: { ...cfg, lockMinutes: 500 } })),
    /Invalid restaurant settings/,
  );
  await send(op("settings.update", { settings: cfg }));
  await login(cashier);
  const sM = randomUUID();
  await send(op("shift.open", { id: sM, opening: 100000 }));
  const sell = async () => {
    const o = op("order.save", {});
    o.payload = {
      order: {
        id: randomUUID(),
        restaurantId: rid,
        shiftId: sM,
        actor,
        cashier: "Kasir",
        revision: 1,
        receiptId: "MJ-" + o.id.toUpperCase(),
        label: "Pager 3",
        mode: "dinein",
        status: "open",
        prep: "new",
        discount: 0,
        discountReason: "",
        settings: cfg,
        createdAt: o.occurredAt,
        updatedAt: o.occurredAt,
        lines: [
          {
            id: randomUUID(),
            itemId: "nasi",
            name: "Nasi uji",
            price: 35000,
            qty: 1,
            modifiers: [],
            note: "",
            recipe: menu.recipe,
            catalogVersion: 2,
            prepared: false,
            cancelled: false,
          },
        ],
        totals: { subtotal: 35000, discount: 0, service: 0, tax: 0, total: 35000 },
      },
      expectedRevision: 0,
    };
    await send(o);
    const id = o.payload.order.id;
    await send(op("order.prepare", { id, expectedRevision: 1, lineIds: o.payload.order.lines.map((l) => l.id) }));
    return id;
  };
  const a = await sell(),
    b = await sell();
  await assert.rejects(
    send(op("payment.record", { id: a, expectedRevision: 2, method: "card", tendered: 0, verified: true })),
    /EDC required/,
  );
  await send(
    op("payment.record", { id: a, expectedRevision: 2, method: "card", tendered: 0, verified: true, edc: "BCA" }),
  );
  await send(op("payment.record", { id: b, expectedRevision: 2, method: "cash", tendered: 50000, verified: true }));
  // Drawer 129.000 (6.000 short), BCA slip 41.000 (6.000 over): a 12.000 gap, never netted to zero.
  await assert.rejects(
    send(
      op("shift.close", { id: sM, counted: 170000, settlements: [{ edc: "BCA", slip: 41000 }], note: "Selisih uji" }),
    ),
    /Manager approval required/,
  );
  await send(
    op("shift.close", {
      id: sM,
      counted: 170000,
      settlements: [{ edc: "BCA", slip: 41000 }],
      note: "Selisih uji",
      approval: (await approve(owner, "482915", "variance", null, 12000)).id,
    }),
  );
  assert.deepEqual(
    (await read("select counted::int as c,expected::int as e,variance::int as v from public.shifts where id=$1", [sM]))
      .rows,
    [{ c: 170000, e: 170000, v: 0 }],
  );
  await login(owner);
  await send(op("settings.update", { settings: current }));
});
// A sale the cashier rings up in a given shift, and a cleanup that leaves no shift open whatever a test got to.
const line = (item, version, price) => ({
  id: randomUUID(),
  itemId: item.id,
  name: item.name,
  price,
  qty: 1,
  modifiers: [],
  note: "",
  recipe: item.recipe,
  catalogVersion: version,
  prepared: false,
  cancelled: false,
});
const sale = (shiftId, lines, totals, extra = {}) => {
  const o = op("order.save", {});
  o.payload = {
    order: {
      id: randomUUID(),
      restaurantId: rid,
      shiftId,
      actor,
      cashier: "Kasir",
      revision: 1,
      receiptId: "MJ-" + o.id.toUpperCase(),
      label: "Pager 5",
      mode: "dinein",
      status: "open",
      prep: "new",
      discount: 0,
      discountReason: "",
      settings,
      createdAt: o.occurredAt,
      updatedAt: o.occurredAt,
      lines,
      totals,
      ...extra,
    },
    expectedRevision: 0,
  };
  return o;
};
async function closeShift(id) {
  await login(owner);
  for (const o of (await read("select id,revision from public.orders where shift_id=$1 and status='open'", [id])).rows)
    await send(op("order.void", { id: o.id, expectedRevision: o.revision, reason: "Uji selesai" }));
  if ((await read("select 1 from public.shifts where id=$1 and closed_at is null", [id])).rows.length)
    await send(op("shift.close", { id, counted: 0 }));
}
await test("A settings save on the laptop mid-shift never turns the till's next order down; tax, service and packaging still must match", async () => {
  await login(owner);
  const current = (await read("select settings from public.restaurants where id=$1", [rid])).rows[0].settings;
  await login(cashier);
  const sS = randomUUID();
  await send(op("shift.open", { id: sS, opening: 0 }));
  try {
    // The laptop sets a tagline, the owner's family and a budget; the till has not pulled them yet.
    await login(owner);
    await send(
      op("settings.update", {
        settings: { ...current, tagline: "Cabang Dago", family: ["Rino"], complimentBudget: 500000 },
      }),
    );
    await login(cashier);
    const o = sale(
      sS,
      [line(nasiV2, 2, 35000)],
      { subtotal: 35000, discount: 0, service: 0, tax: 0, total: 35000 },
      { settings: current },
    );
    await send(o);
    await send(op("order.save", { order: { ...o.payload.order, label: "Pager 6", revision: 2 }, expectedRevision: 1 }));
    // A copy that prices the order or moves stock differently, each one priced right by that copy, is still refused.
    for (const [stale, service, tax] of [
      [{ taxBps: 1000 }, 0, 3500],
      [{ serviceBps: 500 }, 1750, 0],
      [{ packaging: [{ stockId: "rice", qty: 1000 }] }, 0, 0],
    ])
      await assert.rejects(
        send(
          sale(
            sS,
            [line(nasiV2, 2, 35000)],
            { subtotal: 35000, discount: 0, service, tax, total: 35000 + service + tax },
            { settings: { ...current, ...stale } },
          ),
        ),
        /Invalid initial snapshot/,
      );
  } finally {
    await closeShift(sS);
    await send(op("settings.update", { settings: current }));
  }
});
await test("A saved discount changed, ended or deleted on the laptop still prices the till's orders of that shift; the next shift has only the new one", async () => {
  await login(owner);
  const current = (await read("select settings from public.restaurants where id=$1", [rid])).rows[0].settings;
  const happy = {
    id: "happy",
    name: "Happy hour",
    note: "",
    kind: "percent",
    value: 10,
    scope: "order",
    from: "2026-01-01",
    to: "2099-12-31",
  };
  const copy = { ...current, discounts: [happy] },
    now15 = { ...current, discounts: [{ ...happy, value: 15 }] };
  // n nasi at 35.000, with Happy hour taking pct off by the till's copy of the settings.
  const priced = (shiftId, n, pct, settings = copy) => {
    const sub = 35000 * n,
      off = Math.floor((sub * pct) / 100);
    return sale(
      shiftId,
      Array.from({ length: n }, () => line(nasiV2, 2, 35000)),
      { subtotal: sub, discount: off, service: 0, tax: 0, total: sub - off },
      { settings, discount: off, discountReason: "Happy hour", discountId: "happy" },
    );
  };
  await send(op("settings.update", { settings: copy }));
  await login(cashier);
  const sD = randomUUID();
  await send(op("shift.open", { id: sD, opening: 0 }));
  try {
    const open = priced(sD, 1, 10);
    await send(open);
    await login(owner);
    await send(op("settings.update", { settings: now15 }));
    // Until its next pull the till rings Happy hour up at 10%, and adds a line to the open order at 10%.
    await login(cashier);
    await send(priced(sD, 1, 10));
    await send(
      op("order.save", {
        order: {
          ...open.payload.order,
          lines: [...open.payload.order.lines, line(nasiV2, 2, 35000)],
          revision: 2,
          discount: 7000,
          totals: { subtotal: 70000, discount: 7000, service: 0, tax: 0, total: 63000 },
        },
        expectedRevision: 1,
      }),
    );
    await send(priced(sD, 1, 15, now15));
    await assert.rejects(send(priced(sD, 1, 20)), /Invalid saved discount/);
    // The manager now wants a PIN for it; the till that has not pulled that yet rings it up without one.
    await login(owner);
    await send(
      op("settings.update", { settings: { ...current, discounts: [{ ...happy, value: 15, approval: true }] } }),
    );
    await login(cashier);
    await send(priced(sD, 1, 15, now15));
    await login(owner);
    await send(op("settings.update", { settings: { ...current, discounts: [{ ...happy, value: 15, ended: true }] } }));
    // Ended at the same 15%: the till's copy, still running, prices it, not the ended one.
    await login(cashier);
    await send(priced(sD, 1, 15, now15));
    await send(priced(sD, 1, 10));
    await login(owner);
    await send(op("settings.update", { settings: current }));
    await login(cashier);
    await send(priced(sD, 1, 10));
  } finally {
    await closeShift(sD);
    await send(op("settings.update", { settings: current }));
  }
  await login(cashier);
  const sE = randomUUID();
  await send(op("shift.open", { id: sE, opening: 0 }));
  try {
    await assert.rejects(send(priced(sE, 1, 10)), /Unknown saved discount/);
  } finally {
    await closeShift(sE);
  }
  // A changed or deleted discount is kept 13 hours; the next settings save drops older ones.
  await read(
    "update public.restaurants set retired_discounts=(select jsonb_agg(r.value||jsonb_build_object('until',now()-interval '14 hours')) from jsonb_array_elements(retired_discounts) r) where id=$1",
    [rid],
  );
  await send(op("settings.update", { settings: current }));
  assert.deepEqual(
    (await read("select retired_discounts from public.restaurants where id=$1", [rid])).rows[0].retired_discounts,
    [],
  );
});
await test("A cash close expects what the orders came to after a line was voided, not what was paid before it", async () => {
  await login(cashier);
  const sV = randomUUID();
  await send(op("shift.open", { id: sV, opening: 100000 }));
  try {
    const o = sale(sV, [line(nasiV2, 2, 35000), line(latte, 2, 31000)], {
        subtotal: 66000,
        discount: 0,
        service: 0,
        tax: 0,
        total: 66000,
      }),
      id = o.payload.order.id;
    await send(o);
    await send(op("order.prepare", { id, expectedRevision: 1, lineIds: o.payload.order.lines.map((l) => l.id) }));
    await send(op("payment.record", { id, expectedRevision: 2, method: "cash", tendered: 66000, verified: true }));
    await send(
      op("order.voidline", {
        id,
        lineId: o.payload.order.lines[1].id,
        reason: "Salah menu",
        expectedRevision: 3,
        approval: (await approve(owner, "482915", "void", id)).id,
      }),
    );
    // The latte's 31.000 went back to the guest: the drawer holds the float plus 35.000, so the till sees no gap.
    await send(op("shift.close", { id: sV, counted: 135000 }));
    assert.deepEqual(
      (await read("select expected::int as e,variance::int as v from public.shifts where id=$1", [sV])).rows,
      [{ e: 135000, v: 0 }],
    );
  } finally {
    await closeShift(sV);
  }
});
await test("A menu item never sold can be removed for good; a sold one cannot, and devices drop it on their next pull", async () => {
  await login(owner);
  const tmp = { ...menu, id: "tmp-import", name: "TEST Kopi", price: 20000, recipe: [], modifiers: [], version: 1 };
  await send(op("catalog.publish", { menu: [tmp], stock: [] }));
  await login(cashier);
  await assert.rejects(send(op("catalog.remove", { ids: ["tmp-import"] })), /Manager permission/);
  await login(owner);
  await assert.rejects(send(op("catalog.remove", { ids: ["nasi"] })), /Menu already sold/);
  await assert.rejects(send(op("catalog.remove", { ids: ["nope"] })), /Unknown menu item/);
  const before = new Date(Date.now() - 1000).toISOString();
  await send(op("catalog.remove", { ids: ["tmp-import"] }));
  assert.equal((await read("select count(*)::int n from public.catalog_items where id='tmp-import'")).rows[0].n, 0);
  const pulled = (await db.query("select public.pull($1,$2) as p", [before, device])).rows[0].p;
  assert.ok(
    pulled.catalog &&
      !pulled.catalog.menu.some((m) => m.id === "tmp-import") &&
      pulled.catalog.menu.some((m) => m.id === "nasi"),
  );
  const today = new Date(Date.now() - 86400000).toISOString().slice(0, 10),
    tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  assert.ok(
    (await db.query("select public.audit_log($1,$2) as a", [today, tomorrow])).rows[0].a.some(
      (r) => r.kind === "catalog.remove" && r.actorName === "Owner",
    ),
  );
});
await test("An item removed on the laptop while it sits in the till's cart still sells: the removal keeps its versions", async () => {
  await login(owner);
  const cart = { ...menu, id: "tmp-cart", name: "TEST Teh", price: 8000, recipe: [], modifiers: [], version: 1 };
  await send(op("catalog.publish", { menu: [cart], stock: [] }));
  await login(cashier);
  const sR = randomUUID();
  await send(op("shift.open", { id: sR, opening: 0 }));
  try {
    await login(owner);
    await send(op("catalog.remove", { ids: ["tmp-cart"] }));
    await login(cashier);
    await send(sale(sR, [line(cart, 1, 8000)], { subtotal: 8000, discount: 0, service: 0, tax: 0, total: 8000 }));
  } finally {
    await closeShift(sR);
  }
});
await test("Only an owner or manager sets the store logo, and only a small WebP", async () => {
  const logo = "data:image/webp;base64,UklGRg==";
  await login(cashier);
  await assert.rejects(db.query("select public.set_logo($1)", [logo]), /Manager required/);
  await login(owner);
  await assert.rejects(
    db.query("select public.set_logo($1)", ["data:image/svg+xml;base64,PHN2Zz4="]),
    /check constraint/,
  );
  await db.query("select public.set_logo($1)", [logo]);
  assert.deepEqual(
    (await db.query("select logo, logo_at is not null as stamped from public.restaurants where id=$1", [rid])).rows,
    [{ logo, stamped: true }],
  );
  await login(cashier);
  assert.equal((await db.query("select logo from public.restaurants where id=$1", [rid])).rows[0].logo, logo);
  await login(owner);
  await db.query("select public.set_logo('')");
  assert.equal((await read("select logo from public.restaurants where id=$1", [rid])).rows[0].logo, null);
});
await test("Device ids stay with owners and managers: other members read no device and no till id, and still sign in, pull and see the logo", async () => {
  for (const who of [cashier, kitchen, admin]) {
    await login(who);
    assert.equal((await db.query("select count(*)::int as n from public.devices")).rows[0].n, 0);
    await assert.rejects(db.query("select primary_device_id from public.restaurants"), /permission denied/);
    assert.equal((await db.query("select logo,logo_at from public.restaurants where id=$1", [rid])).rows.length, 1);
    assert.equal((await db.query("select public.bootstrap($1) as b", [device])).rows[0].b.device.primary, true);
    assert.ok(
      (await db.query("select public.pull($1,$2) as p", [new Date(Date.now() - 60000).toISOString(), device])).rows[0].p
        .now,
    );
  }
  for (const who of [mgr, owner]) {
    await login(who);
    assert.equal((await db.query("select count(*)::int as n from public.devices where id=$1", [device])).rows[0].n, 1);
  }
});
// Telegram: the edge function calls these as the service role; nobody else may.
async function asService(sql, params) {
  const me = actor;
  await db.exec("reset role");
  await db.exec("set role service_role");
  try {
    return await db.query(sql, params);
  } finally {
    await login(me);
  }
}
const one = async (sql, params) => Object.values((await asService(sql, params)).rows[0])[0];
const ask = async (action, orderId, amount, what) =>
  (await db.query("select public.request_approval($1,$2,$3,$4) as id", [action, orderId, amount, what])).rows[0].id;
const status = async (id) => (await db.query("select public.approval_request($1) as r", [id])).rows[0].r;
await test("Managers link Telegram with a one-time code; cashiers cannot, and only the service role reaches the bot functions", async () => {
  await login(cashier);
  await assert.rejects(db.query("select public.telegram_code()"), /Manager required/);
  await assert.rejects(db.query("select public.telegram_link('x',1,1)"), /permission denied/);
  await login(owner);
  const code = (await db.query("select public.telegram_code() as c")).rows[0].c;
  assert.match(code, /^[0-9a-f]{24}$/);
  assert.equal((await db.query("select public.telegram_status() as s")).rows[0].s, false);
  assert.deepEqual(await one("select public.telegram_link('nope',111,222)"), { error: "code" });
  assert.deepEqual(await one("select public.telegram_link($1,111,222)", [code]), {
    name: "Owner",
    restaurant: "Warung Uji",
  });
  assert.deepEqual(await one("select public.telegram_link($1,111,222)", [code]), { error: "code" });
  assert.equal((await db.query("select public.telegram_status() as s")).rows[0].s, true);
});
await test("A Telegram answer becomes the same one-use approval a PIN gives; the first answer wins", async () => {
  await login(cashier);
  const orderId = randomUUID();
  const id = await ask("void", orderId, null, "Batalkan pesanan A-1043");
  assert.deepEqual(await status(id), { status: "pending", id: null, by: null });
  assert.deepEqual(await one("select public.telegram_request($1)", [id]), {
    action: "void",
    amount: null,
    what: "Batalkan pesanan A-1043",
    by: "Kasir",
    order: null,
    line: null,
    count: null,
    chats: [222],
  });
  assert.deepEqual(await one("select public.decide_approval($1,999,true)", [id]), { error: "role" });
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [id]), { status: "approved", by: "Owner" });
  assert.deepEqual(await one("select public.decide_approval($1,111,false)", [id]), {
    status: "approved",
    by: "Owner",
    already: true,
  });
  const answer = await status(id);
  assert.equal(answer.status, "approved");
  assert.deepEqual(
    (await read("select approver,requested_by,action,order_id,amount from public.approvals where id=$1", [answer.id]))
      .rows,
    [{ approver: owner, requested_by: cashier, action: "void", order_id: orderId, amount: null }],
  );
  // apply_operation consumes it through use_approval, exactly like a PIN approval: once.
  const use = () =>
    read("select public.use_approval($1,$2,'void',$3,null,$4,now(),$5) as by", [
      rid,
      cashier,
      orderId,
      randomUUID(),
      answer.id,
    ]);
  assert.equal((await use()).rows[0].by, "Owner");
  await assert.rejects(use(), /Manager approval required/);
  await login(outsider);
  await assert.rejects(db.query("select public.approval_request($1)", [id]), /not found|No active/);
});
await test("A Telegram request shows the manager the order or count it is bound to, from the server, beside the cashier's own note", async () => {
  await login(cashier);
  const c = (
    await read(
      "select id,area,jsonb_array_length(lines)::int as n from public.counts where restaurant_id=$1 order by occurred_at limit 1",
      [rid],
    )
  ).rows[0];
  const refund = await ask("refund", order.id, null, "Refund es teh Rp8.000"),
    recount = await ask("count", c.id, null, "Hitung ulang");
  try {
    const facts = await one("select public.telegram_request($1)", [refund]);
    assert.deepEqual(
      [facts.what, facts.order, facts.count],
      [
        "Refund es teh Rp8.000",
        { receipt: order.receiptId, label: "Meja 03", status: "paid", total: 30000, items: "1× Nasi uji" },
        null,
      ],
    );
    const { items, ...count } = (await one("select public.telegram_request($1)", [recount])).count;
    assert.deepEqual(count, { area: c.area, lines: c.n });
    assert.match(items, /^(Beras|Telur): [\d,]+ (g|pcs)$/m);
  } finally {
    for (const id of [refund, recount]) await one("select public.decide_approval($1,111,false)", [id]);
  }
});
await test("Telegram requests can be rejected, expire after five minutes, and stay capped at three open", async () => {
  await login(cashier);
  const rejected = await ask("discount", null, 5000, "Diskon langganan");
  assert.deepEqual(await one("select public.decide_approval($1,111,false)", [rejected]), {
    status: "rejected",
    by: "Owner",
  });
  assert.equal((await status(rejected)).status, "rejected");
  const late = await ask("cashout", null, 20000, "Kas keluar beli es");
  await read("update public.approval_requests set created_at=now()-interval '6 minutes' where id=$1", [late]);
  assert.equal((await status(late)).status, "expired");
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [late]), { status: "expired" });
  assert.equal(await one("select public.telegram_request($1)", [late]), null);
  await assert.rejects(ask("teleport", null, null, "x"), /Unknown approval action/);
  await assert.rejects(ask("void", null, null, "  "), /1-300 characters/);
  for (let i = 0; i < 3; i++) await ask("void", randomUUID(), null, `Batalkan ${i}`);
  await assert.rejects(ask("void", randomUUID(), null, "Batalkan 4"), /Too many open/);
});
await test("A count a cashier sends for review goes to Telegram by itself with what was counted; Setujui books it on the server", async () => {
  await login(cashier);
  const id = randomUUID(),
    requests = async (count) =>
      (
        await read(
          "select id,requested_by,status from public.approval_requests where action='count' and order_id=$1 order by created_at",
          [count],
        )
      ).rows;
  await send(
    op("count.submit", {
      id,
      area: "Gudang",
      lines: [
        { stockId: "egg", counted: 12000, reason: "" },
        { stockId: "rice", counted: 2500500, reason: "" },
      ],
    }),
  );
  const [first] = await requests(id);
  assert.deepEqual([first.requested_by, first.status], [cashier, "pending"]);
  const shown = await one("select public.telegram_request($1)", [first.id]);
  assert.deepEqual([shown.count.items, shown.by, shown.chats], ["Beras: 2500,5 g\nTelur: 12 pcs", "Kasir", [222]]);
  // Sent again unchanged: no second message. Recounted: a new one, and the first can no longer be answered.
  await send(
    op("count.submit", {
      id,
      area: "Gudang",
      lines: [
        { stockId: "egg", counted: 12000, reason: "" },
        { stockId: "rice", counted: 2500500, reason: "" },
      ],
    }),
  );
  assert.equal((await requests(id)).length, 1);
  await send(
    op("count.submit", {
      id,
      area: "Gudang",
      lines: [
        { stockId: "egg", counted: 11000, reason: "" },
        { stockId: "rice", counted: 2500500, reason: "" },
      ],
    }),
  );
  const [, second] = await requests(id);
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [first.id]), { status: "stale" });
  assert.equal((await requests(id))[0].status, "rejected");
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [second.id]), {
    status: "approved",
    by: "Owner",
    recorded: true,
  });
  assert.deepEqual((await read("select status,approver from public.counts where id=$1", [id])).rows, [
    { status: "approved", approver: "Owner" },
  ]);
  assert.deepEqual([await qty("egg"), await qty("rice")], [11000, 2500500]);
  // Booked as the person who counted, from the device that sent it, with the manager as approver; the session is untouched.
  assert.deepEqual(
    (
      await read(
        "select s.actor,s.device_id from public.sync_operations s join public.counts c on c.operation_id=s.id where c.id=$1",
        [id],
      )
    ).rows,
    [{ actor: cashier, device_id: device }],
  );
  assert.equal((await db.query("select auth.uid() as u")).rows[0].u, cashier);
  // A second tap, or a count already approved in the app: nothing is booked twice.
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [second.id]), {
    status: "approved",
    by: "Owner",
    already: true,
  });
  const other = randomUUID();
  await send(
    op("count.submit", { id: other, area: "Kulkas", lines: [{ stockId: "egg", counted: 10000, reason: "" }] }),
  );
  const [pending] = await requests(other);
  await login(owner);
  await send(
    opOn(laptop, "count.record", {
      id: other,
      area: "Kulkas",
      lines: [{ stockId: "egg", counted: 10000, reason: "" }],
    }),
  );
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [pending.id]), {
    status: "approved",
    by: "Owner",
    already: true,
  });
  assert.equal(await qty("egg"), 10000);
  // Tolak leaves the count waiting in the app; a manager's own count opens no request.
  await login(cashier);
  const refused = randomUUID();
  await send(op("count.submit", { id: refused, area: "Bar", lines: [{ stockId: "egg", counted: 9000, reason: "" }] }));
  const [no] = await requests(refused);
  assert.deepEqual(await one("select public.decide_approval($1,111,false)", [no.id]), {
    status: "rejected",
    by: "Owner",
  });
  assert.equal((await read("select status from public.counts where id=$1", [refused])).rows[0].status, "submitted");
  await login(mgr);
  const own = randomUUID();
  await send(
    opOn(laptop, "count.submit", { id: own, area: "Bar", lines: [{ stockId: "egg", counted: 9000, reason: "" }] }),
  );
  assert.deepEqual(await requests(own), []);
  // Open 12 hours, not 5 minutes; then expired.
  await login(cashier);
  const late = randomUUID();
  await send(op("count.submit", { id: late, area: "Gudang", lines: [{ stockId: "rice", counted: 1000, reason: "" }] }));
  const [old] = await requests(late);
  await read("update public.approval_requests set created_at=now()-interval '11 hours' where id=$1", [old.id]);
  assert.equal((await status(old.id)).status, "pending");
  await read("update public.approval_requests set created_at=now()-interval '13 hours' where id=$1", [old.id]);
  assert.deepEqual(await one("select public.decide_approval($1,111,true)", [old.id]), { status: "expired" });
});
await test("The morning report and cash-gap alerts go to linked managers, once", async () => {
  await login(owner);
  const yesterday = new Date(Date.now() + 3 * 3600000 - 86400000).toISOString().slice(0, 10); // Jakarta (UTC+7) minus the 04:00 cutoff
  const report = await one("select public.telegram_report()");
  assert.equal(report.length, 1);
  assert.equal(report[0].restaurant, "Warung Uji");
  assert.deepEqual(report[0].chats, [222]);
  assert.equal(report[0].report.from, yesterday);
  assert.equal(typeof report[0].report.sales, "number");
  await read(
    "update public.shifts set received_at=now(),variance=-500000 where id=(select id from public.shifts where restaurant_id=$1 and closed_at is not null order by closed_at limit 1)",
    [rid],
  );
  const alerts = await one("select public.telegram_alerts()");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alerts[0].variance, -500000);
  assert.deepEqual(await one("select public.telegram_alerts()"), []);
  await db.query("select public.telegram_unlink()");
  assert.equal((await db.query("select public.telegram_status() as s")).rows[0].s, false);
  assert.deepEqual(await one("select public.telegram_report()"), []);
});
// ---- Takar Stok (202611170004): phones, barcodes, one read call ----
const stokPhone = randomUUID();
const link = (dev, code, item, pack = "") =>
  db.query("select public.link_barcode($1,$2,$3,$4)", [dev, code, item, pack]);
const codes = async () =>
  (await read("select code,stock_id,pack from public.barcodes where restaurant_id=$1 order by code", [rid])).rows;
const stockApp = async (dev) => (await db.query("select public.stock_app($1) as s", [dev])).rows[0].s;
const till = async () =>
  (await read("select primary_device_id from public.restaurants where id=$1", [rid])).rows[0].primary_device_id;
await test("Only an owner or manager pairs a phone, and the till never becomes one", async () => {
  await login(kitchen);
  await assert.rejects(db.query("select public.enroll_phone($1)", [stokPhone]), /Manager required/);
  await login(owner);
  const before = await till();
  await db.query("select public.enroll_phone($1)", [stokPhone]);
  assert.deepEqual(
    (await read("select mode,revoked_at from public.devices where restaurant_id=$1 and id=$2", [rid, stokPhone])).rows,
    [{ mode: "phone", revoked_at: null }],
  );
  await assert.rejects(db.query("select public.enroll_phone($1)", [before]), /till cannot be a phone/);
  assert.equal(await till(), before);
});
await test("Any member links a barcode on a paired phone; a second link moves it; bad input and unpaired devices are refused", async () => {
  await login(kitchen);
  await link(stokPhone, "8991002101234", "rice", "karung");
  assert.deepEqual(await codes(), [{ code: "8991002101234", stock_id: "rice", pack: "karung" }]);
  await link(stokPhone, "8991002101234", "egg");
  assert.deepEqual(await codes(), [{ code: "8991002101234", stock_id: "egg", pack: "" }]);
  await assert.rejects(link(stokPhone, "12", "egg"), /Invalid barcode/);
  await assert.rejects(link(stokPhone, "8991 002", "egg"), /Invalid barcode/);
  await assert.rejects(link(stokPhone, "8991002101234", "nope"), /Unknown stock item/);
  await assert.rejects(link(stokPhone, "8991002101234", "rice", "dus"), /Unknown pack/);
  await assert.rejects(link(randomUUID(), "8991002101234", "rice"), /Device not enrolled/);
  await assert.rejects(db.query("select * from public.barcodes"), /permission denied/);
  await login(outsider);
  await assert.rejects(link(stokPhone, "8991002101234", "rice"), /Device not enrolled/);
  await login(kitchen);
  await db.query("select public.unlink_barcode($1,$2)", [stokPhone, "8991002101234"]);
  await db.query("select public.unlink_barcode($1,$2)", [stokPhone, "8991002101234"]);
  assert.deepEqual(await codes(), []);
  await link(stokPhone, "8991002101234", "rice", "karung");
});
await test("stock_app gives a phone its bahan, barcodes and team; prices only to those who receive; never another store", async () => {
  await login(admin);
  await send(
    opOn(stokPhone, "stock.record", {
      stockId: "rice",
      kind: "purchase",
      qty: 25000000,
      cost: 300000,
      fromDrawer: false,
      reason: "CV Beras, nota 1",
    }),
  );
  const a = await stockApp(stokPhone),
    rice = a.stock.find((s) => s.id === "rice");
  assert.deepEqual(
    [a.restaurantId, a.role, a.store, a.timezone, a.device.enrolled, a.device.mode],
    [rid, "admin", "Warung Uji", "Asia/Jakarta", true, "phone"],
  );
  assert.deepEqual([rice.unit, rice.area, rice.packs[0].name, rice.aliases[0]], ["g", "Dry store", "karung", "nasi"]);
  assert.equal(rice.cost, 300000 / 25000000);
  assert.equal(rice.usual.at(-1), 25000000);
  assert.deepEqual(a.barcodes, [{ code: "8991002101234", stockId: "rice", pack: "karung" }]);
  assert.ok(a.team.some((m) => m.id === kitchen && m.role === "kitchen"));
  await login(kitchen);
  const k = await stockApp(stokPhone);
  assert.ok(k.stock.length > 0 && k.stock.every((s) => s.cost === undefined && s.usual === undefined));
  await login(outsider);
  const o = await stockApp(stokPhone);
  assert.deepEqual([o.restaurantId, o.device.enrolled, o.barcodes.length], [other, false, 0]);
  assert.ok(o.stock.every((s) => s.id !== "rice"));
  await login(owner);
});
await test("A count and a delivery from a paired phone go through apply_operation; crew cannot receive and an unpaired phone is refused", async () => {
  await login(kitchen);
  const id = randomUUID();
  await send(
    opOn(stokPhone, "count.submit", { id, area: "Dry store", lines: [{ stockId: "rice", counted: 1000, reason: "" }] }),
  );
  assert.deepEqual((await read("select status from public.counts where id=$1", [id])).rows, [{ status: "submitted" }]);
  await assert.rejects(
    send(
      opOn(stokPhone, "stock.record", {
        stockId: "rice",
        kind: "purchase",
        qty: 1000,
        cost: 0,
        fromDrawer: false,
        reason: "x",
      }),
    ),
    /Manager permission/,
  );
  await assert.rejects(
    send(
      opOn(randomUUID(), "count.submit", {
        id: randomUUID(),
        area: "Dry store",
        lines: [{ stockId: "rice", counted: 1, reason: "" }],
      }),
    ),
    /Device not enrolled/,
  );
  await login(owner);
});
// More checks live one file per area in scripts/db-checks/qa-*.mjs, so several can be written at once. Each file
// default-exports async (ctx) => {...}. world() gives a check a restaurant of its own, so no check leans on another's state.
async function world(name = "Warung QA", extra = {}) {
  const id = randomUUID(),
    till = randomUUID(),
    people = {},
    names = {};
  for (const role of ["owner", "manager", "admin", "chef", "cashier", "barista", "kitchen", "accountant"])
    names[(people[role] = randomUUID())] = role;
  await read("insert into auth.users select unnest($1::uuid[])", [Object.values(people)]);
  await read("insert into public.restaurants(id,settings) values($1,$2)", [
    id,
    JSON.stringify({ ...settings, name, ...extra }),
  ]);
  for (const [role, user] of Object.entries(people))
    await read("insert into public.memberships values($1,$2,$3,$4,true)", [id, user, role, role]);
  let me = people.owner;
  const as = async (user) => {
    me = user;
    await login(user);
  };
  const opOn = (deviceId, kind, payload, opId = randomUUID()) => ({
    id: opId,
    kind,
    payload,
    actor: me,
    restaurantId: id,
    deviceId,
    occurredAt: new Date().toISOString(),
  });
  const w = { rid: id, till, people, as, opOn, op: (kind, payload, opId) => opOn(till, kind, payload, opId), send };
  await as(people.owner);
  await db.query("select public.enroll_device($1)", [till]);
  await send(
    w.op("catalog.publish", {
      menu: [menu],
      stock: [
        { id: "rice", name: "Beras", unit: "g", threshold: 1000000 },
        { id: "egg", name: "Telur", unit: "pcs", threshold: 1000 },
      ],
    }),
  );
  // An order as the till sends it, like sale() above: w.order(shiftId, [line(menu, 1, 25000)], { subtotal: 25000, discount: 0,
  // service: 0, tax: 0, total: 25000 }). Members are named after their role, and the order names the signed-in one.
  w.order = (shiftId, lines, totals, more = {}) => {
    const o = w.op("order.save", {});
    o.payload = {
      order: {
        id: randomUUID(),
        restaurantId: id,
        shiftId,
        actor: me,
        cashier: names[me],
        revision: 1,
        receiptId: "MJ-" + o.id.toUpperCase(),
        label: "Pager 5",
        mode: "dinein",
        status: "open",
        prep: "new",
        discount: 0,
        discountReason: "",
        settings: { ...settings, name, ...extra },
        createdAt: o.occurredAt,
        updatedAt: o.occurredAt,
        lines,
        totals,
        ...more,
      },
      expectedRevision: 0,
    };
    return o;
  };
  return w;
}
for (const file of (await readdir("scripts/db-checks").catch(() => [])).filter((f) => /^qa-.*\.mjs$/.test(f)).sort()) {
  const { default: run } = await import(`./db-checks/${file}`);
  await run({ db, test, login, read, send, assert, randomUUID, settings, menu, line, world });
}
await login(owner);
// Independent database restoration, never a live environment.
await db.exec("reset role");
const paymentsBefore = (await db.query("select count(*)::int n from public.payments")).rows[0].n;
const dump = await db.dumpDataDir();
const restored = new PGlite({ loadDataDir: dump, extensions: { pgcrypto } });
await test("Separate PostgreSQL restore retains IDs and receipts", async () => {
  const { rows } = await restored.query("select snapshot from public.orders where id=$1", [order.id]);
  assert.deepEqual(rows[0].snapshot, snapshot);
  assert.equal((await restored.query("select count(*)::int n from public.payments")).rows[0].n, paymentsBefore);
});
// Generate table Row types from the migrated PostgreSQL schema (no credentials).
const columns = (
  await db.query(
    "select table_name,column_name,data_type,is_nullable from information_schema.columns where table_schema='public' order by table_name,ordinal_position",
  )
).rows;
let types =
  "// Generated by scripts/test-db.mjs from applied SQL migrations. Do not edit.\nexport type Json = string | number | boolean | null | { [key:string]: Json | undefined } | Json[]\nexport interface Database { public: { Tables: {\n";
for (const table of [...new Set(columns.map((c) => c.table_name))]) {
  types += `  ${table}: { Row: {\n`;
  for (const c of columns.filter((c) => c.table_name === table)) {
    const t =
      c.data_type === "jsonb"
        ? "Json"
        : ["integer", "bigint", "numeric"].includes(c.data_type)
          ? "number"
          : c.data_type === "boolean"
            ? "boolean"
            : "string";
    types += `    ${c.column_name}: ${t}${c.is_nullable === "YES" ? " | null" : ""}\n`;
  }
  types += "  }; Insert: never; Update: never; Relationships: [] }\n";
}
types +=
  "}; Views: Record<string, never>; Functions: { accounting_data: { Args: { from_day: string; to_day: string }; Returns: Json }; apply_operation: { Args: { operation: Json }; Returns: Json }; bootstrap: { Args: { device_id: string }; Returns: Json }; enroll_device: { Args: { device_id: string; mode?: string }; Returns: undefined }; pull: { Args: { since: string }; Returns: Json }; audit_log: { Args: { from_day: string; to_day: string }; Returns: Json }; ledger_remove: { Args: { entry_id: string }; Returns: undefined }; ledger_save: { Args: { entry: Json }; Returns: undefined }; manage_staff: { Args: { target: string; new_role: string; new_active: boolean }; Returns: undefined }; set_approval_pin: { Args: { pin: string }; Returns: undefined }; outlet_transfers: { Args: Record<string, never>; Returns: Json }; approve: { Args: { approver: string; pin: string; action: string; order_id?: string; amount?: number }; Returns: Json }; sales_report: { Args: { from_day: string; to_day: string }; Returns: Json }; set_logo: { Args: { image: string }; Returns: undefined }; request_approval: { Args: { action: string; order_id?: string; amount?: number; what: string }; Returns: string }; approval_request: { Args: { request: string }; Returns: Json }; telegram_code: { Args: Record<string, never>; Returns: string }; telegram_status: { Args: Record<string, never>; Returns: boolean }; telegram_unlink: { Args: Record<string, never>; Returns: undefined }; enroll_phone: { Args: { device_id: string }; Returns: undefined }; link_barcode: { Args: { device_id: string; barcode: string; item: string; pack_name?: string }; Returns: undefined }; unlink_barcode: { Args: { device_id: string; barcode: string }; Returns: undefined }; stock_app: { Args: { device_id: string }; Returns: Json } }; Enums: Record<string, never>; CompositeTypes: Record<string, never> } }\n";
await writeFile("src/lib/database.types.ts", types);
await restored.close();
await db.close();
console.log(
  `\n${passed} PostgreSQL integration checks passed. Auth JWT context emulated; Supabase hosted verification still required.`,
);
// PGlite's shutdown sets the exit code back to 0, so a failed check has to end the run itself.
if (failed) {
  console.error(`${failed} PostgreSQL integration checks FAILED.`);
  process.exit(1);
}
