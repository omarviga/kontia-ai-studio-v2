/**
 * KONTIA — Parser local multi-página de Constancia de Situación Fiscal (SAT)
 * ---------------------------------------------------------------------------
 * Extrae datos fiscales completos desde PDFs digitales del SAT usando coordenadas
 * exactas de `pdfjs-dist` (maneja tablas partidas entre página 1 y página 2,
 * celdas multilínea en Obligaciones y valores alineados por columna X).
 * Si el PDF es escaneado (sin capa de texto útil), cae a OCR local (`tesseract.js`).
 */

export interface CsfPdfTextItem {
  str: string;
  x: number;
  y: number;
  width?: number;
}

export interface CsfPdfPageItems {
  pageNumber: number;
  items: CsfPdfTextItem[];
}

export interface CsfDomicilio {
  codigoPostal: string;
  tipoVialidad: string;
  nombreVialidad: string;
  numeroExterior: string;
  numeroInterior: string;
  colonia: string;
  localidad: string;
  municipio: string;
  entidadFederativa: string;
  entreCalle: string;
  yCalle: string;
  calleYNumero: string;
}

export interface CsfActividadEconomica {
  orden: number;
  descripcion: string;
  porcentaje: number;
  fechaInicio: string | null;
  fechaFin: string | null;
}

export interface CsfRegimen {
  descripcion: string;
  codigoSat: string | null;
  fechaInicio: string | null;
  fechaFin: string | null;
}

export interface CsfObligacion {
  descripcion: string;
  vencimiento: string;
  fechaInicio: string | null;
  fechaFin: string | null;
  claveKontia: string;
  nombreKontia: string;
  fundamento: string;
  diaVencimiento: number;
  mesesDespues: number;
  periodicidad: "mensual" | "anual" | "informativa";
  activa: boolean;
}

export interface CsfVigencia {
  diasTranscurridos: number | null;
  vigente: boolean | null;
  nivel: "vigente" | "por_vencer" | "vencida" | "desconocida";
  fechaVencimientoSugerida: string | null;
}

export interface CsfExtraida {
  archivo?: string;
  origen: "pdf_coords" | "pdf_text" | "ocr" | "ai";
  resumenIa?: string;
  modeloIa?: string;
  rfc: string;
  idCif: string;
  razonSocial: string;
  regimenCapital: string;
  nombreComercial: string;
  lugarEmision: string;
  fechaEmision: string | null;
  fechaInicioOperaciones: string | null;
  estatusPadron: string;
  estatusNormalizado: "active" | "suspended" | "cancelled" | "unknown";
  fechaUltimoCambioEstado: string | null;
  domicilio: CsfDomicilio;
  actividades: CsfActividadEconomica[];
  regimenes: CsfRegimen[];
  obligaciones: CsfObligacion[];
  cadenaOriginal: string;
  selloDigital: string;
  vigencia: CsfVigencia;
  advertencias: string[];
}

const MESES_ES: Record<string, string> = {
  ENERO: "01",
  FEBRERO: "02",
  MARZO: "03",
  ABRIL: "04",
  MAYO: "05",
  JUNIO: "06",
  JULIO: "07",
  AGOSTO: "08",
  SEPTIEMBRE: "09",
  SETIEMBRE: "09",
  OCTUBRE: "10",
  NOVIEMBRE: "11",
  DICIEMBRE: "12",
};

const RE_FECHA_DMY = /^\d{2}\/\d{2}\/\d{4}$/;

const REGIMENES_MAP: Array<{ patron: RegExp; codigo: string }> = [
  { patron: /general de ley personas morales/i, codigo: "601" },
  { patron: /personas morales con fines no lucrativos/i, codigo: "603" },
  { patron: /sueldos y salarios/i, codigo: "605" },
  { patron: /arrendamiento/i, codigo: "606" },
  { patron: /enajenaci[oó]n o adquisici[oó]n de bienes/i, codigo: "607" },
  { patron: /dem[aá]s ingresos/i, codigo: "608" },
  { patron: /residentes en el extranjero/i, codigo: "610" },
  { patron: /ingresos por dividendos/i, codigo: "611" },
  { patron: /actividades empresariales y profesionales/i, codigo: "612" },
  { patron: /ingresos por intereses/i, codigo: "614" },
  { patron: /obtenci[oó]n de premios/i, codigo: "615" },
  { patron: /sin obligaciones fiscales/i, codigo: "616" },
  { patron: /sociedades cooperativas/i, codigo: "620" },
  { patron: /incorporaci[oó]n fiscal/i, codigo: "621" },
  { patron: /actividades agr[ií]colas|ganaderas|silv[ií]colas|pesqueras/i, codigo: "622" },
  { patron: /opcional para grupos de sociedades/i, codigo: "623" },
  { patron: /coordinados/i, codigo: "624" },
  { patron: /plataformas tecnol[oó]gicas/i, codigo: "625" },
  { patron: /simplificado de confianza|resico/i, codigo: "626" },
];

