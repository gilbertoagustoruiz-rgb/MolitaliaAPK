// Dinámicas de canje: definición compartida por la app y el servidor.
//
// Una dinámica (programa) se guarda como metadatos (nombre, grupo, zonas, vigencia, versión de respaldo…)
// y su tabla se define por BLOQUES: qué da 1, 4, 10 y 80 planchas, más unidades y minis.
// Los tramos de la Tabla Canjes (1, 2–3, 4, 5–7, 8–9, 10, 11–13, 14–19, 20–79, 80, 81+) se generan
// sumando bloques, igual que siempre: 5–7 = 4 + 1, 14–19 = 10 + 4, 81+ = 80 + 10, etc.

export type CanjeItems = Record<string, number>;
export type CanjeStatus = "ACTIVO" | "INACTIVO";

// ---------------------------------------------------------------- Productos de canje
export type CanjeItemDef = {
  id: string;
  name: string;
  status: CanjeStatus;
  order: number;
};
export const DEFAULT_CANJE_ITEMS: CanjeItemDef[] = [
  { id: "AVENA", name: "Avena", status: "ACTIVO", order: 10 },
  { id: "BATEA", name: "Batea", status: "ACTIVO", order: 20 },
  { id: "MANDIL", name: "Mandil", status: "ACTIVO", order: 30 },
  { id: "SPAGHETTI", name: "Spaghetti", status: "ACTIVO", order: 40 },
  { id: "LECHE", name: "Leche", status: "ACTIVO", order: 50 },
  { id: "TODINNITO_CANJE", name: "Todinnito (canje)", status: "ACTIVO", order: 60 },
  { id: "GORRO", name: "Gorro Todinno", status: "ACTIVO", order: 70 },
  { id: "POLO", name: "Polo Todinno", status: "ACTIVO", order: 80 },
  { id: "CHALECO", name: "Chaleco Todinno", status: "ACTIVO", order: 90 },
];
// Claves reservadas: el stock del almacén también guarda los Panetones de degustación.
export const RESERVED_STOCK_KEYS = new Set(["PANETON", "PANETON_900G", "PANETON_85G"]);

/** Código en mayúsculas sin tildes ni símbolos (ej. "Taza Todinno" → "TAZA_TODINNO"). */
export function canjeCode(text: unknown): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

