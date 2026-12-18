// E2E corrección masiva: ventas de Tradicional nueva registradas con Batea que nunca se descontó del Almacén
// pasan a Tradicional antigua según las planchas (vista previa -> aplicar, con ajuste de stock).
import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_NB_PORT || 8099);
const base = `http://127.0.0.1:${port}/api`;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E.");

const server = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
  cwd: new URL("..", import.meta.url),
  env: { ...process.env, PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stderr.on("data", (chunk) => process.stderr.write(chunk));
const pool = new Pool({ connectionString: databaseUrl });

async function call(path, options = {}) {
  const response = await fetch(base + path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}
async function request(path, options = {}) {
  const result = await call(path, options);
  if (!result.ok) throw new Error(`${options.method || "GET"} ${path} -> ${result.status}: ${JSON.stringify(result.body)}`);
  return result.body;
}
async function waitForHealth() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(base + "/healthz")).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("API did not become healthy.");
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function stockOf(id) {
  const result = await pool.query("SELECT stock FROM warehouses WHERE id=$1", [id]);
  return result.rows[0]?.stock || {};
}
async function rulesOf(program) {
  const result = await pool.query(
    "SELECT id,min_quantity,max_quantity,accessory,items,status,sale_mode,repeatable FROM redemption_rules WHERE coalesce(data->>'program','TRADICIONAL')=$1 ORDER BY id",
    [program],
  );
  return result.rows;
}

const admin = { id: "USR-NB-ADMIN", dni: "99996671", name: "NB Admin", role: "ADMIN", status: "ACTIVO", password: "NB-admin-2026" };
const analyst = { id: "USR-NB-ANA", dni: "99996672", name: "NB Analista", role: "ANALISTA", status: "ACTIVO", password: "NB-ana-2026" };
const coordinator = { id: "USR-NB-COO", dni: "99996673", name: "NB Coordinador", role: "COORDINADOR", status: "ACTIVO", password: "NB-coo-2026" };
const promoter = { id: "USR-NB-PROM", dni: "99996674", name: "NB Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "NB-prom-2026" };
const markets = [
  { id: "MKT-NB-AQP", name: "MERCADO SAN CAMILO", region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA", status: "ACTIVO", warehouseId: "ALM-NB-AQP" },
  { id: "MKT-NB-LIMA", name: "MERCADO BT LIMA", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId: "ALM-NB-LIMA" },
];
const clients = markets.map((market, index) => ({
  id: `CLI-NB-${index}`, code: `BT00${index}`, name: `CLIENTE BT ${index}`, category: "MIXTO", marketId: market.id, status: "ACTIVO",
}));
const now = new Date().toISOString();
const products = [
  { sku: "NB-PLANCHA", product: "PANETON TODINNO BT", brand: "TODINNO", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: now },
];
function planchaSale(id, market, client, planchas, extra) {
  return {
    id, promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas, units: planchas * 6, amountSoles: planchas * 72,
    unitPrices: { "NB-PLANCHA": 12 },
    planchaLines: [{ sku: "NB-PLANCHA", product: "PANETON TODINNO BT", units: planchas * 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON TODINNO BT": planchas * 6 },
    finalClientName: "CLIENTE FINAL BT", redemptionCount: 1, planchaAccessory: "NINGUNO",
    receiptPhoto: "/api/bt-boleta.jpg", exchangePhoto: "/api/bt-canje.jpg",
    date: now, updatedAt: now, status: "PENDIENTE",
    ...extra,
  };
}


async function insertLegacySale(id, market, client, planchas, bonus, items) {
  const sale = planchaSale(id, market, client, planchas, {
    canjeProgram: "EXCEPCIONAL_BATEAS", bonus, redemptionItems: items, status: "SINCRONIZADA",
    redemptionRuleSnapshot: { code: "EXB", name: "Tradicional nueva", items: planchas === 1 ? { BATEA: 1 } : { AVENA: 9, SPAGHETTI: 2, BATEA: 1 }, accessory: "NINGUNO", appliedFactor: 1 },
  });
  await pool.query(
    `INSERT INTO sales (id,promoter_id,client_id,market_id,mode,units,amount_soles,sale_date,status,data,record_updated_at)
     VALUES ($1,$2,$3,$4,'PLANCHAS',$5,$6,now(),'SINCRONIZADA',$7,now())`,
    [id, promoter.id, client.id, market.id, planchas * 6, planchas * 72, sale],
  );
}
async function consumeLegacy(warehouseId, saleId, items) {
  const stock = await stockOf(warehouseId);
  for (const [itemId, quantity] of Object.entries(items)) {
    stock[itemId] = Number(stock[itemId] || 0) - quantity;
    const id = `ALM-NB-OLD-${saleId}-${itemId}`;
    await pool.query(
      "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,'CANJE',$3,$4,$5,now(),$6)",
      [id, warehouseId, itemId, -quantity, promoter.id, { id, warehouseId, itemId, quantity: -quantity, kind: "CANJE", referenceId: `SALE:${saleId}` }],
    );
  }
  await pool.query("UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true) WHERE id=$1", [warehouseId, stock]);
}

try {
  await waitForHealth();
  await pool.query("DELETE FROM warehouse_movements WHERE warehouse_id LIKE 'ALM-NB-%'");
  await pool.query("DELETE FROM warehouses WHERE id LIKE 'ALM-NB-%'");
  await pool.query("DELETE FROM sales WHERE id LIKE 'VTA-NB-%'");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { markets, users: [admin, analyst, coordinator, promoter], clients, productPrices: products, categories: [{ id: "MIXTO", name: "MIXTO", status: "ACTIVO", updatedAt: now }] } }),
  });
  const adminHeaders = { "x-admin-dni": admin.dni, "x-admin-key": admin.password };
  const analystHeaders = { "x-admin-dni": analyst.dni, "x-admin-key": analyst.password };
  const coordinatorHeaders = { "x-admin-dni": coordinator.dni, "x-admin-key": coordinator.password };
  for (const [id, location] of [
    ["ALM-NB-AQP", { region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA" }],
    ["ALM-NB-LIMA", { region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA" }],
  ])
    await request("/app-storage/warehouses", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ warehouse: { id, name: `ALMACEN ${id}`, ...location, status: "ACTIVO" } }),
    });
  await request("/app-storage/warehouses/ALM-NB-LIMA/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { AVENA: 100, SPAGHETTI: 50, BATEA: 1 } }) });

  // Ventas como las dejó la app anterior (Batea en el texto, nunca descontada).
  await insertLegacySale("VTA-NB-1", markets[1], clients[1], 1, "1 Batea", {});
  await insertLegacySale("VTA-NB-4", markets[1], clients[1], 4, "9 Avena + 2 Spaghetti + 1 Batea", { AVENA: 9, SPAGHETTI: 2 });
  await consumeLegacy("ALM-NB-LIMA", "VTA-NB-4", { AVENA: 9, SPAGHETTI: 2 });
  await insertLegacySale("VTA-NB-AQP", markets[0], clients[0], 1, "1 Batea", {}); // almacén vacío -> se omite
  // Venta correcta: sí descontó su Batea -> no se toca.
  await insertLegacySale("VTA-NB-OK", markets[1], clients[1], 1, "1 Batea", { BATEA: 1 });
  await consumeLegacy("ALM-NB-LIMA", "VTA-NB-OK", { BATEA: 1 });

  let result = await call("/app-storage/warehouses/regularize-nueva-sin-batea", { method: "POST", headers: coordinatorHeaders, body: "{}" });
  assert(result.status === 403, `Coordinador pudo corregir: ${result.status}`);

  // Vista previa: no cambia nada.
  const preview = await request("/app-storage/warehouses/regularize-nueva-sin-batea", { method: "POST", headers: analystHeaders, body: JSON.stringify({ apply: false }) });
  const ids = preview.sales.map((sale) => sale.id).sort();
  assert(JSON.stringify(ids) === JSON.stringify(["VTA-NB-1", "VTA-NB-4", "VTA-NB-AQP"]), `Vista previa: ${JSON.stringify(ids)}`);
  const p4 = preview.sales.find((sale) => sale.id === "VTA-NB-4");
  assert(p4.after === "12 Avena + 3 Spaghetti" && p4.status === "PENDIENTE", `Vista previa 4 planchas: ${JSON.stringify(p4)}`);
  assert(preview.sales.find((sale) => sale.id === "VTA-NB-1").after === "3 Avena + 1 Spaghetti", "Vista previa 1 plancha");
  let stock = await stockOf("ALM-NB-LIMA");
  assert(Number(stock.AVENA) === 91 && Number(stock.SPAGHETTI) === 48, `La vista previa movió stock: ${JSON.stringify(stock)}`);

  // Aplicar.
  const applied = await request("/app-storage/warehouses/regularize-nueva-sin-batea", { method: "POST", headers: adminHeaders, body: JSON.stringify({ apply: true }) });
  assert(applied.corrected === 2 && applied.skipped === 1, `Aplicar: ${JSON.stringify(applied)}`);
  const skippedRow = applied.sales.find((sale) => sale.id === "VTA-NB-AQP");
  assert(skippedRow.status === "OMITIDA" && /Stock insuficiente/.test(skippedRow.detail), `AQP: ${JSON.stringify(skippedRow)}`);
  stock = await stockOf("ALM-NB-LIMA");
  // 91+9-12-3 = 85 Avena ; 48+2-3-1 = 46 Spaghetti ; Batea intacta (0 tras la venta correcta)
  assert(Number(stock.AVENA) === 85 && Number(stock.SPAGHETTI) === 46 && Number(stock.BATEA) === 0, `Stock tras corregir: ${JSON.stringify(stock)}`);
  const saved = (await pool.query("SELECT id,data,redemption_rule_id FROM sales WHERE id LIKE 'VTA-NB-%' ORDER BY id")).rows;
  const byId = Object.fromEntries(saved.map((row) => [row.id, row]));
  for (const id of ["VTA-NB-1", "VTA-NB-4"]) {
    const data = byId[id].data;
    assert(data.canjeProgram === "TRADICIONAL" && data.planchaAccessory === "NINGUNO" && data.bateaRegularizedFrom?.canjeProgram === "EXCEPCIONAL_BATEAS", `${id}: ${JSON.stringify(data)}`);
    assert(byId[id].redemption_rule_id && data.redemptionRuleId === byId[id].redemption_rule_id, `${id} sin regla`);
  }
  assert(byId["VTA-NB-4"].data.bonus === "12 Avena + 3 Spaghetti" && byId["VTA-NB-4"].data.redemptionItems.AVENA === 12, "VTA-NB-4 canje");
  assert(byId["VTA-NB-AQP"].data.canjeProgram === "EXCEPCIONAL_BATEAS" && byId["VTA-NB-OK"].data.canjeProgram === "EXCEPCIONAL_BATEAS", "Se tocó una venta que no correspondía");
  const legacy = await pool.query("SELECT item_id,quantity FROM inventory_movements WHERE id LIKE 'CAN-VTA-NB-4-%' ORDER BY item_id");
  assert(legacy.rows.map((row) => `${row.item_id}:${Number(row.quantity)}`).join(",") === "AVENA:12,SPAGHETTI:3", `Movimientos CAN: ${JSON.stringify(legacy.rows)}`);

  // Repetir no hace nada más (solo queda la omitida).
  const again = await request("/app-storage/warehouses/regularize-nueva-sin-batea", { method: "POST", headers: adminHeaders, body: JSON.stringify({ apply: true }) });
  assert(again.found === 1 && again.corrected === 0, `Segunda corrida: ${JSON.stringify(again)}`);
  assert(Number((await stockOf("ALM-NB-LIMA")).AVENA) === 85, "La segunda corrida movió stock");

  console.log("E2E NUEVA SIN BATEA OK: vista previa -> aplicar (stock devuelto y descontado como Antigua) -> omite sin stock -> idempotente");
} finally {
  await pool.end().catch(() => undefined);
  server.kill("SIGTERM");
}