export function normalizarTexto(s: string): string {
  return s
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fechaEsAIso(texto: string | null | undefined): string | null {
  if (!texto) return null;
  const limpio = normalizarTexto(texto).toUpperCase();
  const dmy = limpio.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const larga = limpio.match(/(\d{1,2})\s+DE\s+([A-ZÁÉÍÓÚÑ]+)\s+DE\s+(\d{4})/);
  if (larga) {
    const mesClave = (larga[2] ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const mes = MESES_ES[mesClave];
    if (mes && larga[1] && larga[3]) {
      return `${larga[3]}-${mes}-${larga[1].padStart(2, "0")}`;
    }
  }
  const iso = limpio.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return null;
}

export function mapearRegimenSat(descripcion: string): string | null {
  const limpio = normalizarTexto(descripcion);
  const directo = limpio.match(/\b(60[1356789]|61[012456]|62[0123456])\b/);
  if (directo?.[1]) return directo[1];
  for (const regla of REGIMENES_MAP) {
    if (regla.patron.test(limpio)) return regla.codigo;
  }
  return null;
}

export function normalizarEstatusPadron(estatus: string): CsfExtraida["estatusNormalizado"] {
  const up = normalizarTexto(estatus).toUpperCase();
  if (up.includes("ACTIV") || up.includes("REACTIV")) return "active";
  if (up.includes("SUSPEND")) return "suspended";
  if (up.includes("CANCEL")) return "cancelled";
  return "unknown";
}

export function calcularVigenciaCsf(
  fechaEmisionIso: string | null,
  referenciaIso?: string,
): CsfVigencia {
  if (!fechaEmisionIso || !/^\d{4}-\d{2}-\d{2}$/.test(fechaEmisionIso)) {
    return {
      diasTranscurridos: null,
      vigente: null,
      nivel: "desconocida",
      fechaVencimientoSugerida: null,
    };
  }
  const emisionMs = new Date(`${fechaEmisionIso}T00:00:00Z`).getTime();
  const venceMs = emisionMs + 90 * 86_400_000;
  const fechaVencimientoSugerida = new Date(venceMs).toISOString().slice(0, 10);

  const hoyStr = referenciaIso ?? new Date().toISOString().slice(0, 10);
  const hoyMs = new Date(`${hoyStr}T00:00:00Z`).getTime();
  const dias = Math.floor((hoyMs - emisionMs) / 86_400_000);

  if (dias < 0) {
    return {
      diasTranscurridos: dias,
      vigente: true,
      nivel: "vigente",
      fechaVencimientoSugerida,
    };
  }
  if (dias <= 75) {
    return {
      diasTranscurridos: dias,
      vigente: true,
      nivel: "vigente",
      fechaVencimientoSugerida,
    };
  }
  if (dias <= 90) {
    return {
      diasTranscurridos: dias,
      vigente: true,
      nivel: "por_vencer",
      fechaVencimientoSugerida,
    };
  }
  return {
    diasTranscurridos: dias,
    vigente: false,
    nivel: "vencida",
    fechaVencimientoSugerida,
  };
}

function slugClaveObligacion(descripcion: string): string {
  const sinAcentos = descripcion
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `csf_${sinAcentos.slice(0, 44)}`;
}

export function clasificarObligacionCsf(
  descripcion: string,
  vencimiento: string,
  fechaInicio: string | null,
  fechaFin: string | null,
): CsfObligacion {
  const desc = normalizarTexto(descripcion);
  const venc = normalizarTexto(vencimiento);
  const activa = !fechaFin;

  let claveKontia = slugClaveObligacion(desc);
  let nombreKontia = desc;
  let fundamento = "SAT CSF";
  let diaVencimiento = 17;
  let mesesDespues = 1;
  let periodicidad: CsfObligacion["periodicidad"] = "mensual";

  if (/pago provisional mensual de isr/i.test(desc)) {
    claveKontia = "isr_provisional";
    nombreKontia = "ISR — pago provisional";
    fundamento = "LISR art. 14";
  } else if (/resico|simplificado de confianza/i.test(desc) && /isr/i.test(desc)) {
    claveKontia = "isr_resico";
    nombreKontia = "ISR RESICO — pago mensual";
    fundamento = "LISR art. 113-E";
  } else if (/pago definitivo mensual de iva/i.test(desc)) {
    claveKontia = "iva_mensual";
    nombreKontia = "IVA — declaración mensual";
    fundamento = "LIVA art. 5-D";
  } else if (/retenciones mensuales de isr por sueldos y salarios/i.test(desc)) {
    claveKontia = "retenciones_isr_sueldos";
    nombreKontia = "Retenciones ISR por sueldos y salarios";
    fundamento = "LISR art. 96";
  } else if (
    /retenci[oó]n(?:es)? de isr.*servicios profesionales|entero de retenci[oó]n de isr/i.test(desc)
  ) {
    claveKontia = "retenciones_isr";
    nombreKontia = "Retenciones de ISR a terceros";
    fundamento = "LISR arts. 106 y 127";
  } else if (/retenciones de iva/i.test(desc)) {
    claveKontia = "retenciones_iva";
    nombreKontia = "Retenciones de IVA";
    fundamento = "LIVA art. 1-A";
  } else if (/declaraci[oó]n de proveedores de iva|diot/i.test(desc)) {
    claveKontia = "diot";
    nombreKontia = "DIOT — operaciones con terceros";
    fundamento = "LIVA art. 32";
    diaVencimiento = 28;
  } else if (/declaraci[oó]n anual de isr/i.test(desc)) {
    claveKontia = "declaracion_anual";
    nombreKontia = "Declaración anual de ISR del ejercicio";
    fundamento = "LISR art. 76";
    periodicidad = "anual";
    diaVencimiento = 31;
    mesesDespues = 3;
  } else if (/informativa anual/i.test(desc)) {
    claveKontia = "informativa_anual_retenciones";
    nombreKontia = desc;
    fundamento = "LISR art. 76";
    periodicidad = "informativa";
    diaVencimiento = 15;
    mesesDespues = 2;
  } else if (/informativa de iva con la anual/i.test(desc)) {
    claveKontia = "informativa_iva_anual";
    nombreKontia = desc;
    fundamento = "LIVA art. 32";
    periodicidad = "informativa";
    diaVencimiento = 31;
    mesesDespues = 3;
  } else if (/anual/i.test(desc) || /anual|tres meses siguientes/i.test(venc)) {
    periodicidad = "anual";
    diaVencimiento = 31;
    mesesDespues = 3;
  }

  const diaMatch = venc.match(/d[ií]a\s+(\d{1,2})\b/i);
  if (diaMatch && periodicidad === "mensual") {
    const parsedDia = Number(diaMatch[1]);
    if (parsedDia >= 1 && parsedDia <= 31) diaVencimiento = parsedDia;
  } else if (/[uú]ltimo d[ií]a del mes/i.test(venc) && periodicidad === "mensual") {
    diaVencimiento = 28;
  }

  return {
    descripcion: desc,
    vencimiento: venc,
    fechaInicio,
    fechaFin,
    claveKontia,
    nombreKontia,
    fundamento,
    diaVencimiento,
    mesesDespues,
    periodicidad,
    activa,
  };
}

function agruparEnFilasY(
  items: CsfPdfTextItem[],
  toleranciaY = 3.2,
): Array<{ y: number; items: CsfPdfTextItem[] }> {
  const limpios = items
    .map((it) => ({ ...it, str: normalizarTexto(it.str) }))
    .filter((it) => it.str.length > 0);
  if (limpios.length === 0) return [];

  limpios.sort((a, b) => b.y - a.y || a.x - b.x);
  const filas: Array<{ y: number; items: CsfPdfTextItem[] }> = [];
  for (const it of limpios) {
    const ultima = filas[filas.length - 1];
    if (ultima && Math.abs(ultima.y - it.y) <= toleranciaY) {
      ultima.items.push(it);
      ultima.y = (ultima.y * (ultima.items.length - 1) + it.y) / ultima.items.length;
    } else {
      filas.push({ y: it.y, items: [it] });
    }
  }
  for (const f of filas) {
    f.items.sort((a, b) => a.x - b.x);
  }
  return filas;
}

function unirItems(items: CsfPdfTextItem[]): string {
  return normalizarTexto(items.map((i) => i.str).join(" "));
}

function extraerCampoKV(textoPorLinea: string[], etiqueta: RegExp): string {
  for (const linea of textoPorLinea) {
    const m = linea.match(etiqueta);
    if (m && m[1] !== undefined) {
      return normalizarTexto(m[1]);
    }
  }
  return "";
}

function extraerEntreEtiquetas(fila: CsfPdfTextItem[], xMin: number, xMax: number): string {
  return unirItems(fila.filter((it) => it.x >= xMin && it.x < xMax));
}

function generarAdvertenciasCsf(csf: CsfExtraida): string[] {
  const adv: string[] = [];
  if (!csf.rfc) adv.push("No se pudo identificar el RFC en la constancia.");
  if (!csf.razonSocial) adv.push("No se pudo identificar la denominación o razón social.");
  if (csf.estatusNormalizado !== "active" && csf.estatusPadron) {
    adv.push(`Atención: el estatus en el padrón SAT es «${csf.estatusPadron}».`);
  }
  if (csf.vigencia.nivel === "vencida") {
    adv.push(
      `CSF con ${csf.vigencia.diasTranscurridos} días desde su emisión (recomendado < 90 días para soporte Art. 27 LISR).`,
    );
  } else if (csf.vigencia.nivel === "por_vencer") {
    adv.push(
      `CSF próxima a cumplir 90 días (${csf.vigencia.diasTranscurridos} días desde su emisión).`,
    );
  }
  if (!csf.domicilio.codigoPostal) {
    adv.push("No se detectó Código Postal del domicilio fiscal.");
  }
  for (const r of csf.regimenes) {
    if (!r.codigoSat) {
      adv.push(`No se pudo mapear automáticamente el régimen «${r.descripcion}» a un código SAT.`);
    }
  }
  return adv;
}

function limpiarCalleYNumero(dom: CsfDomicilio): string {
  const partes = [
    dom.tipoVialidad,
    dom.nombreVialidad,
    dom.numeroExterior ? `No. ${dom.numeroExterior}` : "",
    dom.numeroInterior ? `Int. ${dom.numeroInterior}` : "",
  ]
    .map((p) => normalizarTexto(p))
    .filter(Boolean);
  return partes.join(" ");
}

/**
 * Parser principal basado en coordenadas exactas de `pdfjs-dist` (soporta tablas
 * divididas entre páginas como en las CSF oficiales del SAT).
 */
export function parsearCsfDesdeItems(
  paginas: CsfPdfPageItems[],
  archivo?: string,
  referenciaHoyIso?: string,
): CsfExtraida {
  const paginasOrdenadas = [...paginas].sort((a, b) => a.pageNumber - b.pageNumber);
  const filasP1 = paginasOrdenadas[0] ? agruparEnFilasY(paginasOrdenadas[0].items) : [];
  const todasLasFilas: Array<{ page: number; y: number; items: CsfPdfTextItem[]; text: string }> =
    [];

  for (const pag of paginasOrdenadas) {
    for (const f of agruparEnFilasY(pag.items)) {
      const text = unirItems(f.items);
      if (/^P[áa]gina \d+ de \d+$/i.test(text)) continue;
      todasLasFilas.push({ page: pag.pageNumber, y: f.y, items: f.items, text });
    }
  }

  // --- Página 1: Encabezado, identificación y domicilio ---
  let rfc = "";
  let idCif = "";
  let lugarEmision = "";
  let fechaEmision: string | null = null;
  let razonSocial = "";
  let regimenCapital = "";
  let nombreComercial = "";
  let fechaInicioOperaciones: string | null = null;
  let estatusPadron = "";
  let fechaUltimoCambioEstado: string | null = null;

  const dom: CsfDomicilio = {
    codigoPostal: "",
    tipoVialidad: "",
    nombreVialidad: "",
    numeroExterior: "",
    numeroInterior: "",
    colonia: "",
    localidad: "",
    municipio: "",
    entidadFederativa: "",
    entreCalle: "",
    yCalle: "",
    calleYNumero: "",
  };

  let emisionChunks: string[] = [];
  let enEmision = false;
  let enDomicilio = false;

  for (const f of filasP1) {
    const line = unirItems(f.items);

    const idCifMatch = line.match(/idCIF:\s*(\d+)/i);
    if (idCifMatch?.[1]) idCif = idCifMatch[1];

    if (/Lugar y Fecha de Emisi[oó]n/i.test(line)) {
      enEmision = true;
      emisionChunks = [];
      continue;
    }
    if (enEmision) {
      if (/VALIDA TU INFORMACI[OÓ]N|Datos de Identificaci[oó]n/i.test(line)) {
        enEmision = false;
      } else {
        const derecho = extraerEntreEtiquetas(f.items, 300, 620);
        if (derecho) {
          if (/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(derecho)) {
            enEmision = false;
          } else {
            emisionChunks.push(derecho);
          }
        }
      }
    }

    if (/Datos del domicilio registrado/i.test(line)) {
      enDomicilio = true;
      continue;
    }
    if (/Actividades Econ[oó]micas:/i.test(line)) {
      enDomicilio = false;
      continue;
    }

    if (!enDomicilio) {
      const mRfc = line.match(/^RFC:\s*([A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3})/i);
      if (mRfc?.[1]) rfc = mRfc[1].toUpperCase();

      const mRaz = line.match(/^Denominaci[oó]n\/Raz[oó]n Social:\s*(.*)$/i);
      if (mRaz && mRaz[1]) razonSocial = normalizarTexto(mRaz[1]);

      const mRegCap = line.match(/^R[eé]gimen Capital:\s*(.*)$/i);
      if (mRegCap && mRegCap[1]) regimenCapital = normalizarTexto(mRegCap[1]);

      const mNomCom = line.match(/^Nombre Comercial:\s*(.*)$/i);
      if (mNomCom && mNomCom[1]) nombreComercial = normalizarTexto(mNomCom[1]);

      const mIniOp = line.match(/^Fecha inicio de operaciones:\s*(.*)$/i);
      if (mIniOp && mIniOp[1]) fechaInicioOperaciones = fechaEsAIso(mIniOp[1]);

      const mEst = line.match(/^Estatus en el padr[oó]n:\s*(.*)$/i);
      if (mEst && mEst[1]) estatusPadron = normalizarTexto(mEst[1]);

      const mUlt = line.match(/^Fecha de [uú]ltimo cambio de estado:\s*(.*)$/i);
      if (mUlt && mUlt[1]) fechaUltimoCambioEstado = fechaEsAIso(mUlt[1]);
    } else {
      // Domicilio viene en tabla de 2 columnas (x < 305 izquierda, x >= 305 derecha).
      const izq = extraerEntreEtiquetas(f.items, 0, 305);
      const der = extraerEntreEtiquetas(f.items, 305, 620);

      for (const col of [izq, der]) {
        if (!col) continue;
        let m: RegExpMatchArray | null;
        if ((m = col.match(/C[oó]digo Postal:\s*(\d{5})/i)) && m[1]) dom.codigoPostal = m[1];
        else if ((m = col.match(/Tipo de Vialidad:\s*(.*)/i)))
          dom.tipoVialidad = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Nombre de Vialidad:\s*(.*)/i)))
          dom.nombreVialidad = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/N[uú]mero Exterior:\s*(.*)/i)))
          dom.numeroExterior = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/N[uú]mero Interior:\s*(.*)/i)))
          dom.numeroInterior = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Nombre de la Colonia:\s*(.*)/i)))
          dom.colonia = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Nombre de la Localidad:\s*(.*)/i)))
          dom.localidad = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Municipio o Demarcaci[oó]n Territorial:\s*(.*)/i)))
          dom.municipio = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Nombre de la Entidad Federativa:\s*(.*)/i)))
          dom.entidadFederativa = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Entre Calle:\s*(.*)/i)))
          dom.entreCalle = normalizarTexto(m[1] ?? "");
        else if ((m = col.match(/Y Calle:\s*(.*)/i))) dom.yCalle = normalizarTexto(m[1] ?? "");
      }
    }
  }

  if (emisionChunks.length > 0) {
    const emisionCompleta = normalizarTexto(emisionChunks.join(" "));
    fechaEmision = fechaEsAIso(emisionCompleta);
    lugarEmision = normalizarTexto(
      emisionCompleta.split(/\s+A\s+\d{1,2}\s+DE\s+/i)[0] ?? emisionCompleta,
    );
  }

  // Fallback para RFC si no apareció en línea "RFC:"
  if (!rfc) {
    for (const f of todasLasFilas) {
      const m = f.text.match(/\b([A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3})\b/);
      if (m?.[1]) {
        rfc = m[1].toUpperCase();
        break;
      }
    }
  }

  dom.calleYNumero = limpiarCalleYNumero(dom);

  // --- Tablas multi-página: Actividades, Regímenes, Obligaciones, Sellos ---
  type Seccion = "ninguna" | "actividades" | "regimenes" | "obligaciones" | "sello" | "pie";
  let seccion: Seccion = "ninguna";
  const actividades: CsfActividadEconomica[] = [];
  const regimenes: CsfRegimen[] = [];
  const obligaciones: CsfObligacion[] = [];

  let obligActual: {
    desc: string[];
    venc: string[];
    inicio: string | null;
    fin: string | null;
  } | null = null;

  const cerrarObligacion = () => {
    if (!obligActual) return;
    const desc = normalizarTexto(obligActual.desc.join(" "));
    const venc = normalizarTexto(obligActual.venc.join(" "));
    if (desc) {
      obligaciones.push(clasificarObligacionCsf(desc, venc, obligActual.inicio, obligActual.fin));
    }
    obligActual = null;
  };

  let cadenaChunks: string[] = [];
  let selloChunks: string[] = [];
  let subSello: "none" | "cadena" | "sello" = "none";

  for (const f of todasLasFilas) {
    const t = f.text;

    if (/^Actividades Econ[oó]micas:/i.test(t)) {
      cerrarObligacion();
      seccion = "actividades";
      continue;
    }
    if (/^Reg[ií]menes:/i.test(t)) {
      cerrarObligacion();
      seccion = "regimenes";
      continue;
    }
    if (/^Obligaciones:/i.test(t)) {
      cerrarObligacion();
      seccion = "obligaciones";
      continue;
    }
    if (/Sus datos personales son incorporados/i.test(t)) {
      cerrarObligacion();
      seccion = "pie";
      continue;
    }
    if (/Cadena Original Sello:/i.test(t)) {
      cerrarObligacion();
      seccion = "sello";
      subSello = "cadena";
      const val =
        extraerEntreEtiquetas(f.items, 160, 620) || t.replace(/^.*Cadena Original Sello:\s*/i, "");
      if (val && !/Cadena Original Sello:/i.test(val)) cadenaChunks.push(val);
      else {
        const after = val.replace(/^.*Cadena Original Sello:\s*/i, "").trim();
        if (after) cadenaChunks.push(after);
      }
      continue;
    }
    if (/Sello Digital:/i.test(t)) {
      seccion = "sello";
      subSello = "sello";
      const val =
        extraerEntreEtiquetas(f.items, 160, 620) || t.replace(/^.*Sello Digital:\s*/i, "");
      const after = val.replace(/^.*Sello Digital:\s*/i, "").trim();
      if (after) selloChunks.push(after);
      continue;
    }

    if (seccion === "actividades") {
      if (/^Orden\b.*Actividad Econ[oó]mica/i.test(t)) continue;
      const colOrden = extraerEntreEtiquetas(f.items, 0, 75);
      const colDesc = extraerEntreEtiquetas(f.items, 75, 355);
      const colPct = extraerEntreEtiquetas(f.items, 355, 430);
      const colIni = extraerEntreEtiquetas(f.items, 430, 508);
      const colFin = extraerEntreEtiquetas(f.items, 508, 620);

      if (/^\d+$/.test(colOrden)) {
        actividades.push({
          orden: Number(colOrden),
          descripcion: colDesc,
          porcentaje: Number(colPct.replace(/[^0-9.]/g, "")) || 0,
          fechaInicio: fechaEsAIso(colIni),
          fechaFin: fechaEsAIso(colFin),
        });
      } else if (colDesc && actividades.length > 0 && !/Av\. Hidalgo/i.test(t)) {
        const lastAct = actividades[actividades.length - 1];
        if (lastAct) {
          lastAct.descripcion = normalizarTexto(`${lastAct.descripcion} ${colDesc}`);
        }
      }
    } else if (seccion === "regimenes") {
      if (/^R[eé]gimen\b.*Fecha Inicio/i.test(t)) continue;
      const colDesc = extraerEntreEtiquetas(f.items, 0, 430);
      const colIni = extraerEntreEtiquetas(f.items, 430, 508);
      const colFin = extraerEntreEtiquetas(f.items, 508, 620);
      if (colDesc && RE_FECHA_DMY.test(colIni)) {
        regimenes.push({
          descripcion: colDesc,
          codigoSat: mapearRegimenSat(colDesc),
          fechaInicio: fechaEsAIso(colIni),
          fechaFin: fechaEsAIso(colFin),
        });
      } else if (colDesc && regimenes.length > 0 && !/Av\. Hidalgo/i.test(t)) {
        const last = regimenes[regimenes.length - 1];
        if (last) {
          last.descripcion = normalizarTexto(`${last.descripcion} ${colDesc}`);
          last.codigoSat = mapearRegimenSat(last.descripcion);
        }
      }
    } else if (seccion === "obligaciones") {
      if (/^Descripci[oó]n de la Obligaci[oó]n/i.test(t)) continue;
      if (/Av\. Hidalgo|denuncias@sat\.gob\.mx|Contacto:|Ciudad de M[eé]xico/i.test(t)) continue;

      let colDesc = extraerEntreEtiquetas(f.items, 0, 263);
      let colVenc = extraerEntreEtiquetas(f.items, 263, 440);
      const colIni = extraerEntreEtiquetas(f.items, 440, 510);
      const colFin = extraerEntreEtiquetas(f.items, 510, 620);

      // En el PDF oficial del SAT, "A" de "A más tardar..." suele venir pegado al último token de descripción.
      if (/\s+A$/.test(colDesc) && /^m[aá]s\s+tardar/i.test(colVenc)) {
        colDesc = colDesc.replace(/\s+A$/, "").trim();
        colVenc = `A ${colVenc}`;
      }

      if (RE_FECHA_DMY.test(colIni)) {
        cerrarObligacion();
        obligActual = {
          desc: colDesc ? [colDesc] : [],
          venc: colVenc ? [colVenc] : [],
          inicio: fechaEsAIso(colIni),
          fin: fechaEsAIso(colFin),
        };
      } else if (obligActual) {
        if (colDesc) obligActual.desc.push(colDesc);
        if (colVenc) obligActual.venc.push(colVenc);
      }
    } else if (seccion === "sello") {
      if (/Av\. Hidalgo|Gobierno de|Hacienda|denuncias@sat\.gob\.mx|5562722728/i.test(t)) {
        subSello = "none";
        continue;
      }
      const soloValor = extraerEntreEtiquetas(f.items, 160, 620) || t;
      if (subSello === "cadena") cadenaChunks.push(soloValor);
      else if (subSello === "sello") selloChunks.push(soloValor);
    }
  }

  cerrarObligacion();

  const cadenaOriginal = cadenaChunks.join("").replace(/\s+/g, "");
  const selloDigital = selloChunks.join("").replace(/\s+/g, "");
  const vigencia = calcularVigenciaCsf(fechaEmision, referenciaHoyIso);

  const csf: CsfExtraida = {
    ...(archivo !== undefined ? { archivo } : {}),
    origen: "pdf_coords",
    rfc,
    idCif,
    razonSocial,
    regimenCapital,
    nombreComercial,
    lugarEmision,
    fechaEmision,
    fechaInicioOperaciones,
    estatusPadron,
    estatusNormalizado: normalizarEstatusPadron(estatusPadron),
    fechaUltimoCambioEstado,
    domicilio: dom,
    actividades,
    regimenes,
    obligaciones,
    cadenaOriginal,
    selloDigital,
    vigencia,
    advertencias: [],
  };
  csf.advertencias = generarAdvertenciasCsf(csf);
  return csf;
}