// ---------------------------------------------------------------- Dinámicas
export type ZoneMode = "ALL" | "ONLY" | "EXCEPT" | "MARKETS";
export type CanjeAccessory = "MANDIL" | "BATEA";
export type CanjeProgramDef = {
  id: string;
  /** Nombre completo (reportes, ventas): "Tradicional nueva". */
  name: string;
  /** Botón del selector: las dinámicas del mismo grupo se muestran juntas (Nueva / Antigua). */
  groupId: string;
  groupName: string;
  /** Nombre de la versión dentro del grupo ("Nueva (desde 25/11)", "Antigua"). */
  versionName: string;
  /** Texto corto bajo el nombre. */
  detail: string;
  order: number;
  status: CanjeStatus;
  /** "Venta sin canjes": solo registra la venta del Panetón (no tiene tabla). */
  noCanje?: boolean;
  /**
   * Dónde se puede elegir: todos los almacenes, solo en estas zonas, en todas menos estas,
   * o solo en estos mercados (MARKETS: `markets` son ids de mercado; sus almacenes cargan el stock).
   */
  zones: { mode: ZoneMode; list: string[]; markets?: string[] };
  /** Vigencia por fecha de la venta (YYYY-MM-DD, hora de Lima). */
  validFrom?: string | null;
  validTo?: string | null;
  /** Dinámica que se usa cuando esta no aplica (fuera de vigencia, zona o mínimo de planchas). */
  fallbackId?: string | null;
  /** En estas zonas, esta dinámica solo aplica desde N planchas (unidades no); si no, usa la de respaldo. */
  minPlanchasByZone?: { zone: string; min: number }[];
  /** Solo panetones grandes (> 800 g): con unidades o minis la venta no lleva canje. */
  onlyLargePanetones?: boolean;
  /** Permite el multiplicador x2–x4 desde 80 planchas. */
  multiplier: boolean;
  /** Color del botón y de la etiqueta en ventas (#RRGGBB). Las versiones de un grupo usan el del grupo. */
  color?: string | null;
};
/** Colores de fábrica por grupo (Tradicional azul, Solo Avena ámbar, Excepcional morado…). */
export const DEFAULT_GROUP_COLORS: Record<string, string> = {
  TRADICIONAL: "#2F6FDE",
  SOLO_AVENA: "#C98A12",
  EXCEPCIONAL: "#8B5CF6",
  LECHE_CUSCO: "#0E9FB5",
  CANJE_HUARAZ: "#16A34A",
  MANDILES: "#DB2777",
  POLOS: "#E0462F",
  SIN_CANJE: "#6B7280",
};
/** Colores para dinámicas nuevas (se elige uno que no use otro grupo). */
export const EXTRA_PROGRAM_COLORS = ["#0F766E", "#B45309", "#7C3AED", "#BE123C", "#4D7C0F", "#1D4ED8", "#A21CAF", "#0369A1"];
export function normalizeColor(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text.toUpperCase() : null;
}
/** Color de una dinámica: el suyo, el de su grupo de fábrica o uno estable según el grupo. */
export function programColor(program: Pick<CanjeProgramDef, "groupId" | "color"> | null | undefined): string {
  if (!program) return DEFAULT_GROUP_COLORS.TRADICIONAL;
  const own = normalizeColor(program.color);
  if (own) return own;
  if (DEFAULT_GROUP_COLORS[program.groupId]) return DEFAULT_GROUP_COLORS[program.groupId];
  let hash = 0;
  for (const char of program.groupId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return EXTRA_PROGRAM_COLORS[hash % EXTRA_PROGRAM_COLORS.length];
}

export const NO_CANJE_PROGRAM_ID = "SIN_CANJE";
export const DEFAULT_PROGRAM_ID = "TRADICIONAL";
const NUEVA_DESDE = "2026-11-25";
const TACNA_MIN = [{ zone: "TACNA", min: 4 }];
const ALL_ZONES = { mode: "ALL" as const, list: [] as string[] };
export const MANDILES_PROGRAM_ID = "MANDILES";
export const POLOS_PROGRAM_ID = "POLOS";
/**
 * Dinámicas por mercado (dic. 2026), por almacén y sus mercados. Se aplican al arrancar el servidor
 * (se suman a los mercados ya marcados); luego se revisan y editan en Dinámicas.
 */
export type DefaultProgramMarkets = { warehouse: string[]; markets: string[] }[];
export const DEFAULT_PROGRAM_MARKETS_VERSION = 2;
export const DEFAULT_PROGRAM_MARKETS: Record<string, DefaultProgramMarkets> = {
  [MANDILES_PROGRAM_ID]: [
    { warehouse: ["PRODUCTORES"], markets: ["PRODUCTORES"] },
    { warehouse: ["UNICACHI NORTE"], markets: ["UNICACHI NORTE", "BELAUNDE", "HUAMANTANGA", "PRO", "3 REGIONES", "TRES REGIONES"] },
  ],
  [POLOS_PROGRAM_ID]: [
    { warehouse: ["UNICACHI SUR"], markets: ["UNICACHI SUR", "CIUDAD DE DIOS", "VILLA SUR"] },
    { warehouse: ["LA PARADA"], markets: ["LA PARADA", "ARRIOLA"] },
    { warehouse: ["SJL", "SAN JUAN DE LURIGANCHO"], markets: ["UNION BAYOVAR", "UNION BAYOBAR", "VALLE SAGRADO", "EL BOSQUE"] },
  ],
};
/** Todos los nombres de mercado de una dinámica por mercado. */
export const DEFAULT_PROGRAM_MARKET_NAMES: Record<string, string[]> = Object.fromEntries(
  Object.entries(DEFAULT_PROGRAM_MARKETS).map(([id, groups]) => [id, groups.flatMap((group) => group.markets)]),
);
/** Nombre en mayúsculas, sin tildes, símbolos ni la palabra "Mercado" / "Almacén". */
export function cleanPlaceName(text: unknown): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\b(MERCADO|MDO|MCDO|MERC|ALMACEN|ALM)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
/** ¿"name" contiene "target" como palabras completas? */
export function placeNameContains(name: unknown, target: string): boolean {
  const cleanName = cleanPlaceName(name);
  const wanted = cleanPlaceName(target);
  return Boolean(cleanName && wanted) && ` ${cleanName} `.includes(` ${wanted} `);
}
/**
 * ¿El mercado es de la lista? Vale si su nombre coincide (ver marketNameMatches) o si está en el
 * almacén indicado y su nombre contiene el del mercado (ej. "Mayorista Productores" en el almacén Productores).
 */
export function marketInDefaultList(marketName: unknown, warehouseName: unknown, groups: DefaultProgramMarkets): boolean {
  return groups.some(
    (group) =>
      group.markets.some((target) => marketNameMatches(marketName, target)) ||
      (group.warehouse.some((warehouse) => placeNameContains(warehouseName, warehouse)) &&
        group.markets.some((target) => placeNameContains(marketName, target))),
  );
}
/**
 * ¿El nombre del mercado corresponde a este nombre? Se quitan tildes, símbolos y la palabra "Mercado".
 * Nombres de una palabra (ej. PRO, CIUDAD): el nombre debe ser exactamente ese.
 * Nombres de varias palabras (ej. UNICACHI NORTE): basta con que aparezcan como palabras completas.
 */
export function marketNameMatches(marketName: unknown, target: string): boolean {
  const clean = (text: unknown) =>
    String(text ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, " ")
      .replace(/\b(MERCADO|MDO|MCDO|MERC)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const name = clean(marketName);
  const wanted = clean(target);
  if (!name || !wanted) return false;
  if (!wanted.includes(" ")) return name === wanted;
  return ` ${name} `.includes(` ${wanted} `);
}

export const DEFAULT_CANJE_PROGRAMS: CanjeProgramDef[] = [
  {
    id: "EXCEPCIONAL_BATEAS", name: "Tradicional nueva", groupId: "TRADICIONAL", groupName: "Tradicional",
    versionName: "Nueva (desde 25/11)", detail: "Batea + Avena y Spaghetti", order: 10, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: NUEVA_DESDE, validTo: null, fallbackId: "TRADICIONAL", minPlanchasByZone: TACNA_MIN, multiplier: true,
  },
  {
    id: "TRADICIONAL", name: "Tradicional", groupId: "TRADICIONAL", groupName: "Tradicional",
    versionName: "Antigua", detail: "Avena + Spaghetti (Mandil / Batea desde 10)", order: 11, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: null, validTo: null, fallbackId: null, multiplier: true,
  },
  {
    id: "SOLO_AVENA", name: "Solo Avena", groupId: "SOLO_AVENA", groupName: "Solo Avena",
    versionName: "Nueva (desde 25/11)", detail: "Avena Clásica + Bateas", order: 20, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: NUEVA_DESDE, validTo: null, fallbackId: "SOLO_AVENA_ANTIGUA", minPlanchasByZone: TACNA_MIN, multiplier: true,
  },
  {
    id: "SOLO_AVENA_ANTIGUA", name: "Solo Avena antigua", groupId: "SOLO_AVENA", groupName: "Solo Avena",
    versionName: "Antigua", detail: "Solo Avena Clásica", order: 21, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: null, validTo: null, fallbackId: null, multiplier: true,
  },
  {
    id: "EXCEPCIONAL", name: "Excepcional", groupId: "EXCEPCIONAL", groupName: "Excepcional",
    versionName: "Nueva (desde 25/11)", detail: "Spaghetti + Bateas", order: 30, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: NUEVA_DESDE, validTo: null, fallbackId: "EXCEPCIONAL_ANTIGUA", minPlanchasByZone: TACNA_MIN, multiplier: true,
  },
  {
    id: "EXCEPCIONAL_ANTIGUA", name: "Excepcional antigua", groupId: "EXCEPCIONAL", groupName: "Excepcional",
    versionName: "Antigua", detail: "Solo Spaghetti", order: 31, status: "ACTIVO",
    zones: ALL_ZONES, validFrom: null, validTo: null, fallbackId: null, multiplier: true,
  },
  {
    id: "LECHE_CUSCO", name: "Canje Leche (Cusco)", groupId: "LECHE_CUSCO", groupName: "Leche (Cusco)",
    versionName: "Leche", detail: "Botellas de leche (desde 4 planchas)", order: 40, status: "ACTIVO",
    zones: { mode: "ONLY", list: ["CUSCO"] }, validFrom: null, validTo: null, fallbackId: "EXCEPCIONAL_BATEAS",
    onlyLargePanetones: true, multiplier: true,
  },
  {
    id: "CANJE_HUARAZ", name: "Canje Huaraz", groupId: "CANJE_HUARAZ", groupName: "Huaraz",
    versionName: "Huaraz", detail: "Todinnito, Gorro, Polo y Chaleco", order: 50, status: "ACTIVO",
    zones: { mode: "ONLY", list: ["HUARAZ"] }, validFrom: null, validTo: null, fallbackId: "EXCEPCIONAL_BATEAS", multiplier: true,
  },
  {
    id: MANDILES_PROGRAM_ID, name: "Mandiles", groupId: MANDILES_PROGRAM_ID, groupName: "Mandiles",
    versionName: "Mandiles", detail: "Avena + Spaghetti + Mandil (desde 4)", order: 15, status: "ACTIVO",
    zones: { mode: "MARKETS", list: [], markets: [] }, validFrom: null, validTo: null, fallbackId: "TRADICIONAL", multiplier: true,
  },
  {
    id: POLOS_PROGRAM_ID, name: "Polos", groupId: POLOS_PROGRAM_ID, groupName: "Polos",
    versionName: "Polos", detail: "Polo Todinno (desde 4) + Avena y Spaghetti", order: 16, status: "ACTIVO",
    zones: { mode: "MARKETS", list: [], markets: [] }, validFrom: null, validTo: null, fallbackId: "TRADICIONAL", multiplier: true,
  },
  {
    id: NO_CANJE_PROGRAM_ID, name: "Venta sin canjes", groupId: NO_CANJE_PROGRAM_ID, groupName: "Venta sin canjes",
    versionName: "Sin canjes", detail: "Solo la venta del Panetón", order: 90, status: "ACTIVO", noCanje: true,
    zones: ALL_ZONES, validFrom: null, validTo: null, fallbackId: null, multiplier: false,
  },
];
/** Dinámicas del sistema: se pueden editar, pero no cambiar su código. "Venta sin canjes" no tiene tabla. */
export const SYSTEM_PROGRAM_IDS = new Set(DEFAULT_CANJE_PROGRAMS.map((program) => program.id));

/** Lee una dinámica guardada (JSON) completando campos que falten. */
export function normalizeProgramDef(raw: unknown, fallback?: Partial<CanjeProgramDef>): CanjeProgramDef | null {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = canjeCode(source.id ?? fallback?.id);
  if (!id) return null;
  const str = (key: keyof CanjeProgramDef, def = "") => {
    const valueRaw = source[key] ?? fallback?.[key];
    return valueRaw === null || valueRaw === undefined ? def : String(valueRaw).trim();
  };
  const zonesRaw = (source.zones ?? fallback?.zones) as { mode?: unknown; list?: unknown; markets?: unknown } | undefined;
  const zoneMode: ZoneMode =
    zonesRaw?.mode === "ONLY" || zonesRaw?.mode === "EXCEPT" || zonesRaw?.mode === "MARKETS" ? zonesRaw.mode : "ALL";
  const zoneList = Array.isArray(zonesRaw?.list) ? zonesRaw!.list.map((zone) => normalizeZoneText(zone)).filter(Boolean) : [];
  const zoneMarkets = Array.isArray(zonesRaw?.markets)
    ? [...new Set(zonesRaw!.markets.map((marketId) => String(marketId ?? "").trim()).filter(Boolean))]
    : [];
  const minRaw = (source.minPlanchasByZone ?? fallback?.minPlanchasByZone) as unknown;
  const minPlanchasByZone = Array.isArray(minRaw)
    ? minRaw
        .map((entry) => {
          const record = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
          return { zone: normalizeZoneText(record.zone), min: Math.max(0, Math.floor(Number(record.min) || 0)) };
        })
        .filter((entry) => entry.zone && entry.min > 0)
    : [];
  const date = (key: "validFrom" | "validTo") => {
    const text = str(key);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  };
  const name = str("name") || id;
  return {
    id,
    name,
    groupId: canjeCode(str("groupId")) || canjeCode(str("groupName")) || id,
    groupName: str("groupName") || name,
    versionName: str("versionName") || name,
    detail: str("detail"),
    order: Number.isFinite(Number(source.order ?? fallback?.order)) ? Number(source.order ?? fallback?.order) : 100,
    status: str("status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
    noCanje: Boolean(source.noCanje ?? fallback?.noCanje),
    zones:
      zoneMode === "MARKETS"
        ? { mode: zoneMode, list: [], markets: zoneMarkets }
        : { mode: zoneMode, list: zoneMode === "ALL" ? [] : zoneList },
    validFrom: date("validFrom"),
    validTo: date("validTo"),
    fallbackId: canjeCode(str("fallbackId")) || null,
    minPlanchasByZone,
    onlyLargePanetones: Boolean(source.onlyLargePanetones ?? fallback?.onlyLargePanetones),
    multiplier: (source.multiplier ?? fallback?.multiplier) === undefined ? true : Boolean(source.multiplier ?? fallback?.multiplier),
    color: normalizeColor(source.color) ?? normalizeColor(fallback?.color) ?? null,
  };
}

// ---------------------------------------------------------------- Zonas y vigencia
export type LocationLike = {
  /** Id del mercado (zona por mercados). */
  id?: unknown;
  /** Mercados de un almacén (zona por mercados). */
  marketIds?: unknown;
  name?: unknown;
  department?: unknown;
  province?: unknown;
  district?: unknown;
  location?: unknown;
} | null | undefined;

export function normalizeZoneText(text: unknown): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}
/** La zona es una palabra (ej. CUSCO) que aparece en el departamento, provincia, distrito o nombre. */
export function locationMatchesZone(location: LocationLike, zone: string): boolean {
  const target = normalizeZoneText(zone);
  if (!location || !target) return false;
  return [location.department, location.province, location.district, location.name, location.location]
    .map((field) => normalizeZoneText(field))
    .some((field) => field.includes(target));
}
/** El almacén manda; si no coincide, se mira el mercado. */
export function saleMatchesZone(zone: string, warehouse: LocationLike, market: LocationLike): boolean {
  return locationMatchesZone(warehouse, zone) || locationMatchesZone(market, zone);
}
/** Mercados habilitados: el mercado de la venta; sin mercado, algún mercado del almacén. */
function marketsMatch(markets: string[], warehouse: LocationLike, market: LocationLike): boolean {
  const marketId = market?.id ? String(market.id) : "";
  if (marketId) return markets.includes(marketId);
  const warehouseMarkets = Array.isArray(warehouse?.marketIds) ? warehouse!.marketIds.map(String) : [];
  return warehouseMarkets.some((id) => markets.includes(id));
}
export function programAllowedInLocation(program: CanjeProgramDef, warehouse: LocationLike, market: LocationLike): boolean {
  if (program.zones.mode === "ALL") return true;
  if (program.zones.mode === "MARKETS") return marketsMatch(program.zones.markets || [], warehouse, market);
  const inZone = program.zones.list.some((zone) => saleMatchesZone(zone, warehouse, market));
  return program.zones.mode === "ONLY" ? inZone : !inZone;
}
/** Fecha YYYY-MM-DD en hora de Lima. */
export function limaDateKey(date: Date): string {
  const shifted = new Date(date.getTime() - 5 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}
export function programValidOn(program: CanjeProgramDef, date: Date): boolean {
  const key = limaDateKey(date);
  if (program.validFrom && key < program.validFrom) return false;
  if (program.validTo && key > program.validTo) return false;
  return true;
}
// El mínimo por zona se decide por el mercado de la venta (como siempre fue Tacna); sin mercado, por el almacén.
function minPlanchasBlocked(program: CanjeProgramDef, warehouse: LocationLike, market: LocationLike, mode: string, planchas: number) {
  const place = market || warehouse;
  return (program.minPlanchasByZone || []).find(
    (entry) => locationMatchesZone(place, entry.zone) && (mode === "UNIDADES" || planchas < entry.min),
  );
}

export type ProgramContext = {
  date: Date;
  warehouse?: LocationLike;
  market?: LocationLike;
  mode: string;
  planchas: number;
};
export type ProgramAvailability = { ok: true } | { ok: false; reason: "ESTADO" | "ZONA" | "VIGENCIA" | "MINIMO"; message: string };
export function programAvailability(program: CanjeProgramDef, context: ProgramContext): ProgramAvailability {
  if (program.status !== "ACTIVO") return { ok: false, reason: "ESTADO", message: `${program.name} está inactiva.` };
  if (!programAllowedInLocation(program, context.warehouse, context.market))
    return {
      ok: false,
      reason: "ZONA",
      message:
        program.zones.mode === "MARKETS"
          ? `${program.name} solo se puede usar en sus mercados habilitados.`
          : program.zones.mode === "ONLY"
          ? `${program.name} solo se puede usar en ${program.zones.list.map(titleCase).join(", ")}.`
          : `${program.name} no se puede usar en ${program.zones.list.map(titleCase).join(", ")}.`,
    };
  if (!programValidOn(program, context.date))
    return {
      ok: false,
      reason: "VIGENCIA",
      message: program.validFrom && limaDateKey(context.date) < program.validFrom
        ? `${program.name} aplica desde el ${formatDay(program.validFrom)}.`
        : `${program.name} aplicó hasta el ${formatDay(program.validTo || "")}.`,
    };
  const blocked = minPlanchasBlocked(program, context.warehouse, context.market, context.mode, context.planchas);
  if (blocked)
    return {
      ok: false,
      reason: "MINIMO",
      message: `En ${titleCase(blocked.zone)}, ${program.name} solo aplica desde ${blocked.min} planchas.`,
    };
  return { ok: true };
}
export function titleCase(text: string): string {
  return String(text || "").toLowerCase().replace(/(^|\s)\S/g, (letter) => letter.toUpperCase());
}
function formatDay(day: string): string {
  const [year, month, date] = day.split("-");
  return year && month && date ? `${date}/${month}/${year}` : day;
}
export function sortedPrograms(programs: CanjeProgramDef[]): CanjeProgramDef[] {
  return [...programs].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
/** La primera dinámica activa disponible en todos los almacenes (normalmente la Tradicional). */
export function defaultProgramFor(programs: CanjeProgramDef[], context: ProgramContext): CanjeProgramDef | null {
  const usable = sortedPrograms(programs).filter((program) => !program.noCanje && program.status === "ACTIVO");
  return (
    usable.find((program) => program.zones.mode === "ALL" && programAvailability(program, context).ok) ||
    usable.find((program) => programAvailability(program, context).ok) ||
    programs.find((program) => program.id === DEFAULT_PROGRAM_ID) ||
    null
  );
}
/**
 * Dinámica que realmente se aplica: la elegida si está disponible; si no, su respaldo
 * (ej. Tradicional nueva antes del 25/11 → Tradicional antigua; Leche fuera de Cusco → Tradicional).
 */
export function resolveEffectiveProgram(
  programs: CanjeProgramDef[],
  chosenId: string,
  context: ProgramContext,
): { program: CanjeProgramDef | null; notice: string | null } {
  const byId = new Map(programs.map((program) => [program.id, program]));
  let current = byId.get(chosenId) || null;
  let notice: string | null = null;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.noCanje) return { program: current, notice };
    const availability = programAvailability(current, context);
    if (availability.ok) return { program: current, notice };
    if (!notice || availability.reason === "MINIMO") notice = availability.message;
    current = (current.fallbackId && byId.get(current.fallbackId)) || null;
  }
  return { program: defaultProgramFor(programs, context), notice };
}

// ---------------------------------------------------------------- Tabla por bloques
export const BLOCK_SIZES = [1, 4, 10, 80] as const;
export type BlockKey = "1" | "4" | "10" | "80";
export type UnitTier = { min: number; max: number; perUnit: boolean; items: CanjeItems };
export type ProgramConfig = {
  blocks: Record<BlockKey, CanjeItems>;
  /** Accesorios opcionales (Mandil / Batea) desde 10 planchas: cantidad por bloque de 10 y de 80. */
  accessories: { options: CanjeAccessory[]; perBlock: { "10": number; "80": number } };
  units: UnitTier[];
  /** Minis 80/85 g: ½ plancha (24 und) y 1 plancha o más. */
  minis: { half: CanjeItems; full: CanjeItems };
};
export const EMPTY_PROGRAM_CONFIG: ProgramConfig = {
  blocks: { "1": {}, "4": {}, "10": {}, "80": {} },
  accessories: { options: [], perBlock: { "10": 0, "80": 0 } },
  units: [],
  minis: { half: {}, full: {} },
};
export const MINI_SKUS = ["TODINNITO-85", "MINI-COSTA-MINIONS-80", "MINI-COSTA-JURASSIC-80"];
export const PLANCHA_TRAMOS: { key: string; label: string; min: number; max: number | null; blocks: number[] }[] = [
  { key: "P1", label: "1 plancha", min: 1, max: 1, blocks: [1] },
  { key: "P2", label: "2 a 3 planchas", min: 2, max: 3, blocks: [1, 1] },
  { key: "P4", label: "4 planchas", min: 4, max: 4, blocks: [4] },
  { key: "P5", label: "5 a 7 planchas", min: 5, max: 7, blocks: [4, 1] },
  { key: "P8", label: "8 a 9 planchas", min: 8, max: 9, blocks: [4, 4] },
  { key: "P10", label: "10 planchas", min: 10, max: 10, blocks: [10] },
  { key: "P11", label: "11 a 13 planchas", min: 11, max: 13, blocks: [10, 1] },
  { key: "P14", label: "14 a 19 planchas", min: 14, max: 19, blocks: [10, 4] },
  { key: "P20", label: "20 a 79 planchas", min: 20, max: 79, blocks: [10, 10] },
  { key: "P80", label: "80 planchas", min: 80, max: 80, blocks: [80] },
  { key: "P81", label: "81 planchas o más", min: 81, max: null, blocks: [80, 10] },
];
/** Bloques de una compra: 5–7 = 4 + 1, 14–19 = 10 + 4, 20–79 = 10 + 10, 81+ = 80 + 10… */
export function planchaBlocks(planchas: number): number[] {
  const tramo = [...PLANCHA_TRAMOS].reverse().find((entry) => planchas >= entry.min);
  return tramo ? tramo.blocks : [];
}

export function cleanItems(items: unknown): CanjeItems {
  const source = (items && typeof items === "object" ? items : {}) as Record<string, unknown>;
  const result: CanjeItems = {};
  for (const [key, raw] of Object.entries(source)) {
    const id = canjeCode(key);
    const qty = Math.max(0, Math.floor(Number(raw) || 0));
    if (id && qty > 0) result[id] = (result[id] || 0) + qty;
  }
  return result;
}
export function addItems(...lists: CanjeItems[]): CanjeItems {
  const result: CanjeItems = {};
  for (const list of lists)
    for (const [key, qty] of Object.entries(list)) if (qty) result[key] = (result[key] || 0) + qty;
  return result;
}
export function scaleItems(items: CanjeItems, factor: number): CanjeItems {
  return Object.fromEntries(Object.entries(items).map(([key, qty]) => [key, qty * factor]));
}
export function itemsEqual(a: CanjeItems, b: CanjeItems): boolean {
  const left = cleanItems(a);
  const right = cleanItems(b);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => (left[key] || 0) === (right[key] || 0));
}
export function hasItems(items: CanjeItems): boolean {
  return Object.values(items).some((qty) => qty > 0);
}
export function describeItems(items: CanjeItems, names: Record<string, string> = {}): string {
  return Object.entries(cleanItems(items))
    .map(([key, qty]) => `${qty} ${names[key] || titleCase(key.replace(/_/g, " "))}`)
    .join(" + ");
}
export function normalizeProgramConfig(raw: unknown): ProgramConfig {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const blocks = (source.blocks && typeof source.blocks === "object" ? source.blocks : {}) as Record<string, unknown>;
  const accessories = (source.accessories && typeof source.accessories === "object" ? source.accessories : {}) as Record<string, any>;
  const perBlock = (accessories.perBlock && typeof accessories.perBlock === "object" ? accessories.perBlock : {}) as Record<string, unknown>;
  const options = (Array.isArray(accessories.options) ? accessories.options : []).filter(
    (option: unknown): option is CanjeAccessory => option === "MANDIL" || option === "BATEA",
  );
  const minis = (source.minis && typeof source.minis === "object" ? source.minis : {}) as Record<string, unknown>;
  const units = (Array.isArray(source.units) ? source.units : [])
    .map((tier: any) => ({
      min: Math.max(1, Math.floor(Number(tier?.min) || 0)),
      max: Math.max(1, Math.floor(Number(tier?.max) || 0)),
      perUnit: Boolean(tier?.perUnit),
      items: cleanItems(tier?.items),
    }))
    .filter((tier: UnitTier) => tier.max >= tier.min && hasItems(tier.items))
    .sort((a: UnitTier, b: UnitTier) => a.min - b.min);
  return {
    blocks: { "1": cleanItems(blocks["1"]), "4": cleanItems(blocks["4"]), "10": cleanItems(blocks["10"]), "80": cleanItems(blocks["80"]) },
    accessories: {
      options: [...new Set(options)] as CanjeAccessory[],
      perBlock: {
        "10": Math.max(0, Math.floor(Number(perBlock["10"]) || 0)),
        "80": Math.max(0, Math.floor(Number(perBlock["80"]) || 0)),
      },
    },
    units,
    minis: { half: cleanItems(minis.half), full: cleanItems(minis.full) },
  };
}
/** Problemas que impiden guardar una tabla (rangos de unidades que se pisan, etc.). */
export function programConfigErrors(config: ProgramConfig): string[] {
  const errors: string[] = [];
  const sorted = [...config.units].sort((a, b) => a.min - b.min);
  for (let index = 1; index < sorted.length; index += 1)
    if (sorted[index].min <= sorted[index - 1].max)
      errors.push(`Los tramos de unidades ${sorted[index - 1].min}–${sorted[index - 1].max} y ${sorted[index].min}–${sorted[index].max} se pisan.`);
  if (config.accessories.options.length && !config.accessories.perBlock["10"] && !config.accessories.perBlock["80"])
    errors.push("Indica cuántos Mandiles / Bateas da el bloque de 10 o de 80 planchas.");
  return errors;
}

/** Canje calculado directamente desde los bloques (respaldo cuando la Tabla Canjes no está cargada). */
export function computeCanjeFromConfig(
  config: ProgramConfig,
  input: { mode: string; units: number; planchas: number; miniOnly: boolean; accessory?: string },
): CanjeItems {
  if (input.mode === "UNIDADES") {
    const tier = config.units.find((entry) => input.units >= entry.min && input.units <= entry.max);
    return tier ? (tier.perUnit ? scaleItems(tier.items, input.units) : { ...tier.items }) : {};
  }
  if (input.miniOnly) {
    if (input.planchas === 0.5 && input.units === 24) return { ...config.minis.half };
    return input.planchas >= 1 ? { ...config.minis.full } : {};
  }
  const blocks = planchaBlocks(input.planchas);
  const result = addItems(...blocks.map((block) => config.blocks[String(block) as BlockKey] || {}));
  const accessory = input.accessory === "MANDIL" || input.accessory === "BATEA" ? input.accessory : null;
  if (accessory && input.planchas >= 10 && config.accessories.options.includes(accessory)) {
    const qty = blocks.reduce((sum, block) => sum + (block === 10 ? config.accessories.perBlock["10"] : block === 80 ? config.accessories.perBlock["80"] : 0), 0);
    if (qty) result[accessory] = (result[accessory] || 0) + qty;
  }
  return result;
}

// ---------------------------------------------------------------- Filas de la Tabla Canjes
export type CanjeRuleRow = {
  id: string;
  code: string;
  name: string;
  saleMode: "UNIDADES" | "PLANCHAS";
  quantityBasis: "UNITS" | "PLANCHAS";
  minQuantity: number;
  maxQuantity: number | null;
  minExclusive: boolean;
  repeatable: boolean;
  stepQuantity: number | null;
  eligibleSkus: string[];
  accessory: "MANDIL" | "BATEA" | "NINGUNO";
  items: CanjeItems;
  validFrom: string | null;
  validTo: string | null;
  priority: number;
  status: CanjeStatus;
  program: string;
  description?: string;
};
/** Las filas sin programa son de la Tradicional (antigua). */
export function ruleProgramId(rule: { program?: unknown; data?: unknown }): string {
  const fromData = rule.data && typeof rule.data === "object" ? (rule.data as Record<string, unknown>).program : undefined;
  return canjeCode(rule.program ?? fromData) || DEFAULT_PROGRAM_ID;
}
type RuleKind = { kind: "PLANCHAS" | "UNITS" | "MINI_HALF" | "MINI_FULL"; key: string };
function ruleKind(rule: Pick<CanjeRuleRow, "saleMode" | "quantityBasis" | "minQuantity" | "maxQuantity" | "eligibleSkus" | "accessory">): RuleKind {
  const max = rule.maxQuantity === null || rule.maxQuantity === undefined ? "" : String(rule.maxQuantity);
  if (rule.eligibleSkus.length) {
    if (rule.quantityBasis === "UNITS") return { kind: "MINI_HALF", key: `MINI-HALF` };
    return { kind: "MINI_FULL", key: `MINI-FULL` };
  }
  if (rule.saleMode === "UNIDADES") return { kind: "UNITS", key: `U${rule.minQuantity}-${max}` };
  return { kind: "PLANCHAS", key: `P${rule.minQuantity}-${max}-${rule.accessory}` };
}
/** Identidad de una fila (tipo + rango + accesorio): sirve para reutilizar el id al regenerar. */
export function ruleSignature(rule: Pick<CanjeRuleRow, "saleMode" | "quantityBasis" | "minQuantity" | "maxQuantity" | "eligibleSkus" | "accessory">): string {
  return ruleKind(rule).key;
}

/** Lee los bloques, unidades y minis de una dinámica a partir de sus filas activas en la Tabla Canjes. */
export function deriveProgramConfig(rules: CanjeRuleRow[]): ProgramConfig {
  const active = rules.filter((rule) => rule.status === "ACTIVO");
  const plancha = (min: number, max: number | null, accessory = "NINGUNO") =>
    active.find(
      (rule) =>
        rule.saleMode === "PLANCHAS" &&
        !rule.eligibleSkus.length &&
        rule.quantityBasis === "PLANCHAS" &&
        rule.minQuantity === min &&
        (rule.maxQuantity ?? null) === max &&
        rule.accessory === accessory,
    );
  const blocks = {
    "1": cleanItems(plancha(1, 1)?.items),
    "4": cleanItems(plancha(4, 4)?.items),
    "10": cleanItems(plancha(10, 10)?.items),
    "80": cleanItems(plancha(80, 80)?.items),
  };
  const options = (["MANDIL", "BATEA"] as const).filter((accessory) => active.some((rule) => rule.accessory === accessory));
  const accessoryQty = (min: number, max: number) => {
    for (const accessory of options) {
      const row = plancha(min, max, accessory);
      if (row) return Math.max(0, Math.floor(Number(row.items[accessory]) || 0));
    }
    return 0;
  };
  const units = active
    .filter((rule) => rule.saleMode === "UNIDADES" && !rule.eligibleSkus.length)
    .map((rule) => ({
      min: rule.minQuantity,
      max: rule.maxQuantity ?? rule.minQuantity,
      perUnit: rule.repeatable,
      items: cleanItems(rule.items),
    }))
    .sort((a, b) => a.min - b.min);
  const half = active.find((rule) => rule.eligibleSkus.length && rule.quantityBasis === "UNITS");
  const full = active.find((rule) => rule.eligibleSkus.length && rule.quantityBasis === "PLANCHAS");
  return normalizeProgramConfig({
    blocks,
    accessories: { options, perBlock: { "10": accessoryQty(10, 10), "80": accessoryQty(80, 80) } },
    units,
    minis: { half: cleanItems(half?.items), full: cleanItems(full?.items) },
  });
}

/**
 * Genera las filas de la Tabla Canjes de una dinámica a partir de sus bloques.
 * Reutiliza el id de las filas existentes con el mismo tramo, para no romper las ventas que ya las usan.
 */
export function generateProgramRules(program: CanjeProgramDef, config: ProgramConfig, existing: CanjeRuleRow[] = []): CanjeRuleRow[] {
  if (program.noCanje) return [];
  const bySignature = new Map<string, CanjeRuleRow>();
  for (const rule of [...existing].sort((a, b) => (a.status === "ACTIVO" ? 0 : 1) - (b.status === "ACTIVO" ? 0 : 1)))
    if (!bySignature.has(ruleSignature(rule))) bySignature.set(ruleSignature(rule), rule);
  const usedIds = new Set<string>();
  const rows: CanjeRuleRow[] = [];
  const push = (row: Omit<CanjeRuleRow, "id" | "code" | "name" | "description" | "priority" | "status" | "program" | "validFrom" | "validTo">, key: string, label: string, priority: number) => {
    const previous = bySignature.get(ruleSignature(row));
    let id = previous?.id || `RR-${program.id}-${key}`;
    if (usedIds.has(id)) id = `RR-${program.id}-${key}`;
    usedIds.add(id);
    rows.push({
      ...row,
      id,
      code: previous?.code || `${program.id}_${key}`.replace(/-/g, "_"),
      name: `${program.name} · ${label}`,
      priority: previous?.priority ?? priority,
      status: "ACTIVO",
      program: program.id,
      validFrom: null,
      validTo: null,
      description: `${label} = ${describeItems(row.items)}`,
    });
  };
  const base = { minExclusive: false, eligibleSkus: [] as string[] };
  for (const tramo of PLANCHA_TRAMOS) {
    const items = addItems(...tramo.blocks.map((block) => config.blocks[String(block) as BlockKey] || {}));
    if (!hasItems(items)) continue;
    push({ ...base, saleMode: "PLANCHAS", quantityBasis: "PLANCHAS", minQuantity: tramo.min, maxQuantity: tramo.max, repeatable: false, stepQuantity: null, accessory: "NINGUNO", items }, tramo.key, tramo.label, 30);
    if (tramo.min < 10) continue;
    const accessoryQty = tramo.blocks.reduce(
      (sum, block) => sum + (block === 10 ? config.accessories.perBlock["10"] : block === 80 ? config.accessories.perBlock["80"] : 0),
      0,
    );
    if (!accessoryQty) continue;
    for (const accessory of config.accessories.options)
      push(
        { ...base, saleMode: "PLANCHAS", quantityBasis: "PLANCHAS", minQuantity: tramo.min, maxQuantity: tramo.max, repeatable: false, stepQuantity: null, accessory, items: addItems(items, { [accessory]: accessoryQty }) },
        `${tramo.key}-${accessory === "MANDIL" ? "M" : "B"}`,
        `${tramo.label} + ${accessory === "MANDIL" ? "Mandil" : "Batea"}`,
        30,
      );
  }
  config.units.forEach((tier, index) =>
    push(
      { ...base, saleMode: "UNIDADES", quantityBasis: "UNITS", minQuantity: tier.min, maxQuantity: tier.max, repeatable: tier.perUnit, stepQuantity: tier.perUnit ? 1 : null, accessory: "NINGUNO", items: tier.items },
      `U${tier.min}-${tier.max}`,
      tier.min === tier.max ? `${tier.min} unidad${tier.min === 1 ? "" : "es"}` : `${tier.min} a ${tier.max} unidades${tier.perUnit ? " (por unidad)" : ""}`,
      20 + index,
    ),
  );
  if (hasItems(config.minis.half))
    push({ ...base, eligibleSkus: MINI_SKUS, saleMode: "PLANCHAS", quantityBasis: "UNITS", minQuantity: 24, maxQuantity: 24, repeatable: false, stepQuantity: null, accessory: "NINGUNO", items: config.minis.half }, "MINI-HALF", "Minis ½ plancha (24 und)", 10);
  if (hasItems(config.minis.full))
    push({ ...base, eligibleSkus: MINI_SKUS, saleMode: "PLANCHAS", quantityBasis: "PLANCHAS", minQuantity: 1, maxQuantity: null, repeatable: false, stepQuantity: null, accessory: "NINGUNO", items: config.minis.full }, "MINI-1", "Minis 1 plancha o más", 5);
  return rows;
}

/** Diferencias entre lo que generan los bloques y lo que hay hoy en la Tabla Canjes (para avisar antes de guardar). */
export function compareProgramRules(generated: CanjeRuleRow[], current: CanjeRuleRow[]): string[] {
  const active = current.filter((rule) => rule.status === "ACTIVO");
  const currentBySignature = new Map(active.map((rule) => [ruleSignature(rule), rule]));
  const generatedSignatures = new Set(generated.map((rule) => ruleSignature(rule)));
  const differences: string[] = [];
  for (const rule of generated) {
    const now = currentBySignature.get(ruleSignature(rule));
    if (!now) differences.push(`${rule.name}: es nuevo (${describeItems(rule.items)}).`);
    else if (!itemsEqual(now.items, rule.items) || now.repeatable !== rule.repeatable)
      differences.push(`${rule.name}: hoy ${describeItems(now.items) || "nada"} → ${describeItems(rule.items)}.`);
  }
  for (const rule of active)
    if (!generatedSignatures.has(ruleSignature(rule))) differences.push(`${rule.name}: se desactiva (${describeItems(rule.items)}).`);
  return differences;
}

// ---------------------------------------------------------------- Tablas por defecto
// Respaldo para la app sin conexión (mismas cantidades que las filas sembradas en la Tabla Canjes).
const UNITS_AVENA: UnitTier[] = [
  { min: 1, max: 2, perUnit: true, items: { AVENA: 1 } },
  { min: 3, max: 5, perUnit: false, items: { AVENA: 2 } },
];
const NO_ACCESSORIES: ProgramConfig["accessories"] = { options: [], perBlock: { "10": 0, "80": 0 } };
export const DEFAULT_PROGRAM_CONFIGS: Record<string, ProgramConfig> = {
  EXCEPCIONAL_BATEAS: {
    blocks: { "1": { BATEA: 1 }, "4": { AVENA: 9, BATEA: 1, SPAGHETTI: 2 }, "10": { AVENA: 24, BATEA: 3, SPAGHETTI: 6 }, "80": { AVENA: 144, BATEA: 6, SPAGHETTI: 95 } },
    accessories: NO_ACCESSORIES, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  TRADICIONAL: {
    blocks: { "1": { AVENA: 3, SPAGHETTI: 1 }, "4": { AVENA: 12, SPAGHETTI: 3 }, "10": { AVENA: 30, SPAGHETTI: 10 }, "80": { AVENA: 144, SPAGHETTI: 100 } },
    accessories: { options: ["MANDIL", "BATEA"], perBlock: { "10": 1, "80": 4 } }, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  SOLO_AVENA: {
    blocks: { "1": { BATEA: 1 }, "4": { AVENA: 18, BATEA: 1 }, "10": { AVENA: 42, BATEA: 3 }, "80": { AVENA: 394, BATEA: 6 } },
    accessories: NO_ACCESSORIES, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  SOLO_AVENA_ANTIGUA: {
    blocks: { "1": { AVENA: 6 }, "4": { AVENA: 24 }, "10": { AVENA: 60 }, "80": { AVENA: 432 } },
    accessories: NO_ACCESSORIES, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  EXCEPCIONAL: {
    blocks: { "1": { BATEA: 1 }, "4": { BATEA: 1, SPAGHETTI: 6 }, "10": { BATEA: 3, SPAGHETTI: 13 }, "80": { BATEA: 6, SPAGHETTI: 147 } },
    accessories: NO_ACCESSORIES, units: [{ min: 1, max: 5, perUnit: true, items: { SPAGHETTI: 1 } }], minis: { half: { SPAGHETTI: 1 }, full: { SPAGHETTI: 2 } },
  },
  EXCEPCIONAL_ANTIGUA: {
    blocks: { "1": { SPAGHETTI: 2 }, "4": { SPAGHETTI: 8 }, "10": { SPAGHETTI: 20 }, "80": { SPAGHETTI: 160 } },
    accessories: NO_ACCESSORIES, units: [{ min: 1, max: 5, perUnit: true, items: { SPAGHETTI: 1 } }], minis: { half: { SPAGHETTI: 1 }, full: { SPAGHETTI: 2 } },
  },
  LECHE_CUSCO: {
    blocks: { "1": {}, "4": { LECHE: 5 }, "10": { LECHE: 14 }, "80": { LECHE: 40 } },
    accessories: NO_ACCESSORIES, units: [], minis: { half: {}, full: {} },
  },
  CANJE_HUARAZ: {
    blocks: { "1": { GORRO: 1 }, "4": { GORRO: 1, POLO: 1 }, "10": { CHALECO: 1, GORRO: 1, POLO: 1 }, "80": { CHALECO: 2, GORRO: 2, POLO: 2 } },
    accessories: NO_ACCESSORIES,
    units: [
      { min: 1, max: 2, perUnit: true, items: { TODINNITO_CANJE: 1 } },
      { min: 3, max: 5, perUnit: false, items: { TODINNITO_CANJE: 2 } },
    ],
    minis: { half: { TODINNITO_CANJE: 1 }, full: { TODINNITO_CANJE: 2 } },
  },
  // Canjes dic. (Mandiles): 1 = 3 Avena + 1 Spaghetti · 4 = 6 + 2 + 1 Mandil · 10 = 18 + 5 + 3 Mandil · 80 = 144 + 94 + 6 Mandil.
  MANDILES: {
    blocks: { "1": { AVENA: 3, SPAGHETTI: 1 }, "4": { AVENA: 6, MANDIL: 1, SPAGHETTI: 2 }, "10": { AVENA: 18, MANDIL: 3, SPAGHETTI: 5 }, "80": { AVENA: 144, MANDIL: 6, SPAGHETTI: 94 } },
    accessories: NO_ACCESSORIES, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  // Canjes dic. (Polos): 1 = 3 Avena + 1 Spaghetti · 4 = 1 Polo · 10 = 6 Spaghetti + 2 Polo · 80 = 120 Avena + 80 Spaghetti + 6 Polo.
  POLOS: {
    blocks: { "1": { AVENA: 3, SPAGHETTI: 1 }, "4": { POLO: 1 }, "10": { POLO: 2, SPAGHETTI: 6 }, "80": { AVENA: 120, POLO: 6, SPAGHETTI: 80 } },
    accessories: NO_ACCESSORIES, units: UNITS_AVENA, minis: { half: { AVENA: 2 }, full: { AVENA: 4 } },
  },
  SIN_CANJE: EMPTY_PROGRAM_CONFIG,
};
/** Productos de canje que usa una tabla (bloques, unidades y minis). */
export function programConfigItemIds(config: ProgramConfig): string[] {
  const lists = [...Object.values(config.blocks), ...config.units.map((tier) => tier.items), config.minis.half, config.minis.full];
  const ids = new Set(lists.flatMap((items) => Object.keys(items).filter((key) => items[key] > 0)));
  for (const accessory of config.accessories.options) ids.add(accessory);
  return [...ids];
}
