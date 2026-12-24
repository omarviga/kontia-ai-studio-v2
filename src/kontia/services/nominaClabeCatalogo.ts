/**
 * KONTIA — Catálogo local de CLABEs de trabajadores para nómina
 * ---------------------------------------------------------------------------
 * Los CFDI de Nómina 1.2 normalmente no incluyen la CLABE bancaria del
 * trabajador. Este servicio permite capturar, importar (CSV/TSV) y reutilizar
 * las CLABEs reales de 18 dígitos por empresa (`legalEntityId`) para habilitar
 * el layout bancario de 6 campos (`SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC`).
 *
 * Almacenamiento: `localStorage` por empresa (no existe todavía tabla en BD).
 * Nunca inventa ni genera CLABEs ficticias.
 */
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";
import {
  enriquecerClabesDesdeDispersion,
  esClabeValida,
  esRfcValido,
  limpiarCampoTextoTxt,
  type LineaDispersionConFecha,
} from "@/kontia/services/nominaBatchTxt";

export interface RegistroClabeTrabajador {
  rfc: string;
  clabe: string;
  nombre: string;
  numEmpleado?: string | undefined;
  banco?: string | undefined;
  updatedAt: string;
}

export interface ResultadoImportacionClabes {
  registros: RegistroClabeTrabajador[];
  agregados: number;
  actualizados: number;
  errores: string[];
}

const STORAGE_PREFIX = "kontia.nomina.clabes.v1.";

/** Catálogo resumido de prefijos ABM (primeros 3 dígitos de CLABE en México). */
const BANCOS_ABM: Record<string, string> = {
  "002": "Banamex",
  "006": "Bancomext",
  "009": "Banobras",
  "012": "BBVA México",
  "014": "Santander",
  "019": "Banjercito",
  "021": "HSBC",
  "030": "Banco del Bajío",
  "036": "Inbursa",
  "042": "Mifel",
  "044": "Scotiabank",
  "058": "Banregio",
  "059": "Invex",
  "060": "Bansi",
  "062": "Afirme",
  "072": "Banorte",
  "102": "The Royal Bank",
  "106": "Bank of America",
  "112": "Monex",
  "113": "Ve por Más",
  "127": "Banco Azteca",
  "128": "Autofin",
  "130": "Compartamos",
  "132": "Multiva",
  "136": "Intercam",
  "137": "BanCoppel",
  "138": "ABC Capital",
  "140": "Consubanco",
  "143": "CIBanco",
  "145": "Banco BASE",
  "166": "Banco del Bienestar",
  "646": "STP",
  "659": "Opciones Empresariales",
  "710": "NVIO",
  "722": "Mercado Pago W",
  "728": "Spin by OXXO",
};

function claveStorage(legalEntityId: string): string {
  return `${STORAGE_PREFIX}${legalEntityId}`;
}

export function normalizarClabe(valor: string | null | undefined): string {
  return (valor ?? "").replace(/[\s-]+/g, "").trim();
}

export function normalizarRfc(valor: string | null | undefined): string {
  return (valor ?? "").trim().toUpperCase();
}

export function detectarBancoPorClabe(clabe: string | null | undefined): string | null {
  const limpia = normalizarClabe(clabe);
  if (limpia.length < 3) return null;
  const prefijo = limpia.slice(0, 3);
  return BANCOS_ABM[prefijo] ?? null;
}

/**
 * Verifica el dígito verificador ABM (módulo 10 con factores 3, 7, 1) de una
 * CLABE mexicana de 18 dígitos.
 */
export function validarDigitoVerificadorClabe(clabe: string | null | undefined): boolean {
  const limpia = normalizarClabe(clabe);
  if (!esClabeValida(limpia)) return false;
  const pesos = [3, 7, 1];
  let suma = 0;
  for (let i = 0; i < 17; i += 1) {
    const digito = Number(limpia[i]);
    const peso = pesos[i % 3] ?? 1;
    suma += (digito * peso) % 10;
  }
  const verificadorEsperado = (10 - (suma % 10)) % 10;
  return Number(limpia[17]) === verificadorEsperado;
}

function ordenarRegistros(registros: readonly RegistroClabeTrabajador[]): RegistroClabeTrabajador[] {
  return [...registros].sort((a, b) => {
    const n = a.nombre.localeCompare(b.nombre, "es-MX");
    if (n !== 0) return n;
    return a.rfc.localeCompare(b.rfc);
  });
}

