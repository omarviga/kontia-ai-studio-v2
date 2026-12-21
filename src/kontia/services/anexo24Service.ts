/**
 * KONTIA — Exportadores XML de Contabilidad Electrónica (Anexo 24)
 * ---------------------------------------------------------------------------
 * Genera catálogo, balanza, pólizas y ambos auxiliares (Anexo 24 1.3).
 * La validación XSD y el empaquetado final se realizan en el servidor contable.
 * Generar XML no equivale a presentarlo ni a obtener aceptación del SAT.
 */

export const NS_CATALOGO = 'http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/CatalogoCuentas';
export const NS_BALANZA = 'http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/BalanzaComprobacion';

const MESES = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'] as const;

/**Tipos de cuenta de KONTIA → Naturaleza del Anexo 24 (D deudora / A acreedora). */
export const NATURALEZA_POR_TIPO: Record<string, 'D' | 'A'> = {
  asset: 'D',
  cost: 'D',
  expense: 'D',
  liability: 'A',
  equity: 'A',
  revenue: 'A',
  income: 'A',
};

const RFC_PATRON = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

function escaparXml(valor: string): string {
  return valor
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Importes del SAT: decimal con hasta 2 decimales (se emiten siempre 2). */
export function formatearImporte(n: number): string {
  if (!Number.isFinite(n)) throw new Error("Importe monetario no finito.");
  const valor = n;
  return (Math.round((valor + Number.EPSILON) * 100) / 100).toFixed(2);
}

export function validarRfc(rfc: string): boolean {
  const valor = String(rfc ?? '').trim().toUpperCase();
  if (!RFC_PATRON.test(valor)) return false;
  // El RFC embebe la fecha de constitución/nacimiento (AAMMDD). El XSD del SAT
  // rechaza fechas imposibles (p. ej. mes 13), así que se validan aquí.
  const inicioFecha = valor.length === 12 ? 3 : 4;
  const digitos = valor.slice(inicioFecha, inicioFecha + 6);
  const mes = Number(digitos.slice(2, 4));
  const dia = Number(digitos.slice(4, 6));
  return mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31;
}

export interface CuentaCatalogo {
  /** Clave de la cuenta (NumCta). */
  codigo: string;
  nombre: string;
  /** Código agrupador del SAT (CodAgrup). */
  codigoAgrupador: string;
  /** Tipo interno de KONTIA: asset, liability, equity, revenue, expense, cost. */
  tipo: string;
  /** Nivel jerárquico. Por omisión 1 (catálogo plano). */
  nivel?: number;
  /** Cuenta padre, si existe. */
  subcuentaDe?: string | null;
}

export interface CuentaBalanza {
  numCta: string;
  saldoIni: number;
  debe: number;
  haber: number;
  saldoFin: number;
}

export interface ResultadoXml {
  xml: string;
  advertencias: string[];
}

function encabezadoXml(): string {
  return '<?xml version="1.0" encoding="UTF-8"?>';
}

function validarPeriodo(anio: number, mes: string, permitirMes13 = false): void {
  const meses = permitirMes13 ? [...MESES, '13'] : [...MESES];
  if (!meses.includes(mes)) {
    throw new Error(`Mes inválido: «${mes}». Debe ser ${permitirMes13 ? '01–13' : '01–12'}.`);
  }
  if (!Number.isInteger(anio) || anio < 2015 || anio > 2099) {
    throw new Error(`Año inválido: ${anio}. El XSD admite 2015–2099.`);
  }
}

/**
 * Catálogo de cuentas XML (Anexo 24, versión 1.3).
 * Requiere RFC válido, período válido y al menos una cuenta con código, nombre y agrupador.
 */
export function generarCatalogoCuentasXml(entrada: {
  rfc: string;
  anio: number;
  mes: string;
  cuentas: CuentaCatalogo[];
}): ResultadoXml {
  const rfc = String(entrada.rfc ?? '').trim().toUpperCase();
  if (!validarRfc(rfc)) throw new Error(`RFC inválido para el catálogo: «${rfc}».`);
  validarPeriodo(entrada.anio, entrada.mes);
  if (entrada.cuentas.length === 0) {
    throw new Error('El catálogo necesita al menos una cuenta.');
  }
  const advertencias: string[] = [];
  const vistos = new Set<string>();
  const lineas: string[] = [];
  for (const c of entrada.cuentas) {
    const codigo = String(c.codigo ?? '').trim();
    const nombre = String(c.nombre ?? '').trim();
    const agrupador = String(c.codigoAgrupador ?? '').trim();
    if (!codigo) throw new Error('Cuenta sin código (NumCta).');
    if (!nombre) throw new Error(`Cuenta ${codigo} sin nombre (Desc).`);
    if (!agrupador) throw new Error(`Cuenta ${codigo} sin código agrupador (CodAgrup).`);
    if (vistos.has(codigo)) {
      advertencias.push(`Cuenta duplicada ${codigo}: se exporta una sola vez.`);
      continue;
    }
    vistos.add(codigo);
    const naturaleza = NATURALEZA_POR_TIPO[c.tipo] ?? 'D';
    if (!NATURALEZA_POR_TIPO[c.tipo]) {
      advertencias.push(`Cuenta ${codigo}: tipo «${c.tipo}» desconocido, se usa naturaleza deudora.`);
    }
    const nivel = Math.max(1, Math.trunc(c.nivel ?? 1));
    const subcuentaDe = c.subcuentaDe
      ? ` SubCtaDe="${escaparXml(String(c.subcuentaDe).trim())}"`
      : '';
    lineas.push(
      `    <catalogocuentas:Ctas CodAgrup="${escaparXml(agrupador)}" NumCta="${escaparXml(codigo)}"` +
        ` Desc="${escaparXml(nombre)}"${subcuentaDe} Nivel="${nivel}" Natur="${naturaleza}" />`
    );
  }
  const xml = [
    encabezadoXml(),
    `<catalogocuentas:Catalogo xmlns:catalogocuentas="${NS_CATALOGO}"` +
      ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
      ` xsi:schemaLocation="${NS_CATALOGO} ${NS_CATALOGO}/CatalogoCuentas_1_3.xsd"` +
      ` Version="1.3" RFC="${escaparXml(rfc)}" Mes="${entrada.mes}" Anio="${entrada.anio}">`,
    ...lineas,
    '</catalogocuentas:Catalogo>',
    '',
  ].join('\n');
  return { xml, advertencias };
}

/**
 * Balanza de comprobación XML (Anexo 24, versión 1.3).
 *
 * `Mes` admite 13 en la balanza (ajuste anual). `TipoEnvio` es N (normal) o C (complementaria).
 * No se firma: el XSD permite omitir Sello/noCertificado/Certificado.
 */
export function generarBalanzaXml(entrada: {
  rfc: string;
  anio: number;
  mes: string;
  tipoEnvio?: 'N' | 'C';
  fechaModificacion?: string;
  cuentas: CuentaBalanza[];
}): ResultadoXml & { cuadra: boolean; totales: { debe: number; haber: number; saldoIni: number; saldoFin: number } } {
  const rfc = String(entrada.rfc ?? '').trim().toUpperCase();
  if (!validarRfc(rfc)) throw new Error(`RFC inválido para la balanza: «${rfc}».`);
  validarPeriodo(entrada.anio, entrada.mes, true);
  if (entrada.cuentas.length === 0) {
    throw new Error(
      'La balanza necesita al menos una cuenta con movimientos. Genera pólizas o apertura primero.'
    );
  }
  const tipoEnvio = entrada.tipoEnvio ?? 'N';
  if (tipoEnvio !== 'N' && tipoEnvio !== 'C') throw new Error('TipoEnvio debe ser N o C.');

  let debe = 0;
  let haber = 0;
  let saldoIni = 0;
  let saldoFin = 0;
  const lineas: string[] = [];
  for (const c of entrada.cuentas) {
    const numCta = String(c.numCta ?? '').trim();
    if (!numCta) throw new Error('Balanza con cuenta sin NumCta.');
    debe += c.debe;
    haber += c.haber;
    saldoIni += c.saldoIni;
    saldoFin += c.saldoFin;
    lineas.push(
      `    <BCE:Ctas NumCta="${escaparXml(numCta)}" SaldoIni="${formatearImporte(c.saldoIni)}"` +
        ` Debe="${formatearImporte(c.debe)}" Haber="${formatearImporte(c.haber)}"` +
        ` SaldoFin="${formatearImporte(c.saldoFin)}" />`
    );
  }
  const cuadra = Math.abs(debe - haber) < 0.01;
  const advertencias: string[] = [];
  if (!cuadra) {
    advertencias.push(
      `La balanza no cuadra: debe ${formatearImporte(debe)} vs haber ${formatearImporte(haber)}.`
    );
  }
  const fechaMod = entrada.fechaModificacion
    ? ` FechaModBal="${escaparXml(entrada.fechaModificacion)}"`
    : '';
  const xml = [
    encabezadoXml(),
    `<BCE:Balanza xmlns:BCE="${NS_BALANZA}"` +
      ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
      ` xsi:schemaLocation="${NS_BALANZA} ${NS_BALANZA}/BalanzaComprobacion_1_3.xsd"` +
      ` Version="1.3" RFC="${escaparXml(rfc)}"` +
      ` Mes="${entrada.mes}" Anio="${entrada.anio}" TipoEnvio="${tipoEnvio}"${fechaMod}>`,
    ...lineas,
    '</BCE:Balanza>',
    '',
  ].join('\n');
  return {
    xml,
    advertencias,
    cuadra,
    totales: { debe, haber, saldoIni, saldoFin },
  };
}

/** Mapea las filas de `calcularBalanza` a las cuentas del XML, omitiendo cuentas en cero. */
export function mapearBalanzaAXml(
  filas: Array<{
    code: string;
    saldoInicial: number;
    cargos: number;
    abonos: number;
    saldoFinal: number;
  }>
): CuentaBalanza[] {
  return filas
    .filter(
      (f) =>
        Math.abs(f.saldoInicial) > 0.004 ||
        Math.abs(f.cargos) > 0.004 ||
        Math.abs(f.abonos) > 0.004 ||
        Math.abs(f.saldoFinal) > 0.004
    )
    .map((f) => ({
      numCta: f.code,
      saldoIni: f.saldoInicial,
      debe: f.cargos,
      haber: f.abonos,
      saldoFin: f.saldoFinal,
    }));
}

export const nombreArchivoCatalogo = (rfc: string, anio: number, mes: string): string =>
  `${rfc.toUpperCase()}${anio}${mes}CT.xml`;
export const nombreArchivoBalanza = (rfc: string, anio: number, mes: string): string =>
  `${rfc.toUpperCase()}${anio}${mes}BN.xml`;

// ---------------------------------------------------------------------------
// Pólizas del periodo (Anexo 24 v1.3) — ns .../1_3/PolizasPeriodo
// ---------------------------------------------------------------------------

export const NS_POLIZAS = 'http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/PolizasPeriodo';

/** Tipos de solicitud del layout: AF (actos fiscales), FC, DE, CO. */
export const TIPOS_SOLICITUD = ['AF', 'FC', 'DE', 'CO'] as const;
export type TipoSolicitud = (typeof TIPOS_SOLICITUD)[number];

export interface ChequePoliza {
  /** Número del cheque emitido (1–20). */
  num: string;
  /** Banco nacional emisor (catálogo c_Banco). */
  banEmisNal: string;
  /** Nombre del banco extranjero emisor, si aplica. */
  banEmisExt?: string;
  /** Cuenta de origen de los recursos (1–50). */
  ctaOri: string;
  fecha: string;
  benef: string;
  rfc: string;
  monto: number;
  moneda?: string;
  tipCamb?: number;
}

export interface TransferenciaPoliza {
  ctaOri?: string;
  bancoOriNal: string;
  bancoOriExt?: string;
  ctaDest: string;
  bancoDestNal: string;
  bancoDestExt?: string;
  fecha: string;
  benef: string;
  rfc: string;
  monto: number;
  moneda?: string;
  tipCamb?: number;
}

/** Tarjeta corporativa u otro método de pago distinto de cheque/transferencia. */
export interface OtroMetodoPagoPoliza {
  /** Catálogo SAT c_MetPagos (p. ej. 04 tarjeta de crédito, 28 tarjeta de débito). */
  metPagoPol: string;
  fecha: string;
  benef: string;
  rfc: string;
  monto: number;
  moneda?: string;
  tipCamb?: number;
}

export interface TransaccionPoliza {
  comprobantes?: Array<{ uuidCfdi: string; rfc: string; montoTotal: number }>;
  cheques?: ChequePoliza[];
  transferencias?: TransferenciaPoliza[];
  otrosMetodosPago?: OtroMetodoPagoPoliza[];
  numCta: string;
  desCta: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface PolizaXml {
  /** Identificador único de la póliza (NumUnIdenPol). */
  numUnIdenPol: string;
  fecha: string;
  concepto: string;
  transacciones: TransaccionPoliza[];
}

/**
 * Pólizas del periodo XML (Anexo 24 v1.3).
 *
 * Reglas que se validan:
 *  - RFC, mes 01–12 y TipoSolicitud del catálogo AF/FC/DE/CO.
 *  - Al menos una póliza, y cada póliza al menos una transacción.
 *  - Cada transacción: cuenta, descripción, concepto y exactamente un importe (debe o haber > 0).
 *  - La póliza debe cuadrar (suma debe = suma haber). Si no cuadra, se marca y NO se permite
 *    presentarla desde la pantalla.
 *
 * No se firma (Sello/noCertificado/Certificado opcionales en el XSD; el SAT exige e.firma para
 * presentar). Se incluyen CompNal cuando la fuente tiene soporte CFDI, y Cheque /
 * Transferencia / OtrMetodoPago cuando la transacción tiene flujo monetario asociado.
 */
export function generarPolizasXml(entrada: {
  rfc: string;
  anio: number;
  mes: string;
  tipoSolicitud?: TipoSolicitud;
  numOrden?: string;
  numTramite?: string;
  polizas: PolizaXml[];
}): ResultadoXml & { cuadran: boolean; totalDebe: number; totalHaber: number } {
  const rfc = String(entrada.rfc ?? '').trim().toUpperCase();
  if (!validarRfc(rfc)) throw new Error(`RFC inválido para las pólizas: «${rfc}».`);
  validarPeriodo(entrada.anio, entrada.mes);
  const tipoSolicitud = entrada.tipoSolicitud ?? 'AF';
  if (!TIPOS_SOLICITUD.includes(tipoSolicitud)) {
    throw new Error(`TipoSolicitud inválido: «${tipoSolicitud}». Debe ser AF, FC, DE o CO.`);
  }
  if (entrada.numOrden && !/^[A-Z]{3}\d{7}\/\d{2}$/.test(entrada.numOrden)) {
    throw new Error(`NumOrden inválido: «${entrada.numOrden}». Formato esperado: ABC1234567/12.`);
  }
  if (entrada.numTramite && !/^[A-Z]{2}\d{12}$/.test(entrada.numTramite)) {
    throw new Error(`NumTramite inválido: «${entrada.numTramite}». Formato esperado: AB123456789012.`);
  }
  if (entrada.polizas.length === 0) {
    throw new Error('No hay pólizas contabilizadas en el período: no se genera un archivo vacío.');
  }

  const advertencias: string[] = [];
  const lineasPoliza: string[] = [];
  let totalDebe = 0;
  let totalHaber = 0;
  let cuadran = true;

  for (const poliza of entrada.polizas) {
    const numUnIdenPol = String(poliza.numUnIdenPol ?? '').trim();
    if (!numUnIdenPol) throw new Error('Póliza sin NumUnIdenPol.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(poliza.fecha ?? '').trim())) {
      throw new Error(`Póliza ${numUnIdenPol}: fecha inválida «${poliza.fecha}».`);
    }
    if (!String(poliza.concepto ?? '').trim()) {
      throw new Error(`Póliza ${numUnIdenPol} sin concepto.`);
    }
    if (poliza.transacciones.length === 0) {
      throw new Error(`Póliza ${numUnIdenPol} sin transacciones.`);
    }

    let debePoliza = 0;
    let haberPoliza = 0;
    const transacciones: string[] = [];
    for (const t of poliza.transacciones) {
      if (!String(t.numCta ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: transacción sin cuenta.`);
      if (!String(t.desCta ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: transacción sin descripción de cuenta.`);
      if (!String(t.concepto ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: transacción sin concepto.`);
      const debe = Number(t.debe);
      const haber = Number(t.haber);
      if (!Number.isFinite(debe) || !Number.isFinite(haber) || debe < 0 || haber < 0) throw new Error(`Póliza ${numUnIdenPol}: importe inválido.`);
      if (debe === 0 && haber === 0) {
        throw new Error(`Póliza ${numUnIdenPol}: transacción con debe y haber en cero.`);
      }
      if (debe > 0 && haber > 0) {
        throw new Error(`Póliza ${numUnIdenPol}: transacción con debe y haber al mismo tiempo.`);
      }
      debePoliza += debe;
      haberPoliza += haber;
      const comprobantesXml = (t.comprobantes ?? []).map(c => {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.uuidCfdi) || !validarRfc(c.rfc) || c.montoTotal < 0) throw new Error('Comprobante soporte inválido.');
        return `<PLZ:CompNal UUID_CFDI="${escaparXml(c.uuidCfdi.toUpperCase())}" RFC="${escaparXml(String(c.rfc).trim().toUpperCase())}" MontoTotal="${formatearImporte(c.montoTotal)}" />`;
      }).join('');
      const chequesXml = (t.cheques ?? []).map(x => {
        if (!String(x.num ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: cheque sin número.`);
        if (!String(x.banEmisNal ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: cheque sin banco emisor.`);
        if (!String(x.ctaOri ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: cheque sin cuenta de origen.`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.fecha ?? '').trim())) throw new Error(`Póliza ${numUnIdenPol}: cheque con fecha inválida.`);
        if (!String(x.benef ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: cheque sin beneficiario.`);
        if (!validarRfc(x.rfc)) throw new Error(`Póliza ${numUnIdenPol}: cheque con RFC inválido.`);
        if (!(Number(x.monto) > 0)) throw new Error(`Póliza ${numUnIdenPol}: cheque con monto inválido.`);
        return `<PLZ:Cheque` +
          ` Num="${escaparXml(String(x.num).trim())}"` +
          ` BanEmisNal="${escaparXml(String(x.banEmisNal).trim())}"` +
          (x.banEmisExt ? ` BanEmisExt="${escaparXml(String(x.banEmisExt).trim())}"` : '') +
          ` CtaOri="${escaparXml(String(x.ctaOri).trim())}"` +
          ` Fecha="${escaparXml(String(x.fecha).trim())}"` +
          ` Benef="${escaparXml(String(x.benef).trim())}"` +
          ` RFC="${escaparXml(String(x.rfc).trim().toUpperCase())}"` +
          ` Monto="${formatearImporte(Number(x.monto))}"` +
          (x.moneda ? ` Moneda="${escaparXml(String(x.moneda).trim())}"` : '') +
          (x.tipCamb !== undefined ? ` TipCamb="${x.tipCamb}"` : '') +
          ` />`;
      }).join('');
      const transferenciasXml = (t.transferencias ?? []).map(x => {
        if (!String(x.bancoOriNal ?? '').trim() || !String(x.ctaDest ?? '').trim() || !String(x.bancoDestNal ?? '').trim()) {
          throw new Error(`Póliza ${numUnIdenPol}: transferencia sin banco de origen, cuenta destino o banco destino.`);
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.fecha ?? '').trim())) throw new Error(`Póliza ${numUnIdenPol}: transferencia con fecha inválida.`);
        if (!String(x.benef ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: transferencia sin beneficiario.`);
        if (!validarRfc(x.rfc)) throw new Error(`Póliza ${numUnIdenPol}: transferencia con RFC inválido.`);
        if (!(Number(x.monto) > 0)) throw new Error(`Póliza ${numUnIdenPol}: transferencia con monto inválido.`);
        return `<PLZ:Transferencia` +
          (x.ctaOri ? ` CtaOri="${escaparXml(String(x.ctaOri).trim())}"` : '') +
          ` BancoOriNal="${escaparXml(String(x.bancoOriNal).trim())}"` +
          (x.bancoOriExt ? ` BancoOriExt="${escaparXml(String(x.bancoOriExt).trim())}"` : '') +
          ` CtaDest="${escaparXml(String(x.ctaDest).trim())}"` +
          ` BancoDestNal="${escaparXml(String(x.bancoDestNal).trim())}"` +
          (x.bancoDestExt ? ` BancoDestExt="${escaparXml(String(x.bancoDestExt).trim())}"` : '') +
          ` Fecha="${escaparXml(String(x.fecha).trim())}"` +
          ` Benef="${escaparXml(String(x.benef).trim())}"` +
          ` RFC="${escaparXml(String(x.rfc).trim().toUpperCase())}"` +
          ` Monto="${formatearImporte(Number(x.monto))}"` +
          (x.moneda ? ` Moneda="${escaparXml(String(x.moneda).trim())}"` : '') +
          (x.tipCamb !== undefined ? ` TipCamb="${x.tipCamb}"` : '') +
          ` />`;
      }).join('');
      const otrosMetodosXml = (t.otrosMetodosPago ?? []).map(x => {
        if (!String(x.metPagoPol ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: otro método de pago sin MetPagoPol.`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.fecha ?? '').trim())) throw new Error(`Póliza ${numUnIdenPol}: otro método de pago con fecha inválida.`);
        if (!String(x.benef ?? '').trim()) throw new Error(`Póliza ${numUnIdenPol}: otro método de pago sin beneficiario.`);
        if (!validarRfc(x.rfc)) throw new Error(`Póliza ${numUnIdenPol}: otro método de pago con RFC inválido.`);
        if (!(Number(x.monto) > 0)) throw new Error(`Póliza ${numUnIdenPol}: otro método de pago con monto inválido.`);
        return `<PLZ:OtrMetodoPago` +
          ` MetPagoPol="${escaparXml(String(x.metPagoPol).trim())}"` +
          ` Fecha="${escaparXml(String(x.fecha).trim())}"` +
          ` Benef="${escaparXml(String(x.benef).trim())}"` +
          ` RFC="${escaparXml(String(x.rfc).trim().toUpperCase())}"` +
          ` Monto="${formatearImporte(Number(x.monto))}"` +
          (x.moneda ? ` Moneda="${escaparXml(String(x.moneda).trim())}"` : '') +
          (x.tipCamb !== undefined ? ` TipCamb="${x.tipCamb}"` : '') +
          ` />`;
      }).join('');
      transacciones.push(
        `      <PLZ:Transaccion NumCta="${escaparXml(String(t.numCta).trim())}"` +
          ` DesCta="${escaparXml(String(t.desCta).trim())}"` +
          ` Concepto="${escaparXml(String(t.concepto).trim())}"` +
          ` Debe="${formatearImporte(debe)}" Haber="${formatearImporte(haber)}">` +
          comprobantesXml + chequesXml + transferenciasXml + otrosMetodosXml +
          '</PLZ:Transaccion>'
      );
    }
    if (Math.round(debePoliza * 100) !== Math.round(haberPoliza * 100)) {
      throw new Error(
        `La póliza ${numUnIdenPol} no puede exportarse porque no se encuentra balanceada ` +
          `(debe ${formatearImporte(debePoliza)} vs haber ${formatearImporte(haberPoliza)}).`
      );
    }
    totalDebe += debePoliza;
    totalHaber += haberPoliza;
    lineasPoliza.push(
      `    <PLZ:Poliza NumUnIdenPol="${escaparXml(numUnIdenPol)}" Fecha="${escaparXml(String(poliza.fecha).trim())}"` +
        ` Concepto="${escaparXml(String(poliza.concepto).trim())}">`,
      ...transacciones,
      '    </PLZ:Poliza>'
    );
  }

  const numOrden = entrada.numOrden ? ` NumOrden="${escaparXml(entrada.numOrden)}"` : '';
  const numTramite = entrada.numTramite ? ` NumTramite="${escaparXml(entrada.numTramite)}"` : '';
  const xml = [
    encabezadoXml(),
    `<PLZ:Polizas xmlns:PLZ="${NS_POLIZAS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
      ` xsi:schemaLocation="${NS_POLIZAS} ${NS_POLIZAS}/PolizasPeriodo_1_3.xsd"` +
      ` Version="1.3" RFC="${escaparXml(rfc)}"` +
      ` Mes="${entrada.mes}" Anio="${entrada.anio}" TipoSolicitud="${tipoSolicitud}"` +
      `${numOrden}${numTramite}>`,
    ...lineasPoliza,
    '</PLZ:Polizas>',
    '',
  ].join('\n');
  return { xml, advertencias, cuadran, totalDebe, totalHaber };
}

export const nombreArchivoPolizas = (rfc: string, anio: number, mes: string): string =>
  `${rfc.toUpperCase()}${anio}${mes}PL.xml`;

// ---------------------------------------------------------------------------
// Auxiliar de cuentas (Anexo 24 v1.3) — ns .../1_3/AuxiliarCtas
// ---------------------------------------------------------------------------

export const NS_AUXILIAR_CTAS = 'http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/AuxiliarCtas';

/** Tipos de solicitud del auxiliar (XSD): AF, FC, DE, CO. El MVP usa FC. */
export const TIPOS_SOLICITUD_AUXILIAR = ['AF', 'FC', 'DE', 'CO'] as const;
export type TipoSolicitudAuxiliar = (typeof TIPOS_SOLICITUD_AUXILIAR)[number];

export interface DetalleAuxiliarXml {
  fecha: string;
  numUnIdenPol: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface CuentaAuxiliarXml {
  numCta: string;
  desCta: string;
  saldoIni: number;
  saldoFin: number;
  detalles: DetalleAuxiliarXml[];
}

/**
 * Auxiliar de cuentas XML (Anexo 24 v1.3).
 *
 * Exige al menos una cuenta con detalle, fechas/montos válidos y `TipoSolicitud` del catálogo.
 * No se firma (el SAT exige FIEL para presentar); no se incluyen Sello/Certificado.
 */
export function generarAuxiliarCuentasXml(entrada: {
  rfc: string;
  anio: number;
  mes: string;
  tipoSolicitud?: TipoSolicitudAuxiliar;
  numOrden?: string;
  numTramite?: string;
  cuentas: CuentaAuxiliarXml[];
}): ResultadoXml {
  const rfc = String(entrada.rfc ?? '').trim().toUpperCase();
  if (!validarRfc(rfc)) throw new Error(`RFC inválido para el auxiliar de cuentas: «${rfc}».`);
  validarPeriodo(entrada.anio, entrada.mes);
  const tipoSolicitud = entrada.tipoSolicitud ?? 'FC';
  if (!TIPOS_SOLICITUD_AUXILIAR.includes(tipoSolicitud)) {
    throw new Error(`TipoSolicitud inválido para auxiliar: «${tipoSolicitud}». Debe ser AF, FC, DE o CO.`);
  }
  if (entrada.cuentas.length === 0) {
    throw new Error('El auxiliar de cuentas requiere al menos una cuenta con movimientos.');
  }

  const advertencias: string[] = [];
  const lineasCuenta: string[] = [];
  for (const cuenta of entrada.cuentas) {
    const numCta = String(cuenta.numCta ?? '').trim();
    const desCta = String(cuenta.desCta ?? '').trim();
    if (!numCta) throw new Error('Cuenta del auxiliar sin NumCta.');
    if (!desCta) throw new Error(`Cuenta ${numCta} sin descripción.`);
    if (!Number.isFinite(Number(cuenta.saldoIni)) || !Number.isFinite(Number(cuenta.saldoFin))) {
      throw new Error(`Cuenta ${numCta}: saldos inválidos.`);
    }
    if (cuenta.detalles.length === 0) {
      throw new Error(`Cuenta ${numCta} sin DetalleAux: el XSD exige al menos una partida.`);
    }
    const detalles: string[] = [];
    let debeCuenta = 0;
    let haberCuenta = 0;
    for (const d of cuenta.detalles) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.fecha ?? '').trim())) {
        throw new Error(`Cuenta ${numCta}: fecha inválida «${d.fecha}».`);
      }
      if (!String(d.numUnIdenPol ?? '').trim()) {
        throw new Error(`Cuenta ${numCta}: partida sin NumUnIdenPol.`);
      }
      if (!String(d.concepto ?? '').trim()) {
        throw new Error(`Cuenta ${numCta}: partida sin concepto.`);
      }
      const debe = Number(d.debe);
      const haber = Number(d.haber);
      if (!Number.isFinite(debe) || !Number.isFinite(haber) || debe < 0 || haber < 0) {
        throw new Error(`Cuenta ${numCta}: importes inválidos (${d.debe}/${d.haber}).`);
      }
      if (debe === 0 && haber === 0) {
        throw new Error(`Cuenta ${numCta}: partida con debe y haber en cero.`);
      }
      debeCuenta += debe;
      haberCuenta += haber;
      detalles.push(
        `      <AUX:DetalleAux Fecha="${escaparXml(String(d.fecha).trim())}"` +
          ` NumUnIdenPol="${escaparXml(String(d.numUnIdenPol).trim())}"` +
          ` Concepto="${escaparXml(String(d.concepto).trim())}"` +
          ` Debe="${formatearImporte(debe)}" Haber="${formatearImporte(haber)}" />`
      );
    }
    advertencias.push(
      `Cuenta ${numCta}: debe ${formatearImporte(debeCuenta)} / haber ${formatearImporte(haberCuenta)}.`
    );
    lineasCuenta.push(
      `    <AUX:Cuenta NumCta="${escaparXml(numCta)}" DesCta="${escaparXml(desCta)}"` +
        ` SaldoIni="${formatearImporte(Number(cuenta.saldoIni))}"` +
        ` SaldoFin="${formatearImporte(Number(cuenta.saldoFin))}">`,
      ...detalles,
      '    </AUX:Cuenta>'
    );
  }

  const numOrden = entrada.numOrden ? ` NumOrden="${escaparXml(entrada.numOrden)}"` : '';
  const numTramite = entrada.numTramite ? ` NumTramite="${escaparXml(entrada.numTramite)}"` : '';
  const xml = [
    encabezadoXml(),
    `<AUX:AuxiliarCtas xmlns:AUX="${NS_AUXILIAR_CTAS}"` +
      ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
      ` xsi:schemaLocation="${NS_AUXILIAR_CTAS} ${NS_AUXILIAR_CTAS}/AuxiliarCtas_1_3.xsd"` +
      ` Version="1.3" RFC="${escaparXml(rfc)}"` +
      ` Mes="${entrada.mes}" Anio="${entrada.anio}" TipoSolicitud="${tipoSolicitud}"` +
      `${numOrden}${numTramite}>`,
    ...lineasCuenta,
    '</AUX:AuxiliarCtas>',
    '',
  ].join('\n');
  return { xml, advertencias };
}

export const nombreArchivoAuxiliarCuentas = (rfc: string, anio: number, mes: string): string =>
  `${rfc.toUpperCase()}${anio}${mes}XC.xml`;

// ---------------------------------------------------------------------------
// Auxiliar de folios (Anexo 24 v1.3) — ns .../1_3/AuxiliarFolios
// ---------------------------------------------------------------------------

export const NS_AUXILIAR_FOLIOS = 'http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/AuxiliarFolios';

export interface ComprobanteFolioXml {
  uuidCfdi: string;
  montoTotal: number;
  rfc: string;
  /** Código c_MetPagos (01..17, 98, 99), no PUE/PPD. */
  metPagoAux?: string;
}

export interface DetalleFolioXml {
  numUnIdenPol: string;
  fecha: string;
  comprobantes: ComprobanteFolioXml[];
}

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Auxiliar de folios XML (`RepAuxFol` 1.3).
 * `MontoTotal` es el total del CFDI; `MetPagoAux` es el código c_MetPagos (forma de pago, 01..17/98/99).
 */
export function generarAuxiliarFoliosXml(entrada: {
  rfc: string;
  anio: number;
  mes: string;
  tipoSolicitud?: TipoSolicitudAuxiliar;
  numOrden?: string;
  numTramite?: string;
  folios: DetalleFolioXml[];
}): ResultadoXml {
  const rfc = String(entrada.rfc ?? '').trim().toUpperCase();
  if (!validarRfc(rfc)) throw new Error(`RFC inválido para el auxiliar de folios: «${rfc}».`);
  validarPeriodo(entrada.anio, entrada.mes);
  const tipoSolicitud = entrada.tipoSolicitud ?? 'FC';
  if (!TIPOS_SOLICITUD_AUXILIAR.includes(tipoSolicitud)) {
    throw new Error(`TipoSolicitud inválido para auxiliar: «${tipoSolicitud}». Debe ser AF, FC, DE o CO.`);
  }
  if (entrada.folios.length === 0) {
    throw new Error('El auxiliar de folios requiere al menos un DetAuxFol.');
  }

  const advertencias: string[] = [];
  const lineas: string[] = [];
  for (const folio of entrada.folios) {
    const numUnIdenPol = String(folio.numUnIdenPol ?? '').trim();
    if (!numUnIdenPol) throw new Error('DetAuxFol sin NumUnIdenPol.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(folio.fecha ?? '').trim())) {
      throw new Error(`DetAuxFol ${numUnIdenPol}: fecha inválida «${folio.fecha}».`);
    }
    if (folio.comprobantes.length === 0) {
      throw new Error(`DetAuxFol ${numUnIdenPol} sin comprobantes.`);
    }
    const comprobantes: string[] = [];
    for (const c of folio.comprobantes) {
      const uuid = String(c.uuidCfdi ?? '').trim().toUpperCase();
      if (!UUID_PATTERN.test(uuid)) throw new Error(`DetAuxFol ${numUnIdenPol}: UUID inválido (${uuid}).`);
      const rfcTercero = String(c.rfc ?? '').trim().toUpperCase();
      if (!validarRfc(rfcTercero)) {
        throw new Error(`DetAuxFol ${numUnIdenPol}: RFC inválido en CFDI ${uuid} (${rfcTercero}).`);
      }
      const monto = Number(c.montoTotal);
      if (!Number.isFinite(monto) || monto < 0) {
        throw new Error(`DetAuxFol ${numUnIdenPol}: MontoTotal inválido en CFDI ${uuid}.`);
      }
      if (c.metPagoAux && !/^(0[1-9]|1[0-7]|98|99)$/.test(c.metPagoAux)) {
        throw new Error(`DetAuxFol ${numUnIdenPol}: MetPagoAux inválido (${c.metPagoAux}).`);
      }
      const metPago = c.metPagoAux ? ` MetPagoAux="${c.metPagoAux}"` : '';
      comprobantes.push(
        `      <FOL:ComprNal UUID_CFDI="${escaparXml(uuid)}" MontoTotal="${formatearImporte(monto)}"` +
          ` RFC="${escaparXml(rfcTercero)}"${metPago} />`
      );
      if (!c.metPagoAux) {
        advertencias.push(`CFDI ${uuid}: sin MetPagoAux (forma de pago ausente o fuera de c_MetPagos).`);
      }
    }
    lineas.push(
      `    <FOL:DetAuxFol NumUnIdenPol="${escaparXml(numUnIdenPol)}" Fecha="${escaparXml(String(folio.fecha).trim())}">`,
      ...comprobantes,
      '    </FOL:DetAuxFol>'
    );
  }

  const numOrden = entrada.numOrden ? ` NumOrden="${escaparXml(entrada.numOrden)}"` : '';
  const numTramite = entrada.numTramite ? ` NumTramite="${escaparXml(entrada.numTramite)}"` : '';
  const xml = [
    encabezadoXml(),
    `<FOL:RepAuxFol xmlns:FOL="${NS_AUXILIAR_FOLIOS}"` +
      ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` +
      ` xsi:schemaLocation="${NS_AUXILIAR_FOLIOS} ${NS_AUXILIAR_FOLIOS}/AuxiliarFolios_1_3.xsd"` +
      ` Version="1.3" RFC="${escaparXml(rfc)}"` +
      ` Mes="${entrada.mes}" Anio="${entrada.anio}" TipoSolicitud="${tipoSolicitud}"` +
      `${numOrden}${numTramite}>`,
    ...lineas,
    '</FOL:RepAuxFol>',
    '',
  ].join('\n');
  return { xml, advertencias };
}

export const nombreArchivoAuxiliarFolios = (rfc: string, anio: number, mes: string): string =>
  `${rfc.toUpperCase()}${anio}${mes}XF.xml`;