/**
 * Parser de respaldo para texto plano (p. ej. OCR de una CSF escaneada).
 */
export function parsearCsfDesdeTexto(
  texto: string,
  archivo?: string,
  origen: "pdf_text" | "ocr" = "ocr",
  referenciaHoyIso?: string,
): CsfExtraida {
  const lineas = texto
    .split(/\r?\n/)
    .map((l) => normalizarTexto(l))
    .filter(Boolean);

  const rfc =
    extraerCampoKV(lineas, /^RFC:\s*([A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3})/i).toUpperCase() ||
    (texto.match(/\b([A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3})\b/)?.[1]?.toUpperCase() ?? "");
  const idCif = texto.match(/idCIF:\s*(\d+)/i)?.[1] ?? "";
  const razonSocial = extraerCampoKV(lineas, /^Denominaci[oó]n\/Raz[oó]n Social:\s*(.+)/i);
  const regimenCapital = extraerCampoKV(lineas, /^R[eé]gimen Capital:\s*(.+)/i);
  const nombreComercial = extraerCampoKV(lineas, /^Nombre Comercial:\s*(.+)/i);
  const fechaInicioOperaciones = fechaEsAIso(
    extraerCampoKV(lineas, /^Fecha inicio de operaciones:\s*(.+)/i),
  );
  const estatusPadron = extraerCampoKV(lineas, /^Estatus en el padr[oó]n:\s*(.+)/i);
  const fechaUltimoCambioEstado = fechaEsAIso(
    extraerCampoKV(lineas, /^Fecha de [uú]ltimo cambio de estado:\s*(.+)/i),
  );
  const emisionMatch = texto.match(/A\s+(\d{1,2}\s+DE\s+[A-ZÁÉÍÓÚÑ]+\s+DE\s+\d{4})/i);
  const fechaEmision = emisionMatch ? fechaEsAIso(emisionMatch[1]) : null;

  const dom: CsfDomicilio = {
    codigoPostal: texto.match(/C[oó]digo Postal:\s*(\d{5})/i)?.[1] ?? "",
    tipoVialidad: extraerCampoKV(lineas, /Tipo de Vialidad:\s*([^\n]+)/i),
    nombreVialidad: extraerCampoKV(lineas, /Nombre de Vialidad:\s*([^\n]+)/i),
    numeroExterior: extraerCampoKV(lineas, /N[uú]mero Exterior:\s*([^\n]+)/i),
    numeroInterior: extraerCampoKV(lineas, /N[uú]mero Interior:\s*([^\n]+)/i),
    colonia: extraerCampoKV(lineas, /Nombre de la Colonia:\s*([^\n]+)/i),
    localidad: extraerCampoKV(lineas, /Nombre de la Localidad:\s*([^\n]+)/i),
    municipio: extraerCampoKV(lineas, /Municipio o Demarcaci[oó]n Territorial:\s*([^\n]+)/i),
    entidadFederativa: extraerCampoKV(lineas, /Nombre de la Entidad Federativa:\s*([^\n]+)/i),
    entreCalle: extraerCampoKV(lineas, /Entre Calle:\s*([^\n]+)/i),
    yCalle: extraerCampoKV(lineas, /Y Calle:\s*([^\n]+)/i),
    calleYNumero: "",
  };
  dom.calleYNumero = limpiarCalleYNumero(dom);

  const regimenes: CsfRegimen[] = [];
  for (const linea of lineas) {
    if (/r[eé]gimen/i.test(linea) && !/r[eé]gimen capital/i.test(linea)) {
      const cod = mapearRegimenSat(linea);
      if (cod && !regimenes.some((r) => r.codigoSat === cod)) {
        const fechaMatch = linea.match(/(\d{2}\/\d{2}\/\d{4})/);
        regimenes.push({
          descripcion: linea.replace(/\d{2}\/\d{2}\/\d{4}.*/, "").trim(),
          codigoSat: cod,
          fechaInicio: fechaMatch ? fechaEsAIso(fechaMatch[1]) : null,
          fechaFin: null,
        });
      }
    }
  }

  const csf: CsfExtraida = {
    ...(archivo !== undefined ? { archivo } : {}),
    origen,
    rfc,
    idCif,
    razonSocial,
    regimenCapital,
    nombreComercial,
    lugarEmision: "",
    fechaEmision,
    fechaInicioOperaciones,
    estatusPadron,
    estatusNormalizado: normalizarEstatusPadron(estatusPadron),
    fechaUltimoCambioEstado,
    domicilio: dom,
    actividades: [],
    regimenes,
    obligaciones: [],
    cadenaOriginal: "",
    selloDigital: "",
    vigencia: calcularVigenciaCsf(fechaEmision, referenciaHoyIso),
    advertencias: [],
  };
  csf.advertencias = generarAdvertenciasCsf(csf);
  return csf;
}