export function cargarCatalogoClabes(legalEntityId: string | null | undefined): RegistroClabeTrabajador[] {
  if (!legalEntityId || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(claveStorage(legalEntityId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const validos: RegistroClabeTrabajador[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const rfc = normalizarRfc(String(rec["rfc"] ?? ""));
      const clabe = normalizarClabe(String(rec["clabe"] ?? ""));
      if (!esRfcValido(rfc) || !esClabeValida(clabe)) continue;
      const nombre = limpiarCampoTextoTxt(String(rec["nombre"] ?? "")) || rfc;
      const numEmpleadoRaw = limpiarCampoTextoTxt(
        rec["numEmpleado"] === undefined ? "" : String(rec["numEmpleado"]),
      );
      const banco = detectarBancoPorClabe(clabe) ?? undefined;
      validos.push({
        rfc,
        clabe,
        nombre,
        ...(numEmpleadoRaw ? { numEmpleado: numEmpleadoRaw } : {}),
        ...(banco ? { banco } : {}),
        updatedAt: String(rec["updatedAt"] ?? new Date().toISOString()),
      });
    }
    return ordenarRegistros(validos);
  } catch {
    return [];
  }
}

export function guardarCatalogoClabes(
  legalEntityId: string,
  registros: readonly RegistroClabeTrabajador[],
): void {
  if (!legalEntityId || typeof window === "undefined") return;
  try {
    const ordenados = ordenarRegistros(registros);
    window.localStorage.setItem(claveStorage(legalEntityId), JSON.stringify(ordenados));
  } catch {
    // Si localStorage está lleno o bloqueado, no interrumpir la UI.
  }
}

export function upsertClabeTrabajador(
  legalEntityId: string,
  input: {
    rfc: string;
    clabe: string;
    nombre: string;
    numEmpleado?: string | undefined;
  },
): RegistroClabeTrabajador[] {
  const rfc = normalizarRfc(input.rfc);
  const clabe = normalizarClabe(input.clabe);
  const nombre = limpiarCampoTextoTxt(input.nombre);
  const numEmpleado = limpiarCampoTextoTxt(input.numEmpleado);

  if (!esRfcValido(rfc)) {
    throw new Error(`El RFC «${rfc || "vacío"}» no tiene un formato válido (12 o 13 caracteres).`);
  }
  if (!esClabeValida(clabe)) {
    throw new Error("La CLABE debe contener exactamente 18 dígitos numéricos.");
  }
  if (!nombre) {
    throw new Error("Ingresa el nombre del trabajador.");
  }

  const banco = detectarBancoPorClabe(clabe) ?? undefined;
  const nuevo: RegistroClabeTrabajador = {
    rfc,
    clabe,
    nombre,
    ...(numEmpleado ? { numEmpleado } : {}),
    ...(banco ? { banco } : {}),
    updatedAt: new Date().toISOString(),
  };

  const actuales = cargarCatalogoClabes(legalEntityId);
  const sinActual = actuales.filter((r) => r.rfc !== rfc);
  const siguiente = ordenarRegistros([...sinActual, nuevo]);
  guardarCatalogoClabes(legalEntityId, siguiente);
  return siguiente;
}

export function eliminarClabeTrabajador(
  legalEntityId: string,
  rfc: string,
): RegistroClabeTrabajador[] {
  const clave = normalizarRfc(rfc);
  const actuales = cargarCatalogoClabes(legalEntityId);
  const siguiente = actuales.filter((r) => r.rfc !== clave);
  guardarCatalogoClabes(legalEntityId, siguiente);
  return siguiente;
}

function detectarSeparador(linea: string): string {
  if (linea.includes("\t")) return "\t";
  if (linea.includes("|")) return "|";
  if (linea.includes(";")) return ";";
  return ",";
}

function dividirLineaCsv(linea: string, sep: string): string[] {
  if (sep !== ",") {
    return linea.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
  }
  const campos: string[] = [];
  let actual = "";
  let enComillas = false;
  for (let i = 0; i < linea.length; i += 1) {
    const ch = linea[i]!;
    if (ch === '"') {
      if (enComillas && linea[i + 1] === '"') {
        actual += '"';
        i += 1;
      } else {
        enComillas = !enComillas;
      }
    } else if (ch === sep && !enComillas) {
      campos.push(actual.trim());
      actual = "";
    } else {
      actual += ch;
    }
  }
  campos.push(actual.trim());
  return campos;
}

function normalizarHeader(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

export function parsearClabesCsv(texto: string): {
  validos: RegistroClabeTrabajador[];
  errores: string[];
} {
  const lineas = texto
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lineas.length === 0) {
    return { validos: [], errores: ["El contenido está vacío."] };
  }

  const sep = detectarSeparador(lineas[0]!);
  const primeraFila = dividirLineaCsv(lineas[0]!, sep).map(normalizarHeader);

  const esHeader =
    primeraFila.includes("RFC") ||
    primeraFila.includes("CLABE") ||
    primeraFila.includes("CUENTA_CLABE");

  let idxRfc = 0;
  let idxClabe = 1;
  let idxNombre = 2;
  let idxNumEmp = 3;
  let inicio = 0;

  if (esHeader) {
    inicio = 1;
    idxRfc = primeraFila.findIndex((h) => h === "RFC" || h.startsWith("RFC_"));
    idxClabe = primeraFila.findIndex(
      (h) => h === "CLABE" || h === "CUENTA_CLABE" || h.includes("CLABE"),
    );
    idxNombre = primeraFila.findIndex(
      (h) => h === "NOMBRE" || h === "TRABAJADOR" || h === "EMPLEADO" || h.includes("NOMBRE"),
    );
    idxNumEmp = primeraFila.findIndex(
      (h) =>
        h === "NUM_EMPLEADO" ||
        h === "NO_EMPLEADO" ||
        h === "NUMERO_EMPLEADO" ||
        h === "ID_EMPLEADO",
    );
    if (idxRfc < 0 || idxClabe < 0) {
      return {
        validos: [],
        errores: ["La fila de encabezados debe incluir al menos las columnas RFC y CLABE."],
      };
    }
  }

  const validos: RegistroClabeTrabajador[] = [];
  const errores: string[] = [];
  const ahora = new Date().toISOString();

  for (let i = inicio; i < lineas.length; i += 1) {
    const cols = dividirLineaCsv(lineas[i]!, sep);
    const numLinea = i + 1;
    const rfc = normalizarRfc(cols[idxRfc]);
    const clabe = normalizarClabe(cols[idxClabe]);
    const nombreRaw = idxNombre >= 0 ? limpiarCampoTextoTxt(cols[idxNombre]) : "";
    const numEmpleadoRaw = idxNumEmp >= 0 ? limpiarCampoTextoTxt(cols[idxNumEmp]) : "";

    if (!esRfcValido(rfc)) {
      errores.push(`Línea ${numLinea}: RFC inválido «${rfc || "vacío"}».`);
      continue;
    }
    if (!esClabeValida(clabe)) {
      errores.push(`Línea ${numLinea} (${rfc}): la CLABE debe tener 18 dígitos.`);
      continue;
    }

    const banco = detectarBancoPorClabe(clabe) ?? undefined;
    validos.push({
      rfc,
      clabe,
      nombre: nombreRaw || rfc,
      ...(numEmpleadoRaw ? { numEmpleado: numEmpleadoRaw } : {}),
      ...(banco ? { banco } : {}),
      updatedAt: ahora,
    });
  }

  return { validos, errores };
}

export function importarClabesDesdeCsv(
  legalEntityId: string,
  texto: string,
): ResultadoImportacionClabes {
  const { validos, errores } = parsearClabesCsv(texto);
  const actuales = cargarCatalogoClabes(legalEntityId);
  const mapa = new Map<string, RegistroClabeTrabajador>();
  for (const r of actuales) {
    mapa.set(r.rfc, r);
  }

  let agregados = 0;
  let actualizados = 0;

  for (const nuevo of validos) {
    if (mapa.has(nuevo.rfc)) {
      const previo = mapa.get(nuevo.rfc)!;
      mapa.set(nuevo.rfc, {
        ...nuevo,
        nombre: nuevo.nombre !== nuevo.rfc ? nuevo.nombre : previo.nombre,
        ...(nuevo.numEmpleado
          ? { numEmpleado: nuevo.numEmpleado }
          : previo.numEmpleado
            ? { numEmpleado: previo.numEmpleado }
            : {}),
      });
      actualizados += 1;
    } else {
      mapa.set(nuevo.rfc, nuevo);
      agregados += 1;
    }
  }

  const registros = ordenarRegistros([...mapa.values()]);
  guardarCatalogoClabes(legalEntityId, registros);
  return { registros, agregados, actualizados, errores };
}

/**
 * Aprovecha CLABEs reales ya existentes en líneas de dispersión persistidas
 * para poblar el catálogo local sin recapturarlas manualmente.
 */
export function extraerClabesDesdeDispersion(
  legalEntityId: string,
  lineas: readonly LineaDispersionConFecha[],
): { registros: RegistroClabeTrabajador[]; agregados: number; omitidos: number } {
  const actuales = cargarCatalogoClabes(legalEntityId);
  const mapa = new Map<string, RegistroClabeTrabajador>();
  for (const r of actuales) {
    mapa.set(r.rfc, r);
  }

  const porRfc = new Map<string, { clabes: Set<string>; nombre: string }>();
  for (const l of lineas) {
    const rfc = normalizarRfc(l.rfc);
    const clabe = normalizarClabe(l.clabe);
    if (!esRfcValido(rfc) || !esClabeValida(clabe)) continue;
    const prev = porRfc.get(rfc);
    const nombre = limpiarCampoTextoTxt(l.nombre) || rfc;
    if (prev) {
      prev.clabes.add(clabe);
      if (!prev.nombre || prev.nombre === rfc) prev.nombre = nombre;
    } else {
      porRfc.set(rfc, { clabes: new Set([clabe]), nombre });
    }
  }

  let agregados = 0;
  let omitidos = 0;
  const ahora = new Date().toISOString();

  for (const [rfc, info] of porRfc.entries()) {
    if (info.clabes.size !== 1) {
      omitidos += 1;
      continue;
    }
    const clabe = info.clabes.values().next().value;
    if (!clabe) continue;
    if (mapa.has(rfc)) {
      omitidos += 1;
      continue;
    }
    const banco = detectarBancoPorClabe(clabe) ?? undefined;
    mapa.set(rfc, {
      rfc,
      clabe,
      nombre: info.nombre,
      ...(banco ? { banco } : {}),
      updatedAt: ahora,
    });
    agregados += 1;
  }

  const registros = ordenarRegistros([...mapa.values()]);
  guardarCatalogoClabes(legalEntityId, registros);
  return { registros, agregados, omitidos };
}

function escaparCsv(valor: string): string {
  if (/[",\r\n]/.test(valor)) {
    return `"${valor.replace(/"/g, '""')}"`;
  }
  return valor;
}

export function exportarClabesCsv(registros: readonly RegistroClabeTrabajador[]): string {
  const encabezado = "RFC,CLABE,NOMBRE,NUM_EMPLEADO,BANCO";
  const filas = ordenarRegistros(registros).map((r) =>
    [
      escaparCsv(r.rfc),
      escaparCsv(r.clabe),
      escaparCsv(r.nombre),
      escaparCsv(r.numEmpleado ?? ""),
      escaparCsv(r.banco ?? detectarBancoPorClabe(r.clabe) ?? ""),
    ].join(","),
  );
  return [encabezado, ...filas].join("\r\n");
}

/**
 * Combina CLABEs reales desde dispersiones persistidas y el catálogo local por
 * RFC (o `numEmpleado` único como respaldo). Nunca inventa datos.
 */
export function combinarClabesConCatalogo(
  recibos: readonly ReciboNominaExportable[],
  lineasDispersion: readonly LineaDispersionConFecha[],
  registrosCatalogo: readonly RegistroClabeTrabajador[],
): Map<string, string> {
  const resultado = enriquecerClabesDesdeDispersion(recibos, lineasDispersion);
  if (registrosCatalogo.length === 0) return resultado;

  const porRfc = new Map<string, string>();
  const porNumEmpleado = new Map<string, Set<string>>();

  for (const reg of registrosCatalogo) {
    const rfc = normalizarRfc(reg.rfc);
    const clabe = normalizarClabe(reg.clabe);
    if (!esClabeValida(clabe)) continue;
    if (esRfcValido(rfc)) porRfc.set(rfc, clabe);
    const numEmp = (reg.numEmpleado ?? "").trim().toUpperCase();
    if (numEmp) {
      const actual = porNumEmpleado.get(numEmp);
      if (actual) actual.add(clabe);
      else porNumEmpleado.set(numEmp, new Set([clabe]));
    }
  }

  for (const r of recibos) {
    if (resultado.has(r.id)) continue;
    const rfc = normalizarRfc(r.rfc);
    const porRfcVal = rfc ? porRfc.get(rfc) : undefined;
    if (porRfcVal) {
      resultado.set(r.id, porRfcVal);
      continue;
    }
    const numEmp = (r.numEmpleado ?? "").trim().toUpperCase();
    const setEmp = numEmp ? porNumEmpleado.get(numEmp) : undefined;
    if (setEmp && setEmp.size === 1) {
      const unica = setEmp.values().next().value;
      if (unica) resultado.set(r.id, unica);
    }
  }

  return resultado;
}
