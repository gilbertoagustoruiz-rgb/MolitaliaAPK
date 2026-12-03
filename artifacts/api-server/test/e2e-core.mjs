import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_PORT || 8099);
const base = `http://127.0.0.1:${port}/api`;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E.");

const server = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
  cwd: new URL("..", import.meta.url),
  env: { ...process.env, PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (chunk) => process.stdout.write(chunk));
server.stderr.on("data", (chunk) => process.stderr.write(chunk));

const pool = new Pool({ connectionString: databaseUrl });

async function request(path, options = {}) {
  const response = await fetch(base + path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${options.method || "GET"} ${path} -> ${response.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(base + "/healthz");
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("API did not become healthy.");
}

const admin = { id: "USR-E2E-ADMIN", dni: "99999991", name: "E2E Admin", role: "ADMIN", status: "ACTIVO", password: "E2E-admin-2026" };
const promoter = { id: "USR-E2E-PROM", dni: "99999992", name: "E2E Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "E2E-prom-2026" };
const market = { id: "MKT-E2E", name: "MERCADO E2E", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId: "ALM-E2E" };
const client = { id: "CLI-E2E", code: "E2E001", name: "CLIENTE E2E", category: "MIXTO", marketId: market.id, status: "ACTIVO" };
const categories = [
  { id: "MIXTO", name: "MIXTO", status: "ACTIVO", updatedAt: new Date().toISOString() },
];
const products = [
  { sku: "E2E-UNIT", product: "PANETON E2E UNIDAD", brand: "TODINNO", presentation: "BOLSA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 10, totalPrice: 10, status: "ACTIVO", updatedAt: new Date().toISOString() },
  { sku: "E2E-PLANCHA", product: "PANETON E2E PLANCHA", brand: "COSTA", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: new Date().toISOString() },
];

try {
  await waitForHealth();

  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({
      snapshot: {
        markets: [market],
        users: [admin, promoter],
        clients: [client],
        productPrices: products,
        categories,
      },
    }),
  });

  const login = await request("/app-storage/login", {
    method: "POST",
    body: JSON.stringify({ dni: promoter.dni, password: promoter.password }),
  });
  if (login.user?.id !== promoter.id) throw new Error("Login E2E did not return the promoter.");

  const adminHeaders = { "x-admin-dni": admin.dni, "x-admin-key": admin.password };

  const unauthorizedAssignment = await fetch(base + "/app-storage/assignments", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      assignment: {
        promoterId: promoter.id,
        marketIds: [market.id],
        clientIds: [client.id],
      },
    }),
  });
  if (unauthorizedAssignment.status !== 403)
    throw new Error("Unauthenticated assignment update was not rejected.");

  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      assignment: {
        promoterId: promoter.id,
        marketIds: [market.id],
        clientIds: [client.id],
      },
    }),
  });

  await request("/app-storage/admin/users", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      user: {
        id: "USR-E2E-ATT",
        dni: "99999995",
        name: "E2E PROMOTOR MARCACIONES",
        role: "PROMOTOR PERMANENTE",
        roleLabel: "PROMOTOR PERMANENTE",
        marketId: market.id,
        password: "E2E-att-2026",
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      assignment: {
        promoterId: "USR-E2E-ATT",
        marketIds: [market.id],
        clientIds: [client.id],
      },
    }),
  });



  await request("/app-storage/admin/catalog/categories", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "E2E-CAT-UNUSED",
        name: "E2E CATEGORIA SIN USO",
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/admin/catalog/categories/E2E-CAT-UNUSED", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const unusedCategory = await pool.query(
    "SELECT id FROM client_categories WHERE id='E2E-CAT-UNUSED'",
  );
  if (unusedCategory.rows.length)
    throw new Error("Unused category was not physically removed.");

  const duplicateCategoryName = await fetch(base + "/app-storage/admin/catalog/categories", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      record: {
        id: "E2E-CAT-DUP",
        name: "MIXTO",
        status: "ACTIVO",
      },
    }),
  });
  if (duplicateCategoryName.status !== 400)
    throw new Error("Duplicate category name was not rejected.");

  await request("/app-storage/admin/catalog/categories/MIXTO", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const usedCategory = await pool.query(
    "SELECT id,data FROM client_categories WHERE id='MIXTO'",
  );
  if (!usedCategory.rows.length || usedCategory.rows[0]?.data?.status !== "INACTIVO")
    throw new Error("Used category was deleted instead of being marked INACTIVO.");

  await request("/app-storage/admin/catalog/categories", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "MIXTO",
        name: "MIXTO",
        status: "ACTIVO",
      },
    }),
  });


  const createdTemp = await request("/app-storage/admin/clients", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      client: {
        id: "CLI-E2E-TEMP",
        code: "E2ETEMP",
        name: "CLIENTE TEMPORAL",
        phone: "999888777",
        category: "MIXTO",
        marketId: market.id,
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/admin/clients", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      client: {
        id: "CLI-E2E-TEMP",
        code: "E2ETEMP2",
        name: "CLIENTE TEMPORAL EDITADO",
        phone: "999111222",
        category: "MIXTO",
        marketId: market.id,
        status: "ACTIVO",
      },
    }),
  });
  const editedClient = await pool.query(
    "SELECT code,name,data FROM clients WHERE id='CLI-E2E-TEMP'",
  );
  if (
    editedClient.rows[0]?.code !== createdTemp.client.code ||
    editedClient.rows[0]?.name !== "CLIENTE TEMPORAL EDITADO"
  )
    throw new Error("Client edit did not persist.");

  const concurrentClients = await Promise.all(["CLI-E2E-TEMP-2", "CLI-E2E-TEMP-3"].map(id =>
    request("/app-storage/admin/clients", {
      method: "POST", headers: adminHeaders,
      body: JSON.stringify({client: {id, code: createdTemp.client.code, name: id, category: "MIXTO", marketId: market.id, status: "ACTIVO"}}),
    })
  ));
  if (new Set([createdTemp.client.code, ...concurrentClients.map(x => x.client.code)]).size !== 3)
    throw new Error("Concurrent client creation reused a code.");
  for (const id of ["CLI-E2E-TEMP-2", "CLI-E2E-TEMP-3"])
    await request("/app-storage/admin/clients/" + id, {method: "DELETE", headers: adminHeaders});

  await request("/app-storage/admin/clients/CLI-E2E-TEMP", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const deletedTempClient = await pool.query(
    "SELECT id FROM clients WHERE id='CLI-E2E-TEMP'",
  );
  if (deletedTempClient.rows.length)
    throw new Error("Unused client was not deleted.");


  await request("/app-storage/admin/users", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      user: {
        id: "USR-E2E-USER-EDIT",
        dni: "99999993",
        name: "E2E COORDINADOR",
        role: "COORDINADOR",
        roleLabel: "COORDINADOR",
        marketId: market.id,
        password: "E2E-user-2026",
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      assignment: {
        promoterId: "USR-E2E-USER-EDIT",
        promoterDni: "99999993",
        marketIds: [market.id],
        clientIds: [client.id],
        updatedAt: new Date().toISOString(),
      },
    }),
  });

  await request("/app-storage/admin/records/users/USR-E2E-USER-EDIT", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "USR-E2E-USER-EDIT",
        dni: "99999994",
        name: "E2E COORDINADOR",
        role: "COORDINADOR",
        roleLabel: "COORDINADOR",
        marketId: market.id,
        status: "ACTIVO",
        password: "",
      },
    }),
  });
  const updatedAssignmentDni = await pool.query(
    "SELECT promoter_dni FROM assignments WHERE promoter_id='USR-E2E-USER-EDIT'",
  );
  if (updatedAssignmentDni.rows[0]?.promoter_dni !== "99999994")
    throw new Error("User DNI edit did not update assignment promoter_dni.");

  const duplicateDniEdit = await fetch(
    base + "/app-storage/admin/records/users/USR-E2E-USER-EDIT",
    {
      method: "PUT",
      headers: { "content-type": "application/json", ...adminHeaders },
      body: JSON.stringify({
        record: {
          id: "USR-E2E-USER-EDIT",
          dni: admin.dni,
          name: "E2E COORDINADOR",
          role: "COORDINADOR",
          marketId: market.id,
          status: "ACTIVO",
        },
      }),
    },
  );
  if (duplicateDniEdit.status !== 409)
    throw new Error("Duplicate DNI edit was not rejected.");

  await request("/app-storage/admin/records/users/USR-E2E-USER-EDIT", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "USR-E2E-USER-EDIT",
        dni: "99999994",
        name: "E2E ANALISTA TEMP",
        role: "ANALISTA",
        roleLabel: "ANALISTA",
        status: "ACTIVO",
        password: "",
      },
    }),
  });
  const removedAssignment = await pool.query(
    "SELECT promoter_id FROM assignments WHERE promoter_id='USR-E2E-USER-EDIT'",
  );
  if (removedAssignment.rows.length)
    throw new Error("Assignment remained after user changed to non-zone role.");

  await request("/app-storage/admin/records/users/USR-E2E-USER-EDIT", {
    method: "DELETE",
    headers: adminHeaders,
  });

  await request("/app-storage/warehouses", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ warehouse: { id: "ALM-E2E", name: "ALMACEN E2E", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO" } }),
  });
  await request("/app-storage/warehouses/ALM-E2E/recharge", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ initial: true, quantities: { PANETON_900G: 10, PANETON_85G: 10, AVENA: 1000, BATEA: 20, MANDIL: 20, SPAGHETTI: 1000 } }),
  });

  await request("/app-storage/warehouses", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      warehouse: {
        id: "ALM-E2E-DEST",
        name: "ALMACEN E2E DESTINO",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
        status: "ACTIVO",
      },
    }),
  });

  const sourceBeforeTransfer = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  await request("/app-storage/transfers", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      transfer: {
        id: "TRS-E2E",
        sourceWarehouseId: "ALM-E2E",
        destinationWarehouseId: "ALM-E2E-DEST",
        items: { AVENA: 5 },
        note: "E2E traslado",
        date: new Date().toISOString(),
      },
    }),
  });
  const sourceAfterTransfer = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const destinationAfterTransfer = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E-DEST'",
  );
  if (
    Number(sourceAfterTransfer.rows[0].stock.AVENA) !==
      Number(sourceBeforeTransfer.rows[0].stock.AVENA) - 5 ||
    Number(destinationAfterTransfer.rows[0].stock.AVENA) !== 5
  )
    throw new Error("Warehouse transfer did not move stock exactly once.");

  const duplicateTransfer = await fetch(base + "/app-storage/transfers", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      transfer: {
        id: "TRS-E2E",
        sourceWarehouseId: "ALM-E2E",
        destinationWarehouseId: "ALM-E2E-DEST",
        items: { AVENA: 5 },
        note: "E2E traslado duplicado",
        date: new Date().toISOString(),
      },
    }),
  });
  if (duplicateTransfer.status !== 409)
    throw new Error("Duplicate warehouse transfer ID was not rejected.");

  await request("/app-storage/transfers/TRS-E2E", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      transfer: {
        sourceWarehouseId: "ALM-E2E",
        destinationWarehouseId: "ALM-E2E-DEST",
        items: { AVENA: 3 },
        note: "E2E traslado editado",
        date: new Date().toISOString(),
      },
    }),
  });
  const sourceAfterTransferEdit = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const destinationAfterTransferEdit = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E-DEST'",
  );
  if (
    Number(sourceAfterTransferEdit.rows[0].stock.AVENA) !==
      Number(sourceBeforeTransfer.rows[0].stock.AVENA) - 3 ||
    Number(destinationAfterTransferEdit.rows[0].stock.AVENA) !== 3
  )
    throw new Error("Warehouse transfer edit did not reverse and reapply stock correctly.");

  const duplicateWarehouseResponse = await fetch(base + "/app-storage/warehouses", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      warehouse: {
        id: "ALM-E2E-DUP",
        name: "ALMACEN E2E",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
        status: "ACTIVO",
      },
    }),
  });
  if (duplicateWarehouseResponse.status !== 409)
    throw new Error("Duplicate warehouse name was not rejected.");

  const deactivateLinkedWarehouse = await fetch(base + "/app-storage/warehouses", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      warehouse: {
        id: "ALM-E2E",
        name: "ALMACEN E2E",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
        status: "INACTIVO",
      },
    }),
  });
  if (!deactivateLinkedWarehouse.ok)
    throw new Error("Linked warehouse deactivation failed.");
  const inactiveWarehouse = await pool.query("SELECT status,stock FROM warehouses WHERE id='ALM-E2E'");
  if (inactiveWarehouse.rows[0].status !== "INACTIVO" ||
      Number(inactiveWarehouse.rows[0].stock.AVENA) !== Number(sourceAfterTransferEdit.rows[0].stock.AVENA))
    throw new Error("Warehouse deactivation changed stock or did not persist status.");
  await request("/app-storage/warehouses", {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({warehouse:{id:"ALM-E2E",name:"ALMACEN E2E",region:"LIMA",department:"LIMA",province:"LIMA",district:"LIMA",status:"ACTIVO"}}),
  });
  const reactivatedWarehouse = await pool.query("SELECT status,stock FROM warehouses WHERE id='ALM-E2E'");
  if (reactivatedWarehouse.rows[0].status !== "ACTIVO" ||
      Number(reactivatedWarehouse.rows[0].stock.AVENA) !== Number(sourceAfterTransferEdit.rows[0].stock.AVENA))
    throw new Error("Warehouse reactivation changed stock or did not persist status.");

  const deleteOperationalWarehouse = await fetch(base + "/app-storage/warehouses/ALM-E2E", {
    method: "DELETE",
    headers: adminHeaders,
  });
  if (deleteOperationalWarehouse.status !== 409)
    throw new Error("Operational warehouse deletion was not blocked.");

  await request("/app-storage/warehouses", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      warehouse: {
        id: "ALM-E2E-EMPTY",
        name: "ALMACEN E2E VACIO",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/warehouses/ALM-E2E-EMPTY", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const deletedEmptyWarehouse = await pool.query(
    "SELECT id FROM warehouses WHERE id='ALM-E2E-EMPTY'",
  );
  if (deletedEmptyWarehouse.rows.length)
    throw new Error("Empty warehouse was not deleted.");


  await request("/app-storage/admin/markets", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      market: {
        id: "MKT-E2E-EDIT",
        name: "Mercado E2E Editable",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
      },
    }),
  });
  const duplicateMarketName = await fetch(base + "/app-storage/admin/markets", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      market: {
        id: "MKT-E2E-DUP",
        name: "Mercado E2E Editable",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
      },
    }),
  });
  if (duplicateMarketName.status !== 409)
    throw new Error("Duplicate market name was not rejected.");

  await request("/app-storage/admin/records/markets/MKT-E2E-EDIT", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "MKT-E2E-EDIT",
        name: "MERCADO E2E EDITADO",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
        warehouseId: "ALM-E2E",
        status: "ACTIVO",
      },
    }),
  });
  const editedMarketSnapshot = await request("/app-storage");
  const editedMarket = editedMarketSnapshot.snapshot.markets.find(
    (item) => item.id === "MKT-E2E-EDIT",
  );
  if (editedMarket?.warehouseId !== "ALM-E2E")
    throw new Error("Market edit did not persist warehouseId.");

  await pool.query(
    `INSERT INTO clients(id,code,name,market_id,status,data,record_updated_at)
     VALUES('CLI-E2E-MARKET-GUARD','CLI-E2E-GUARD','CLIENTE GUARD','MKT-E2E-EDIT','ACTIVO',
       '{"id":"CLI-E2E-MARKET-GUARD","code":"CLI-E2E-GUARD","name":"CLIENTE GUARD","marketId":"MKT-E2E-EDIT","status":"ACTIVO"}'::jsonb,now())`,
  );
  const guardedDelete = await fetch(base + "/app-storage/admin/markets/MKT-E2E-EDIT", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const guardedDeleteBody = await guardedDelete.json().catch(() => ({}));
  if (guardedDelete.status !== 409)
    throw new Error(
      `Market deletion with related records was not blocked: ${guardedDelete.status} ${JSON.stringify(guardedDeleteBody)}`,
    );
  const guardedClient = await pool.query(
    "SELECT id FROM clients WHERE id='CLI-E2E-MARKET-GUARD'",
  );
  if (!guardedClient.rows.length)
    throw new Error("Guarded market deletion removed related client data.");

  await request("/app-storage/admin/markets", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      market: {
        id: "MKT-E2E-OTHER",
        name: "MERCADO E2E OTRO",
        region: "LIMA",
        department: "LIMA",
        province: "LIMA",
        district: "LIMA",
      },
    }),
  });
  await request("/app-storage/admin/clients", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      client: {
        id: "CLI-E2E-OTHER",
        code: "E2EOTHER",
        name: "CLIENTE OTRO MERCADO",
        category: "MIXTO",
        marketId: "MKT-E2E-OTHER",
        status: "ACTIVO",
      },
    }),
  });

  const invalidCrossMarketAssignment = await fetch(base + "/app-storage/assignments", {
    method: "POST",
    headers: { "content-type": "application/json", ...adminHeaders },
    body: JSON.stringify({
      assignment: {
        promoterId: promoter.id,
        marketIds: [market.id],
        clientIds: ["CLI-E2E-OTHER"],
      },
    }),
  });
  if (invalidCrossMarketAssignment.status !== 409)
    throw new Error("Assignment accepted a client from a non-selected market.");

  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({
      snapshot: {
        assignments: [{
          promoterId: promoter.id,
          promoterDni: promoter.dni,
          marketIds: ["MKT-E2E-OTHER"],
          clientIds: ["CLI-E2E-OTHER"],
          updatedAt: new Date(Date.now() + 999999).toISOString(),
        }],
      },
    }),
  });
  const assignmentAfterGenericSync = await pool.query(
    "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1",
    [promoter.id],
  );
  if (
    assignmentAfterGenericSync.rows[0]?.market_ids?.[0] !== market.id ||
    assignmentAfterGenericSync.rows[0]?.client_ids?.[0] !== client.id
  )
    throw new Error("Generic sync was able to overwrite official assignments.");

  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      assignment: {
        promoterId: promoter.id,
        marketIds: [],
        clientIds: [],
      },
    }),
  });
  const clearedAssignment = await pool.query(
    "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1",
    [promoter.id],
  );
  if (
    clearedAssignment.rows[0]?.market_ids?.length ||
    clearedAssignment.rows[0]?.client_ids?.length
  )
    throw new Error("Assignment clear did not persist empty coverage.");
  const clearedPromoterUser = await pool.query(
    "SELECT data FROM users WHERE id=$1",
    [promoter.id],
  );
  if (clearedPromoterUser.rows[0]?.data?.marketId)
    throw new Error("Clearing assignment left stale user.marketId fallback.");

  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      assignment: {
        promoterId: promoter.id,
        marketIds: [market.id],
        clientIds: [client.id],
      },
    }),
  });



  const offlineBase = Date.now() - 60_000;
  const offlineEntryDate = new Date(offlineBase).toISOString();
  const offlineExitDate = new Date(offlineBase + 30_000).toISOString();
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({
      snapshot: {
        attendance: [
          {
            id: "ATT-E2E-OFFLINE-OUT",
            promoterId: "USR-E2E-ATT",
            promoterDni: "99999995",
            clientId: client.id,
            marketId: market.id,
            type: "SALIDA",
            photo: "/api/e2e-offline-out.jpg",
            date: offlineExitDate,
            status: "PENDIENTE",
          },
          {
            id: "ATT-E2E-OFFLINE-IN",
            promoterId: "USR-E2E-ATT",
            promoterDni: "99999995",
            clientId: client.id,
            marketId: market.id,
            type: "ENTRADA",
            photo: "/api/e2e-offline-in.jpg",
            date: offlineEntryDate,
            status: "PENDIENTE",
          },
        ],
      },
    }),
  });
  const offlineAttendance = await pool.query(
    "SELECT id,event_type FROM attendance WHERE id IN ('ATT-E2E-OFFLINE-IN','ATT-E2E-OFFLINE-OUT') ORDER BY event_date",
  );
  if (
    offlineAttendance.rows.length !== 2 ||
    offlineAttendance.rows[0]?.event_type !== "ENTRADA" ||
    offlineAttendance.rows[1]?.event_type !== "SALIDA"
  )
    throw new Error("Offline attendance was not processed in chronological order.");

  const invalidAttendanceCoverage = await fetch(base + "/app-storage/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      snapshot: {
        attendance: [{
          id: "ATT-E2E-INVALID-COVERAGE",
          promoterId: "USR-E2E-ATT",
          promoterDni: "99999995",
          clientId: "CLI-E2E-OTHER",
          marketId: "MKT-E2E-OTHER",
          type: "ENTRADA",
          photo: "/api/e2e-invalid.jpg",
          date: new Date(offlineBase + 60_000).toISOString(),
          status: "PENDIENTE",
        }],
      },
    }),
  });
  if (invalidAttendanceCoverage.ok)
    throw new Error("Attendance outside promoter coverage was accepted.");
  const isolatedSale = {
    id: "VTA-E2E-INDEPENDENT-SYNC",
    promoterId: promoter.id,
    clientId: client.id,
    marketId: market.id,
    mode: "UNIDADES",
    units: 1,
    amountSoles: 24,
    unitPrices: { "E2E-UNIT": 24 },
    mix: { E2E: 1 },
    receiptPhoto: "/api/e2e-independent-sale.jpg",
    date: new Date(offlineBase + 90_000).toISOString(),
    updatedAt: new Date(offlineBase + 90_000).toISOString(),
    status: "PENDIENTE",
  };
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [isolatedSale] } }),
  });
  const isolatedSaleRow = await pool.query(
    "SELECT status,data FROM sales WHERE id='VTA-E2E-INDEPENDENT-SYNC'",
  );
  if (
    isolatedSaleRow.rows[0]?.status !== "SINCRONIZADA" ||
    isolatedSaleRow.rows[0]?.data?.status !== "SINCRONIZADA"
  )
    throw new Error(
      "A valid sale did not synchronize independently after an invalid attendance record.",
    );


    const now = new Date().toISOString();
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { attendance: [{ id: "ATT-E2E-IN", promoterId: promoter.id, promoterDni: promoter.dni, clientId: client.id, marketId: market.id, type: "ENTRADA", photo: "/api/e2e.jpg", date: now, status: "PENDIENTE" }] } }),
  });

  const noCredentials = await fetch(base + "/app-storage/promoter/attendance");
  if (noCredentials.status !== 401)
    throw new Error("Attendance endpoint allowed unauthenticated access.");
  const invalidCredentials = await fetch(base + "/app-storage/promoter/attendance", {
    headers: { "x-promoter-dni": promoter.dni, "x-promoter-key": "wrong-key" },
  });
  if (invalidCredentials.status !== 403)
    throw new Error("Attendance endpoint accepted an incorrect password.");
  const ownAttendance = await request("/app-storage/promoter/attendance", {
    headers: { "x-promoter-dni": promoter.dni, "x-promoter-key": promoter.password },
  });
  if (!ownAttendance.attendance.some((entry) => entry.id === "ATT-E2E-IN"))
    throw new Error("Authenticated promoter cannot recover synchronized attendance.");
  if (ownAttendance.attendance.some((entry) => entry.promoterId !== promoter.id))
    throw new Error("Attendance endpoint leaked another promoter's data.");

  const unitSale = {
    id: "VTA-E2E-UNIT", promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "UNIDADES", units: 2, amountSoles: 20, weightKg: 1.8,
    unitPrices: { "E2E-UNIT": 10 }, presentation: "BOLSA", mix: { TODINNO: 2 },
    bonus: "CANJE_AVENA_1", finalClientName: "CLIENTE FINAL E2E", redemptionCount: 1, redemptionItems: { AVENA: 1, BATEA: 0, MANDIL: 0, SPAGHETTI: 0 },
    receiptPhoto: "/api/e2e-unit.jpg", exchangePhoto: "/api/e2e-canje.jpg", date: now, updatedAt: now, status: "PENDIENTE",
  };
  const invalidCanjeSale = {
    ...unitSale,
    id: "VTA-E2E-CANJE-SIN-CLIENTE",
    finalClientName: "",
  };
  const invalidCanjeResponse = await fetch(base + "/app-storage/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ snapshot: { sales: [invalidCanjeSale] } }),
  });
  const invalidCanjeBody = await invalidCanjeResponse.json().catch(() => ({}));
  if (invalidCanjeResponse.ok)
    throw new Error("A canje sale without finalClientName was accepted.");
  if (!String(invalidCanjeBody.message || "").includes("Nombre Cliente Final"))
    throw new Error("Missing final client rejection did not return the expected message.");

  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [unitSale] } }) });
  // Una respuesta compacta debe confirmar el ID y no duplicar canjes
  // ni descontar inventario cuando se reintenta la misma venta.
  const stockBeforeRetry = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const compactSaleResult = await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [unitSale] }, compactSale: true }),
  });
  if (compactSaleResult.snapshot?.sales?.length !== 1 ||
      compactSaleResult.snapshot.sales[0].id !== unitSale.id ||
      compactSaleResult.snapshot.sales[0].status !== "SINCRONIZADA")
    throw new Error("Compact sale sync did not confirm the original sale ID.");
  if (compactSaleResult.snapshot.attendance ||
      compactSaleResult.snapshot.clients ||
      compactSaleResult.snapshot.markets)
    throw new Error("Compact sale sync returned unrelated collections.");
  const duplicateSale = await pool.query(
    "SELECT COUNT(*)::int AS count FROM sales WHERE id=$1", [unitSale.id],
  );
  if (duplicateSale.rows[0].count !== 1)
    throw new Error("Retry duplicated the sale.");
  const stockAfterRetry = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  if (JSON.stringify(stockBeforeRetry.rows[0].stock) !==
      JSON.stringify(stockAfterRetry.rows[0].stock))
    throw new Error("Retry changed warehouse stock for the same sale.");


  const canjeEditSale = {
    ...unitSale,
    id: "VTA-E2E-CANJE-EDIT",
    updatedAt: new Date(Date.now() + 1000).toISOString(),
  };
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [canjeEditSale] } }),
  });
  const canjeEditStockBefore = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const canjeEditAvenaBefore = Number(canjeEditStockBefore.rows[0].stock.AVENA);

  const canjeRemovedSale = {
    ...canjeEditSale,
    bonus: "",
    finalClientName: "",
    redemptionCount: 0,
    redemptionItems: {},
    exchangePhoto: "",
    updatedAt: new Date(Date.now() + 2000).toISOString(),
  };
  await request("/app-storage/admin/sales/VTA-E2E-CANJE-EDIT", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ sale: canjeRemovedSale }),
  });
  const canjeEditStockAfter = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const canjeEditAvenaAfter = Number(canjeEditStockAfter.rows[0].stock.AVENA);
  if (canjeEditAvenaAfter !== canjeEditAvenaBefore + 1)
    throw new Error("Removing only the canje did not restore warehouse stock exactly once.");

  const canjeSaleStillExists = await pool.query(
    "SELECT id,data FROM sales WHERE id='VTA-E2E-CANJE-EDIT'",
  );
  if (!canjeSaleStillExists.rows.length)
    throw new Error("Removing a canje deleted the sale.");
  if (String(canjeSaleStillExists.rows[0]?.data?.bonus || ""))
    throw new Error("Canje remained attached after sale edit.");

  await request("/app-storage/admin/sales/VTA-E2E-CANJE-EDIT", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      sale: {
        ...canjeRemovedSale,
        updatedAt: new Date(Date.now() + 3000).toISOString(),
      },
    }),
  });
  const canjeEditStockRepeated = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  if (Number(canjeEditStockRepeated.rows[0].stock.AVENA) !== canjeEditAvenaAfter)
    throw new Error("Repeated canje removal restored warehouse stock more than once.");

  const legacyCanjeDelete = await fetch(
    base + "/app-storage/admin/canjes/sale/VTA-E2E-CANJE-EDIT",
    { method: "DELETE", headers: adminHeaders },
  );
  if (legacyCanjeDelete.status !== 409)
    throw new Error("Legacy canje deletion route is still active.");


  const planchaSale = {
    id: "VTA-E2E-PLANCHA", promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas: 1, units: 6, amountSoles: 72,
    unitPrices: { "E2E-PLANCHA": 12 },
    planchaLines: [{ sku: "E2E-PLANCHA", product: "PANETON E2E PLANCHA", units: 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON E2E PLANCHA": 6 }, receiptPhoto: "/api/e2e-plancha.jpg", date: now, updatedAt: now, status: "PENDIENTE",
  };
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale] } }) });

  const tradeSale = {
    ...planchaSale, id: "VTA-E2E-TRADE", planchas: 81, units: 486, amountSoles: 5832,
    planchaLines: [{ sku: "E2E-PLANCHA", product: "PANETON E2E PLANCHA", units: 486, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON E2E PLANCHA": 486 },
  };
  const invalidTradeCoverage = await fetch(base + "/app-storage/trade-approvals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "TRD-E2E-INVALID-COVERAGE",
      sale: {
        ...tradeSale,
        id: "VTA-E2E-TRADE-INVALID-COVERAGE",
        clientId: "CLI-E2E-OTHER",
      },
    }),
  });
  if (invalidTradeCoverage.status !== 409)
    throw new Error("Trade request accepted a client outside promoter coverage.");

  const rejectionRequest = await request("/app-storage/trade-approvals", {
    method: "POST",
    body: JSON.stringify({
      id: "TRD-E2E-REJECT",
      sale: {
        ...tradeSale,
        id: "VTA-E2E-TRADE-REJECT",
      },
    }),
  });
  if (rejectionRequest.approval?.status !== "PENDIENTE")
    throw new Error("Trade rejection test request was not pending.");
  await request("/app-storage/trade-approvals/TRD-E2E-REJECT/resolve", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ decision: "RECHAZADA" }),
  });
  const rejectedSale = await pool.query(
    "SELECT id FROM sales WHERE id='VTA-E2E-TRADE-REJECT'",
  );
  if (rejectedSale.rows.length)
    throw new Error("Rejected Trade request created a sale.");

  const resolveRejectedAgain = await fetch(
    base + "/app-storage/trade-approvals/TRD-E2E-REJECT/resolve",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...adminHeaders },
      body: JSON.stringify({ decision: "APROBADA" }),
    },
  );
  if (resolveRejectedAgain.status !== 409)
    throw new Error("Resolved Trade request was allowed to resolve again.");

  const approval = await request("/app-storage/trade-approvals", {
    method: "POST",
    body: JSON.stringify({ id: "TRD-E2E", sale: tradeSale }),
  });
  if (approval.approval?.status !== "PENDIENTE") throw new Error("Trade request was not pending.");
  const duplicateTradeRequest = await fetch(base + "/app-storage/trade-approvals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "TRD-E2E-DUPLICATE-ID",
      sale: tradeSale,
    }),
  });
  if (duplicateTradeRequest.status !== 409)
    throw new Error("Duplicate Trade request for the same sale was not rejected.");
  await request("/app-storage/trade-approvals/TRD-E2E/resolve", {
    method: "POST", headers: adminHeaders, body: JSON.stringify({ decision: "APROBADA" }),
  });
  const resolveApprovedAgain = await fetch(
    base + "/app-storage/trade-approvals/TRD-E2E/resolve",
    {
      method: "POST",
      headers: { "content-type": "application/json", ...adminHeaders },
      body: JSON.stringify({ decision: "APROBADA" }),
    },
  );
  if (resolveApprovedAgain.status !== 409)
    throw new Error("Approved Trade request was allowed to resolve twice.");
  const approvedSaleCount = await pool.query(
    "SELECT COUNT(*)::int AS count FROM sales WHERE id='VTA-E2E-TRADE'",
  );
  if (Number(approvedSaleCount.rows[0]?.count) !== 1)
    throw new Error("Trade approval did not create exactly one sale.");

  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({
      snapshot: {
        movements: [{
          id: "DEG-E2E",
          marketId: market.id,
          kind: "DEGUSTACION",
          degustacionProductId: "PANETON_85G",
          degustacionProductLabel: "Panetón 85 g",
          quantity: 1,
          actorId: promoter.id,
          promoterId: promoter.id,
          actorName: promoter.name,
          date: now,
          updatedAt: now,
          status: "PENDIENTE",
        }],
        closures: [{
          id: "CLOSE-E2E",
          promoterId: promoter.id,
          marketId: market.id,
          clientId: client.id,
          tastingUsed: 1,
          tasting900g: 0,
          tasting85g: 1,
          leads: 10,
          closureType: "MANUAL",
          date: now,
          updatedAt: now,
          status: "PENDIENTE",
        }],
      },
    }),
  });

  await pool.query(
    `INSERT INTO attendance
      (id,promoter_id,client_id,market_id,event_type,event_date,status,photo,data,record_updated_at)
     VALUES
      ('ATT-E2E-LINKED-OUT',$1,$2,$3,'SALIDA',$4,'SINCRONIZADA','/api/e2e-linked-out.jpg',
       jsonb_build_object(
         'id','ATT-E2E-LINKED-OUT',
         'promoterId',$1::text,
         'promoterDni',$5::text,
         'clientId',$2::text,
         'marketId',$3::text,
         'type','SALIDA',
         'photo','/api/e2e-linked-out.jpg',
         'date',($4::timestamptz)::text,
         'status','SINCRONIZADA'
       ),
       $4::timestamptz)`,
    [promoter.id, client.id, market.id, now, promoter.dni],
  );
  const deleteLinkedExit = await fetch(
    base + "/app-storage/admin/records/attendance/ATT-E2E-LINKED-OUT",
    {
      method: "DELETE",
      headers: adminHeaders,
    },
  );
  const deleteLinkedExitBody = await deleteLinkedExit.json().catch(() => ({}));
  if (deleteLinkedExit.status !== 409)
    throw new Error(
      `Linked SALIDA with degustacion was not protected: ${deleteLinkedExit.status} ${JSON.stringify(deleteLinkedExitBody)}`,
    );
  const linkedExitStillExists = await pool.query(
    "SELECT id FROM attendance WHERE id='ATT-E2E-LINKED-OUT'",
  );
  if (!linkedExitStillExists.rows.length)
    throw new Error("Protected linked SALIDA was deleted.");

  const tastingStockAfter85 = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  const stock85AfterCreate = Number(tastingStockAfter85.rows[0].stock.PANETON_85G);
  const stock900AfterCreate = Number(tastingStockAfter85.rows[0].stock.PANETON_900G);

  await request("/app-storage/admin/degustaciones/movement/DEG-E2E", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        id: "DEG-E2E",
        degustacionProductId: "PANETON_900G",
        quantity: 2,
      },
    }),
  });

  const tastingStockAfterEdit = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  if (Number(tastingStockAfterEdit.rows[0].stock.PANETON_85G) !== stock85AfterCreate + 1)
    throw new Error("Editing degustacion did not restore previous 85g stock.");
  if (Number(tastingStockAfterEdit.rows[0].stock.PANETON_900G) !== stock900AfterCreate - 2)
    throw new Error("Editing degustacion did not consume new 900g stock.");

  const closureAfterTastingEdit = await pool.query(
    "SELECT tasting_used,leads,data FROM session_closures WHERE id='CLOSE-E2E'",
  );
  if (
    Number(closureAfterTastingEdit.rows[0]?.tasting_used) !== 2 ||
    Number(closureAfterTastingEdit.rows[0]?.leads) !== 160 ||
    Number(closureAfterTastingEdit.rows[0]?.data?.tasting900g) !== 2 ||
    Number(closureAfterTastingEdit.rows[0]?.data?.tasting85g) !== 0
  )
    throw new Error("Degustacion edit did not recalculate closure/contact totals.");

  await request("/app-storage/admin/degustaciones/movement/DEG-E2E", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const tastingStockAfterDelete = await pool.query(
    "SELECT stock FROM warehouses WHERE id='ALM-E2E'",
  );
  if (Number(tastingStockAfterDelete.rows[0].stock.PANETON_900G) !== stock900AfterCreate)
    throw new Error("Deleting degustacion did not restore 900g stock.");

  const closureAfterTastingDelete = await pool.query(
    "SELECT tasting_used,leads,data FROM session_closures WHERE id='CLOSE-E2E'",
  );
  if (
    Number(closureAfterTastingDelete.rows[0]?.tasting_used) !== 0 ||
    Number(closureAfterTastingDelete.rows[0]?.leads) !== 0 ||
    Number(closureAfterTastingDelete.rows[0]?.data?.tasting900g) !== 0 ||
    Number(closureAfterTastingDelete.rows[0]?.data?.tasting85g) !== 0
  )
    throw new Error("Deleting degustacion did not clear closure/contact totals.");


  await pool.query(
    "UPDATE sales SET data=jsonb_set(data,'{status}','\"PENDIENTE\"'::jsonb) WHERE id='VTA-E2E-PLANCHA'",
  );
  const deleteClientWithHistory = await fetch(
    base + "/app-storage/admin/clients/" + client.id,
    {
      method: "DELETE",
      headers: adminHeaders,
    },
  );
  const deleteClientWithHistoryBody = await deleteClientWithHistory.json().catch(() => ({}));
  if (deleteClientWithHistory.status !== 409)
    throw new Error(
      `Client with history deletion was not blocked: ${deleteClientWithHistory.status} ${JSON.stringify(deleteClientWithHistoryBody)}`,
    );
  const clientStillExists = await pool.query("SELECT id FROM clients WHERE id=$1", [client.id]);
  if (!clientStillExists.rows.length)
    throw new Error("Client with historical records was deleted.");

  const deletePromoterWithHistory = await fetch(
    base + "/app-storage/admin/records/users/" + promoter.id,
    {
      method: "DELETE",
      headers: adminHeaders,
    },
  );
  const deletePromoterWithHistoryBody = await deletePromoterWithHistory.json().catch(() => ({}));
  if (deletePromoterWithHistory.status !== 409)
    throw new Error(
      `Promoter with history deletion was not blocked: ${deletePromoterWithHistory.status} ${JSON.stringify(deletePromoterWithHistoryBody)}`,
    );
  const promoterStillExists = await pool.query("SELECT id FROM users WHERE id=$1", [promoter.id]);
  if (!promoterStillExists.rows.length)
    throw new Error("Promoter with historical records was deleted.");

  const snapshot = await request("/app-storage");
  const repairedStatusSale = snapshot.snapshot.sales.find(
    (sale) => sale.id === "VTA-E2E-PLANCHA",
  );
  if (repairedStatusSale?.status !== "SINCRONIZADA")
    throw new Error(
      `Snapshot exposed stale JSON status instead of PostgreSQL status: ${repairedStatusSale?.status}`,
    );
  for (const id of ["VTA-E2E-UNIT", "VTA-E2E-PLANCHA", "VTA-E2E-TRADE"]) {
    if (!snapshot.snapshot.sales.some((sale) => sale.id === id)) throw new Error(`Sale ${id} missing from dashboard snapshot.`);
  }

  const itemRows = await pool.query("SELECT sale_id,sku,quantity FROM sale_items WHERE sale_id LIKE 'VTA-E2E-%' ORDER BY sale_id,line_no");
  if (itemRows.rows.length !== 5) throw new Error(`Expected 5 normalized sale_items rows, found ${itemRows.rows.length}.`);
  // Los registros visibles en reportes deben corresponder a ventas reales
  // y a líneas normalizadas, sin duplicarse tras una retransmisión.
  const reportRows = await pool.query(
    "SELECT id,mode,status FROM sales WHERE id = ANY($1::text[]) ORDER BY id",
    [["VTA-E2E-UNIT", "VTA-E2E-PLANCHA", "VTA-E2E-TRADE"]],
  );
  if (reportRows.rows.length !== 3 ||
      reportRows.rows.some((row) => row.status !== "SINCRONIZADA"))
    throw new Error("Report source sales are missing or not synchronized.");
  for (const row of reportRows.rows) {
    const cloudSale = snapshot.snapshot.sales.find((sale) => sale.id === row.id);
    if (!cloudSale || cloudSale.mode !== row.mode)
      throw new Error(`Report snapshot mismatch for sale ${row.id}`);
    if (!itemRows.rows.some((item) => item.sale_id === row.id))
      throw new Error(`Report has no normalized items for sale ${row.id}`);
  }


  await request("/app-storage/admin/catalog/products", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      record: {
        sku: "E2E-UNUSED-SKU",
        product: "PRODUCTO E2E SIN USO",
        brand: "E2E",
        presentation: "BOLSA",
        unitMeasure: 1,
        weightKg: 0.1,
        saleModes: ["UNIDADES"],
        unitsPerPlancha: 1,
        unitPrice: 1,
        totalPrice: 1,
        status: "ACTIVO",
      },
    }),
  });
  await request("/app-storage/admin/catalog/products/E2E-UNUSED-SKU", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const unusedSku = await pool.query(
    "SELECT sku FROM product_prices WHERE sku='E2E-UNUSED-SKU'",
  );
  if (unusedSku.rows.length)
    throw new Error("Unused SKU was not physically removed.");

  await request("/app-storage/admin/catalog/products/E2E-PLANCHA", {
    method: "DELETE",
    headers: adminHeaders,
  });
  const usedSku = await pool.query(
    "SELECT sku,data FROM product_prices WHERE sku='E2E-PLANCHA'",
  );
  if (!usedSku.rows.length || usedSku.rows[0]?.data?.status !== "INACTIVO")
    throw new Error("Used SKU was deleted instead of being marked INACTIVO.");

  const legacySale = {
    id: "VTA-E2E-LEGACY", promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas: 80, units: 480, amountSoles: 5760,
    mix: { "PANETON LEGACY": 480 },
    bonus: "144 Avena + 100 Spaghetti",
    finalClientName: "CLIENTE FINAL HISTORICO E2E",
    redemptionCount: 1,
    redemptionItems: { AVENA: 144, BATEA: 0, MANDIL: 0, SPAGHETTI: 100 },
    receiptPhoto: "/api/e2e-legacy.jpg", exchangePhoto: "/api/e2e-legacy-canje.jpg",
    date: now, updatedAt: now, status: "SINCRONIZADA",
  };
  await pool.query(
    `INSERT INTO sales(id,promoter_id,client_id,market_id,mode,units,amount_soles,sale_date,status,receipt_photo,exchange_photo,data,record_updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [legacySale.id, legacySale.promoterId, legacySale.clientId, legacySale.marketId, legacySale.mode, legacySale.units,
     legacySale.amountSoles, legacySale.date, legacySale.status, legacySale.receiptPhoto, legacySale.exchangePhoto,
     legacySale, legacySale.updatedAt],
  );
  await request("/app-storage/admin/sales/VTA-E2E-LEGACY", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({
      sale: {
        ...legacySale,
        bonus: "288 Avena + 200 Spaghetti",
        redemptionItems: { AVENA: 288, BATEA: 0, MANDIL: 0, SPAGHETTI: 200 },
        planchaAccessory: "NINGUNO",
        planchaMultiplier: 2,
      },
    }),
  });
  const legacyAfter = await pool.query("SELECT data FROM sales WHERE id='VTA-E2E-LEGACY'");
  if (Number(legacyAfter.rows[0]?.data?.planchaMultiplier) !== 2)
    throw new Error("Legacy sale edit did not persist multiplier x2.");

  // Incremental feed: no full catalog, cursor recovery, delayed commit and retry idempotence.
  const initialFeed = await request("/app-storage");
  if (!initialFeed.syncCursor) throw new Error("Initial hydration did not return a sync cursor.");
  const deltaPath = (since) => `/app-storage/operational-changes?since=${encodeURIComponent(since)}`;
  const firstDelta = await request(deltaPath(initialFeed.syncCursor));
  if (!firstDelta.cursor || !Array.isArray(firstDelta.snapshot.sales) || !Array.isArray(firstDelta.snapshot.attendance))
    throw new Error("Incremental feed is missing its cursor or operational collections.");
  if ("users" in firstDelta.snapshot || "markets" in firstDelta.snapshot)
    throw new Error("Incremental feed unexpectedly downloaded the catalog.");
  const badCursor = await fetch(base + "/app-storage/operational-changes?since=invalid");
  if (badCursor.status !== 400) throw new Error("Invalid incremental cursor was accepted.");

  // A transaction whose update timestamp predates commit must remain recoverable.
  const delayed = await pool.connect();
  try {
    await delayed.query("BEGIN");
    await delayed.query(
      "UPDATE sales SET data=jsonb_set(data, '{syncProbe}', '\"delayed-commit\"'), updated_at = now() - interval '90 seconds' WHERE id=$1",
      ["VTA-E2E-LEGACY"],
    );
    const during = await request(deltaPath(initialFeed.syncCursor));
    if (during.snapshot.sales.some((sale) => sale.id === "VTA-E2E-LEGACY" && sale.syncProbe === "delayed-commit"))
      throw new Error("Uncommitted sale change became visible.");
    await delayed.query("COMMIT");
    const after = await request(deltaPath(initialFeed.syncCursor));
    if (!after.snapshot.sales.some((sale) => sale.id === "VTA-E2E-LEGACY" && sale.syncProbe === "delayed-commit"))
      throw new Error("Delayed committed sale was lost by incremental cursor.");
    const retry = await request(deltaPath(initialFeed.syncCursor));
    if (retry.snapshot.sales.filter((sale) => sale.id === "VTA-E2E-LEGACY").length !== 1)
      throw new Error("Incremental retry returned duplicate sale IDs.");
    // A transaction older than the ten-minute replay window is recovered by reconciliation.
    await pool.query("UPDATE sales SET updated_at=now() - interval '30 minutes' WHERE id=$1", ["VTA-E2E-LEGACY"]);
    const ordinary = await request(deltaPath(new Date().toISOString()));
    if (ordinary.snapshot.sales.some((sale) => sale.id === "VTA-E2E-LEGACY"))
      throw new Error("Normal incremental feed unexpectedly returned an out-of-window sale.");
    const reconciled = await request(deltaPath(new Date().toISOString()) + "&reconcile=1");
    if (!reconciled.snapshot.sales.some((sale) => sale.id === "VTA-E2E-LEGACY"))
      throw new Error("Full operational reconciliation failed to recover a delayed sale.");
    const reconnect = await request(deltaPath(new Date(Date.now() - 60 * 60 * 1000).toISOString()));
    if (!reconnect.snapshot.sales.some((sale) => sale.id === "VTA-E2E-LEGACY"))
      throw new Error("Reconnection did not recover a previously committed sale.");
    await pool.query("UPDATE sales SET data=data - 'syncProbe', updated_at=now() WHERE id=$1", ["VTA-E2E-LEGACY"]);
  } catch (error) {
    await delayed.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    delayed.release();
  }

  const beforeDelete = await pool.query("SELECT stock FROM warehouses WHERE id='ALM-E2E'");
  const beforeAvena = Number(beforeDelete.rows[0].stock.AVENA);
  await request("/app-storage/admin/sales/VTA-E2E-UNIT", { method: "DELETE", headers: adminHeaders });
  const afterDelete = await pool.query("SELECT stock FROM warehouses WHERE id='ALM-E2E'");
  const afterAvena = Number(afterDelete.rows[0].stock.AVENA);
  if (afterAvena !== beforeAvena + 1) throw new Error("Deleting the sale did not restore canje stock exactly once.");
  const tombstoneCheck = await pool.query(
    "SELECT collection,record_id,deleted_at,now() AS db_now FROM app_storage_tombstones WHERE collection='sales' AND record_id=$1",
    ["VTA-E2E-UNIT"],
  );
  if (!tombstoneCheck.rows.length)
    throw new Error("Sale deletion did not persist a tombstone in PostgreSQL.");
  const deleteFeed = await request(deltaPath(initialFeed.syncCursor));
  if (!deleteFeed.deleted?.sales?.includes("VTA-E2E-UNIT"))
    throw new Error(`Deleted sale was not propagated: cursor=${initialFeed.syncCursor} tombstone=${JSON.stringify(tombstoneCheck.rows[0])} feed=${JSON.stringify(deleteFeed.deleted)}`);
  const repeatedDeleteFeed = await request(deltaPath(initialFeed.syncCursor));
  if (repeatedDeleteFeed.deleted.sales.filter((id) => id === "VTA-E2E-UNIT").length !== 1)
    throw new Error("Deletion retry returned duplicate tombstones.");
  const remainingItems = await pool.query("SELECT 1 FROM sale_items WHERE sale_id='VTA-E2E-UNIT'");
  if (remainingItems.rows.length) throw new Error("sale_items was not removed with the deleted sale.");

  console.log("E2E CORE OK: login -> attendance -> units -> plancha -> Trade -> degustacion -> warehouse -> dashboard -> delete/restore");
} finally {
  await pool.end().catch(() => undefined);
  server.kill("SIGTERM");
}
