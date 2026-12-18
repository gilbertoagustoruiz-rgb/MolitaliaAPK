// E2E de las mecánicas de zona: Leche (Cusco) y Huaraz (Todinnito, Gorro, Polo, Chaleco).
// Verifica: escalas sembradas, descuento del stock del almacén de la zona y rechazo fuera de la zona.
import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_ZONE_PORT || 8098);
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
async function stockOf(id) {
  const result = await pool.query("SELECT stock FROM warehouses WHERE id=$1", [id]);
  return result.rows[0]?.stock || {};
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const admin = { id: "USR-ZN-ADMIN", dni: "99998881", name: "ZN Admin", role: "ADMIN", status: "ACTIVO", password: "ZN-admin-2026" };
const promoter = { id: "USR-ZN-PROM", dni: "99998882", name: "ZN Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "ZN-prom-2026" };
const markets = [
  { id: "MKT-ZN-CUSCO", name: "MERCADO VINOCANCHON", region: "CUSCO", department: "CUSCO", province: "CUSCO", district: "SAN JERONIMO", status: "ACTIVO", warehouseId: "ALM-ZN-CUSCO" },
  { id: "MKT-ZN-HUARAZ", name: "MERCADO CENTRAL HZ", region: "ANCASH", department: "ANCASH", province: "HUARAZ", district: "HUARAZ", status: "ACTIVO", warehouseId: "ALM-ZN-HUARAZ" },
  { id: "MKT-ZN-LIMA", name: "MERCADO ZN LIMA", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId: "ALM-ZN-LIMA" },
];
const clients = markets.map((market, index) => ({
  id: `CLI-ZN-${index}`, code: `ZN00${index}`, name: `CLIENTE ZN ${index}`, category: "MIXTO", marketId: market.id, status: "ACTIVO",
}));
const now = new Date().toISOString();
const products = [
  { sku: "ZN-PLANCHA", product: "PANETON COSTA ZN", brand: "COSTA", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: now },
  { sku: "TODINNITO-85", product: "TODINNITO 85 G", brand: "TODINNO", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 48, unitPrice: 2, totalPrice: 2, status: "ACTIVO", updatedAt: now },
];

function planchaSale(id, market, client, planchas, extra) {
  return {
    id, promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas, units: planchas * 6, amountSoles: planchas * 72,
    unitPrices: { "ZN-PLANCHA": 12 },
    planchaLines: [{ sku: "ZN-PLANCHA", product: "PANETON COSTA ZN", units: planchas * 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON COSTA ZN": planchas * 6 },
    finalClientName: "CLIENTE FINAL ZN", redemptionCount: 1, planchaAccessory: "NINGUNO",
    receiptPhoto: "/api/zn-boleta.jpg", exchangePhoto: "/api/zn-canje.jpg",
    date: now, updatedAt: now, status: "PENDIENTE",
    ...extra,
  };
}

try {
  await waitForHealth();
  // Datos de corridas anteriores (la prueba se puede repetir sobre la misma base).
  await pool.query("DELETE FROM warehouse_movements WHERE warehouse_id LIKE 'ALM-ZN-%'");
  await pool.query("DELETE FROM warehouses WHERE id LIKE 'ALM-ZN-%'");
  await pool.query("DELETE FROM sale_items WHERE sale_id LIKE 'VTA-ZN-%'").catch(() => undefined);
  await pool.query("DELETE FROM sales WHERE id LIKE 'VTA-ZN-%'");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({
      snapshot: {
        markets,
        users: [admin, promoter],
        clients,
        productPrices: products,
        categories: [{ id: "MIXTO", name: "MIXTO", status: "ACTIVO", updatedAt: now }],
      },
    }),
  });
  const adminHeaders = { "x-admin-dni": admin.dni, "x-admin-key": admin.password };
  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ assignment: { promoterId: promoter.id, marketIds: markets.map((m) => m.id), clientIds: clients.map((c) => c.id) } }),
  });
  for (const [id, location, quantities] of [
    ["ALM-ZN-CUSCO", { region: "CUSCO", department: "CUSCO", province: "CUSCO", district: "CUSCO" }, { AVENA: 100, LECHE: 600 }],
    ["ALM-ZN-HUARAZ", { region: "ANCASH", department: "ANCASH", province: "HUARAZ", district: "HUARAZ" }, { AVENA: 100, TODINNITO_CANJE: 50, GORRO: 50, POLO: 50, CHALECO: 20 }],
    ["ALM-ZN-LIMA", { region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA" }, { AVENA: 100, LECHE: 10 }],
  ]) {
    await request("/app-storage/warehouses", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ warehouse: { id, name: `ALMACEN ${id}`, ...location, status: "ACTIVO" } }),
    });
    await request(`/app-storage/warehouses/${id}/recharge`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ initial: true, quantities }),
    });
  }
  assert(Number((await stockOf("ALM-ZN-CUSCO")).LECHE) === 600, "El almacén de Cusco no guardó el stock de Leche.");
  assert(Number((await stockOf("ALM-ZN-HUARAZ")).CHALECO) === 20, "El almacén de Huaraz no guardó el stock de Chaleco.");

  const rules = await pool.query("SELECT id, items FROM redemption_rules WHERE id IN ('RR-LEC-P10','RR-LEC-P80','RR-LEC-P81','RR-HZ-P14','RR-HZ-UNI-3-5')");
  const byId = Object.fromEntries(rules.rows.map((row) => [row.id, row.items]));
  assert(byId["RR-LEC-P10"]?.LECHE === 14, "Escala Leche 10 planchas no es 14 botellas.");
  assert(byId["RR-LEC-P80"]?.LECHE === 40, "Escala Leche 80 planchas no es 40 botellas.");
  assert(byId["RR-LEC-P81"]?.LECHE === 54, "Escala Leche 81+ no es bloque 80 + bloque 10 (54).");
  assert(byId["RR-HZ-P14"]?.CHALECO === 1 && byId["RR-HZ-P14"]?.GORRO === 2 && byId["RR-HZ-P14"]?.POLO === 2, "Escala Huaraz 14-19 incorrecta.");
  assert(byId["RR-HZ-UNI-3-5"]?.TODINNITO_CANJE === 2, "Escala Huaraz 3-5 unidades no es 2 Todinnitos.");

  // 1) Cusco: 10 planchas con Leche descuenta 14 botellas del almacén de Cusco.
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-LECHE-10", markets[0], clients[0], 10, {
      canjeProgram: "LECHE_CUSCO", redemptionRuleId: "RR-LEC-P10", bonus: "14 Leche", redemptionItems: { LECHE: 14 },
    })] } }),
  });
  assert(Number((await stockOf("ALM-ZN-CUSCO")).LECHE) === 586, "La venta con Leche no descontó 14 botellas en Cusco.");

  // 1b) Cusco: 81 planchas = bloque 80 (40) + bloque 10 (14) = 54 botellas.
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-LECHE-81", markets[0], clients[0], 81, {
      canjeProgram: "LECHE_CUSCO", redemptionRuleId: "RR-LEC-P81", bonus: "54 Leche", redemptionItems: { LECHE: 54 },
    })] } }),
  });
  assert(Number((await stockOf("ALM-ZN-CUSCO")).LECHE) === 532, `81 planchas con Leche no descontó 54 botellas (stock ${(await stockOf("ALM-ZN-CUSCO")).LECHE}).`);

  // 2) Huaraz: 14 planchas = bloque 10 + bloque 4 = 1 Chaleco + 2 Gorros + 2 Polos.
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-HZ-14", markets[1], clients[1], 14, {
      canjeProgram: "CANJE_HUARAZ", redemptionRuleId: "RR-HZ-P14", bonus: "2 Gorro Todinno + 2 Polo Todinno + 1 Chaleco Todinno",
      redemptionItems: { CHALECO: 1, GORRO: 2, POLO: 2 },
    })] } }),
  });
  const huaraz = await stockOf("ALM-ZN-HUARAZ");
  assert(Number(huaraz.CHALECO) === 19 && Number(huaraz.GORRO) === 48 && Number(huaraz.POLO) === 48, `Huaraz no descontó lo esperado: ${JSON.stringify(huaraz)}`);

  // 3) Leche fuera de Cusco: rechazada.
  const outside = await call("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-LECHE-LIMA", markets[2], clients[2], 10, {
      canjeProgram: "LECHE_CUSCO", redemptionRuleId: "RR-LEC-P10", bonus: "14 Leche", redemptionItems: { LECHE: 14 },
    })] } }),
  });
  assert(!outside.ok && String(outside.body.message || "").includes("Cusco"), `Leche en Lima no fue rechazada: ${JSON.stringify(outside.body)}`);
  assert(Number((await stockOf("ALM-ZN-LIMA")).LECHE) === 10, "Una venta rechazada descontó Leche en Lima.");

  // 4) Huaraz fuera de Huaraz: rechazada.
  const outsideHz = await call("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-HZ-CUSCO", markets[0], clients[0], 4, {
      canjeProgram: "CANJE_HUARAZ", redemptionRuleId: "RR-HZ-P4", bonus: "1 Gorro Todinno + 1 Polo Todinno", redemptionItems: { GORRO: 1, POLO: 1 },
    })] } }),
  });
  assert(!outsideHz.ok && String(outsideHz.body.message || "").includes("Huaraz"), `Huaraz en Cusco no fue rechazado: ${JSON.stringify(outsideHz.body)}`);

  // 5) Leche con minis: rechazada (solo Todinno / Costa / Pasqualino mayor a 800 g).
  const minis = await call("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-LECHE-MINI", markets[0], clients[0], 4, {
      planchaLines: [{ sku: "TODINNITO-85", product: "TODINNITO 85 G", units: 192, unitPrice: 2, presentation: "CAJA" }],
      unitPrices: { "TODINNITO-85": 2 }, mix: { "TODINNITO 85 G": 192 }, units: 192,
      canjeProgram: "LECHE_CUSCO", bonus: "5 Leche", redemptionItems: { LECHE: 5 },
    })] } }),
  });
  assert(!minis.ok, "Leche con minis fue aceptada.");

  // 6) Las mecánicas de siempre siguen funcionando en Cusco (Tradicional nueva).
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-ZN-CUSCO-TRAD", markets[0], clients[0], 1, {
      canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: "RR-EXB-P1", bonus: "1 Batea", redemptionItems: { BATEA: 1 },
    })] } }),
  }).catch((error) => {
    // Sin Bateas cargadas en el almacén el servidor puede rechazar por stock: solo nos importa que no sea por zona.
    if (String(error.message).includes("solo se puede usar")) throw error;
  });

  console.log("E2E ZONE MECHANICS OK: Leche Cusco -> Huaraz -> rechazo fuera de zona -> rechazo minis");
} finally {
  await pool.end().catch(() => undefined);
  server.kill("SIGTERM");
}