/**
 * Extrae una CSF desde un archivo PDF en el navegador (primero capa digital
 * con coordenadas exactas de `pdfjs-dist`; si es escaneado, fallback a OCR).
 */
export async function extraerCsfDeArchivo(
  file: File,
  onProgreso?: (mensaje: string) => void,
): Promise<CsfExtraida> {
  if (/^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) {
    onProgreso?.(`Aplicando OCR local a imagen ${file.name}…`);
    const { procesarImagenOcr } = await import("@/kontia/services/importer/ocr");
    const ocrImg = await procesarImagenOcr(file, (p) => onProgreso?.(p.mensaje));
    return parsearCsfDesdeTexto(ocrImg.texto, file.name, "ocr");
  }

  onProgreso?.(`Leyendo ${file.name}…`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const task = pdfjs.getDocument({ data: bytes });
  const paginas: CsfPdfPageItems[] = [];
  let totalChars = 0;

  try {
    const doc = await task.promise;
    for (let p = 1; p <= doc.numPages; p++) {
      onProgreso?.(`Extrayendo página ${p}/${doc.numPages} de ${file.name}…`);
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: CsfPdfTextItem[] = [];
      for (const raw of content.items as Array<{
        str?: string;
        transform?: number[];
        width?: number;
      }>) {
        const str = typeof raw.str === "string" ? raw.str : "";
        if (!str.trim()) continue;
        const t = Array.isArray(raw.transform) ? raw.transform : [];
        items.push({
          str,
          x: typeof t[4] === "number" ? t[4] : 0,
          y: typeof t[5] === "number" ? t[5] : 0,
          width: typeof raw.width === "number" ? raw.width : 0,
        });
        totalChars += str.replace(/[^A-Za-z0-9]/g, "").length;
      }
      paginas.push({ pageNumber: p, items });
    }
  } finally {
    await task.destroy();
  }

  if (totalChars >= 80) {
    const csf = parsearCsfDesdeItems(paginas, file.name);
    if (csf.rfc) return csf;
  }

  onProgreso?.(`PDF escaneado detectado; aplicando OCR local a ${file.name}…`);
  const { procesarPdfOcr } = await import("@/kontia/services/importer/ocr");
  const ocrRes = await procesarPdfOcr(file, (p) => onProgreso?.(p.mensaje));
  return parsearCsfDesdeTexto(ocrRes.texto, file.name, "ocr");
}
