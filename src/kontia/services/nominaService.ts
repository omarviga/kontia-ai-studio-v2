// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Dispersión bancaria de nómina: importación y conciliación
 * ---------------------------------------------------------------------------
 * EL PROBLEMA QUE RESUELVE
 *
 * Un pago de nómina llega al banco como UN solo cargo global ($56,692.00). El detalle de
 * a quién se le pagó vive en otro sistema: la dispersión que genera Chekdor.
 *
 *   SEC|CLABE_18|MONTO|NOMBRE|CONCEPTO_SPEI|RFC
 *
 * Sin esa lista, el cargo es irreconciliable: no hay CFDI de nómina contra el cual
 * cruzarlo. Con ella, el movimiento se concilia contra la SUMA de la dispersión, y la
 * diferencia —si la hay— es el hallazgo: el banco pagó algo que no está dispersado, o
 * se dispersó algo que no salió.
 *
 * DOS DECISIONES DE DISEÑO
 *
 * 1. **El periodo no viene en el archivo.** El layout de Chekdor trae el RFC de la
 *    empresa en el concepto, pero NO la fecha de pago. Por eso `period_date` es un
 *    parámetro obligatorio del importador: el layout no puede inventarla.
 *
 * 2. **La conciliación vive en la cabecera, no en `cfdi_hallazgos`.** La nómina no
 *    genera CFDI en este flujo, y `cfdi_hallazgos.cfdi_document_id` es NOT NULL. El
 *    resultado (`estado`, `diferencia`, `bank_transaction_id`) se guarda donde se
 *    consulta: en la dispersión.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { calculateSha256 } from './normalization';
import { registrarDecisionAudit } from './auditDecision';

export interface LineaDispersion {
  sec: number;
  clabe: string;
  monto: number;
  nombre: string;
  concepto: string;
  rfc: string;
}

export interface DispersionParseada {
  lineas: LineaDispersion[];
  total: number;
  /** Conceptos SPEI distintos encontrados (normalmente uno). */
  conceptos: string[];
}

export interface ErrorLineaDispersion {
  numero: number;
  contenido: string;
  motivo: string;
}

const REGEX_CLABE = /^\d{18}$/;
const REGEX_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

/**
 * Formatos de dispersión aceptados.
 *
 * NO se depende de que Chekdor esté configurado: la dispersión puede venir de cualquier
 * sistema de nómina o del portal del banco. Lo único indispensable es el **monto por
 * trabajador**; CLABE, nombre y RFC enriquecen el detalle pero no son obligatorios.
 */
export type FormatoDispersion = 'chekdor_pipe' | 'delimitado';

/** Cabeceras reconocidas por nombre, sin acentos ni mayúsculas. */
const ALIAS: Record<string, string[]> = {
  clabe: ['clabe', 'clabeinterbancaria', 'cuenta', 'cta', 'numerocuenta', 'cuentabancaria', 'cuentadeposito'],
  monto: ['monto', 'importe', 'neto', 'sueldoneto', 'netoapagar', 'total', 'importeapagar', 'pagado', 'cantidad'],
  nombre: ['nombre', 'beneficiario', 'nombrebeneficiario', 'trabajador', 'empleado', 'nombretrabajador', 'nombredelbeneficiario'],
  rfc: ['rfc', 'rfctrabajador', 'rfcreceptor', 'rfcempleado'],
  concepto: ['concepto', 'referencia', 'conceptospei', 'descripcion', 'conceptopago'],
  sec: ['sec', 'numero', 'num', 'no', 'numempleado', 'numerodeempleado', 'id'],
};

function normalizarEncabezado(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Devuelve el nombre de campo al que corresponde una cabecera, o null. */
function campoDeCabecera(encabezado: string): keyof typeof ALIAS | null {
  const n = normalizarEncabezado(encabezado);
  for (const [campo, alias] of Object.entries(ALIAS)) {
    if (alias.includes(n)) return campo as keyof typeof ALIAS;
  }
  return null;
}

/**
 * Divide una línea delimitada respetando comillas dobles.
 *
 * Necesario porque un importe puede venir como `"19,692.00"`: partir por coma a lo bruto
 * desalinea las columnas y el archivo se importa con montos equivocados — exactamente lo
 * que no puede pasar en un archivo de pago.
 */
function dividirDelimitado(linea: string, delimitador: string): string[] {
  const campos: string[] = [];
  let actual = '';
  let entreComillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (c === '"') {
      if (entreComillas && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else {
        entreComillas = !entreComillas;
      }
      continue;
    }
    if (c === delimitador && !entreComillas) {
      campos.push(actual);
      actual = '';
      continue;
    }
    actual += c;
  }
  campos.push(actual);
  return campos;
}

/** Detecta el delimitador contando ocurrencias en la línea de encabezado. */
function detectarDelimitador(linea: string): string | null {
  const candidatos = [',', ';', '\t'];
  let mejor: string | null = null;
  let max = 0;
  for (const c of candidatos) {
    const n = linea.split(c).length - 1;
    if (n > max) {
      max = n;
      mejor = c;
    }
  }
  return max > 0 ? mejor : null;
}

function numeroDeMonto(texto: string): number {
  // Tolera separadores de miles y símbolo de moneda: «$1,234.56», «1.234,56» no se
  // intenta adivinar; se aceptan los formatos habituales en México (coma de miles).
  const limpio = texto.replace(/[$\s]/g, '').replace(/,/g, '');
  const n = Number.parseFloat(limpio);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Parsea el archivo de dispersión.
 *
 * Formatos:
 *   1. Layout de Chekdor (pipe, 6 campos posicionales):
 *        SEC|CLABE_18|MONTO|NOMBRE|CONCEPTO_SPEI|RFC
 *   2. Delimitado con ENCABEZADO (coma, punto y coma o tabulador), con columnas
 *      reconocidas por nombre: CLABE, MONTO/IMPORTE/NETO, NOMBRE, RFC, CONCEPTO, SEC.
 *      Sólo `monto` es obligatorio.
 *
 * Es deliberadamente estricto: un archivo de pago mal importado dispersa dinero a la
 * cuenta equivocada. Es preferible rechazar la línea y decirlo que asumir.
 */
export function parsearDispersion(contenido: string): {
  dispersion: DispersionParseada;
  errores: ErrorLineaDispersion[];
  formato: FormatoDispersion;
} {
  const errores: ErrorLineaDispersion[] = [];
  const lineas: LineaDispersion[] = [];
  const filas = contenido.replace(/\r\n?/g, '\n').split('\n').filter((f) => f.trim() !== '');

  if (filas.length === 0) {
    return {
      dispersion: { lineas: [], total: 0, conceptos: [] },
      errores: [{ numero: 0, contenido: '', motivo: 'El archivo está vacío.' }],
      formato: 'delimitado',
    };
  }

  // ---- Formato 1: layout de Chekdor (pipe) ---------------------------------
  if (filas[0].includes('|')) {
    filas.forEach((fila, idx) => {
      const texto = fila.trim();
      const numero = idx + 1;
      const campos = texto.split('|');
      if (campos.length !== 6) {
        errores.push({
          numero,
          contenido: texto.slice(0, 80),
          motivo: `se esperaban 6 campos (SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC) y hay ${campos.length}`,
        });
        return;
      }
      const [secTxt, clabe, montoTxt, nombre, concepto, rfc] = campos;

      const sec = Number.parseInt(secTxt, 10);
      if (!Number.isFinite(sec)) {
        errores.push({ numero, contenido: texto.slice(0, 80), motivo: `SEC inválido: «${secTxt}»` });
        return;
      }
      if (!REGEX_CLABE.test(clabe)) {
        errores.push({
          numero,
          contenido: texto.slice(0, 80),
          motivo: `CLABE inválida: «${clabe}» (deben ser 18 dígitos)`,
        });
        return;
      }
      const monto = numeroDeMonto(montoTxt);
      if (!Number.isFinite(monto) || monto <= 0) {
        errores.push({
          numero,
          contenido: texto.slice(0, 80),
          motivo: `monto inválido: «${montoTxt}» (debe ser positivo)`,
        });
        return;
      }
      if (!REGEX_RFC.test(rfc)) {
        errores.push({
          numero,
          contenido: texto.slice(0, 80),
          motivo: `RFC inválido: «${rfc}»`,
        });
        return;
      }

      lineas.push({
        sec,
        clabe,
        monto: Math.round(monto * 100) / 100,
        nombre: nombre.trim(),
        concepto: concepto.trim(),
        rfc: rfc.trim().toUpperCase(),
      });
    });

    const total = Math.round(lineas.reduce((a, l) => a + l.monto, 0) * 100) / 100;
    return {
      dispersion: { lineas, total, conceptos: [...new Set(lineas.map((l) => l.concepto))] },
      errores,
      formato: 'chekdor_pipe',
    };
  }

  // ---- Formato 2: delimitado con encabezado --------------------------------
  const delimitador = detectarDelimitador(filas[0]);
  if (!delimitador) {
    return {
      dispersion: { lineas: [], total: 0, conceptos: [] },
      errores: [
        {
          numero: 1,
          contenido: filas[0].slice(0, 80),
          motivo:
            'No se reconoce el formato: usa el layout de Chekdor (SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC) ' +
            'o un CSV/TSV con encabezados que incluya una columna MONTO/IMPORTE/NETO.',
        },
      ],
      formato: 'delimitado',
    };
  }

  const cabeceras = dividirDelimitado(filas[0], delimitador).map((c) => c.trim());
  const mapa = new Map<string, number>();
  cabeceras.forEach((c, i) => {
    const campo = campoDeCabecera(c);
    if (campo && !mapa.has(campo)) mapa.set(campo, i);
  });

  if (!mapa.has('monto')) {
    return {
      dispersion: { lineas: [], total: 0, conceptos: [] },
      errores: [
        {
          numero: 1,
          contenido: filas[0].slice(0, 120),
          motivo:
            'El encabezado no tiene una columna de importe. Se reconocen: MONTO, IMPORTE, NETO, ' +
            'SUELDO NETO, NETO A PAGAR.',
        },
      ],
      formato: 'delimitado',
    };
  }

  for (let idx = 1; idx < filas.length; idx++) {
    const texto = filas[idx].trim();
    const numero = idx + 1;
    const campos = dividirDelimitado(texto, delimitador).map((c) => c.trim());
    const valor = (campo: keyof typeof ALIAS): string => {
      const i = mapa.get(campo);
      return i === undefined ? '' : (campos[i] ?? '').trim();
    };

    const monto = numeroDeMonto(valor('monto'));
    if (!Number.isFinite(monto) || monto <= 0) {
      errores.push({
        numero,
        contenido: texto.slice(0, 80),
        motivo: `monto inválido: «${valor('monto')}» (debe ser positivo)`,
      });
      continue;
    }

    const clabe = valor('clabe');
    if (clabe && !REGEX_CLABE.test(clabe)) {
      errores.push({
        numero,
        contenido: texto.slice(0, 80),
        motivo: `CLABE inválida: «${clabe}» (deben ser 18 dígitos)`,
      });
      continue;
    }

    const rfc = valor('rfc').toUpperCase();
    if (rfc && !REGEX_RFC.test(rfc)) {
      errores.push({ numero, contenido: texto.slice(0, 80), motivo: `RFC inválido: «${rfc}»` });
      continue;
    }

    const secTxt = valor('sec');
    const sec = Number.parseInt(secTxt, 10);

    lineas.push({
      sec: Number.isFinite(sec) ? sec : idx,
      clabe,
      monto: Math.round(monto * 100) / 100,
      nombre: valor('nombre'),
      concepto: valor('concepto'),
      rfc,
    });
  }

  const total = Math.round(lineas.reduce((a, l) => a + l.monto, 0) * 100) / 100;
  return {
    dispersion: { lineas, total, conceptos: [...new Set(lineas.map((l) => l.concepto))] },
    errores,
    formato: 'delimitado',
  };
}

export interface ResultadoImportacionDispersion {
  id: string;
  total: number;
  lineas: number;
  creada: boolean;
  advertencias: string[];
}

/** Importa (o actualiza, si ya existía) una dispersión bancaria. */
export async function importarDispersion(entrada: {
  organizationId: string;
  legalEntityId: string;
  /** Fecha en que se ejecutó el pago. El layout NO la trae. */
  periodDate: string;
  contenido: string;
  userId?: string;
  source?: string;
}): Promise<ResultadoImportacionDispersion> {
  const advertencias: string[] = [];
  const { dispersion, errores } = parsearDispersion(entrada.contenido);

  if (errores.length > 0) {
    const detalle = errores
      .slice(0, 5)
      .map((e) => `línea ${e.numero}: ${e.motivo}`)
      .join(' · ');
    throw new Error(
      `La dispersión tiene ${errores.length} línea(s) inválida(s): ${detalle}` +
        (errores.length > 5 ? '…' : '')
    );
  }
  if (dispersion.lineas.length === 0) {
    throw new Error('La dispersión no contiene ninguna línea válida.');
  }
  if (/\d{4}-\d{2}-\d{2}/.test(entrada.periodDate) === false) {
    throw new Error(`periodDate debe ser una fecha ISO (AAAA-MM-DD): «${entrada.periodDate}»`);
  }

  // CLABE repetida: dos líneas al mismo trabajador. No es inválido por sí solo, pero
  // casi siempre es un error de captura que duplica el pago.
  const porClabe = new Map<string, number>();
  for (const l of dispersion.lineas) porClabe.set(l.clabe, (porClabe.get(l.clabe) ?? 0) + 1);
  const repetidas = [...porClabe.entries()].filter(([, n]) => n > 1);
  if (repetidas.length > 0) {
    advertencias.push(
      `${repetidas.length} CLABE(s) aparecen más de una vez: ` +
        repetidas.map(([c, n]) => `${c} (${n})`).join(', ') +
        '. Verifica que no sean pagos duplicados.'
    );
  }

  const sb = getSupabase();
  const userId = entrada.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para importar la dispersión.');

  const fileHash = await calculateSha256(entrada.contenido);

  return persistirDispersion({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    periodDate: entrada.periodDate,
    source: entrada.source ?? 'chekdor_dispersion',
    fileHash,
    lineas: dispersion.lineas,
    concepto: dispersion.conceptos[0] ?? null,
    userId,
    advertencias,
  });
}

/**
 * Guarda (o actualiza) una dispersión a partir de líneas ya resueltas.
 *
 * Compartido por la importación de archivo y por la que se genera desde el export de
 * nómina: la persistencia debe ser una sola, para que ambas rutas se comporten igual
 * (idempotencia, auditoría, reemplazo de líneas).
 */
async function persistirDispersion(params: {
  organizationId: string;
  legalEntityId: string;
  periodDate: string;
  source: string;
  fileHash: string;
  lineas: LineaDispersion[];
  concepto: string | null;
  userId: string;
  advertencias: string[];
}): Promise<ResultadoImportacionDispersion> {
  const sb = getSupabase();
  const total = Math.round(params.lineas.reduce((a, l) => a + l.monto, 0) * 100) / 100;

  // `creada` se decide por la EXISTENCIA previa, no comparando `created_at` con
  // `updated_at`: el upsert escribe `updated_at` explícitamente, así que ambos difieren
  // siempre y la comparación habría reportado «actualizada» incluso en el primer alta.
  const { data: previo } = await sb
    .from('payroll_disbursements')
    .select('id')
    .eq('legal_entity_id', params.legalEntityId)
    .eq('file_hash', params.fileHash)
    .maybeSingle();
  const creada = !previo;

  const { data: cabecera, error: errCab } = await sb
    .from('payroll_disbursements')
    .upsert(
      {
        organization_id: params.organizationId,
        legal_entity_id: params.legalEntityId,
        period_date: params.periodDate,
        source: params.source,
        file_hash: params.fileHash,
        total,
        lineas: params.lineas.length,
        concepto: params.concepto,
        imported_by: params.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'legal_entity_id,file_hash', ignoreDuplicates: false }
    )
    .select('id')
    .single();
  if (errCab || !cabecera) {
    throw new Error(`Guardando la dispersión: ${errCab?.message}`);
  }
  const id = String(cabecera.id);

  // Las líneas se reemplazan completas: una dispersión es un documento, no un delta.
  await sb.from('payroll_disbursement_lines').delete().eq('disbursement_id', id);
  const filas = params.lineas.map((l) => ({
    disbursement_id: id,
    sec: l.sec,
    clabe: l.clabe,
    monto: l.monto,
    nombre: l.nombre,
    concepto: l.concepto,
    rfc: l.rfc,
  }));
  const { error: errLineas } = await sb.from('payroll_disbursement_lines').insert(filas);
  if (errLineas) throw new Error(`Guardando las líneas de la dispersión: ${errLineas.message}`);

  await registrarDecisionAudit({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    eventType: 'payroll_disbursement_imported',
    entityType: 'payroll_disbursement',
    entityId: id,
    payload: {
      period_date: params.periodDate,
      total,
      lineas: params.lineas.length,
      file_hash: params.fileHash,
      concepto: params.concepto,
      source: params.source,
    },
  });

  return {
    id,
    total,
    lineas: params.lineas.length,
    creada,
    advertencias: params.advertencias,
  };
}

export interface CoberturaDispersion {
  id: string;
  bank_transaction_id: string;
  monto: number;
  motivo: string;
  referencia: string | null;
  /** Datos del movimiento bancario que cubre, cuando se pudo leer. */
  fecha: string | null;
  descripcion: string | null;
}

export interface ResultadoConciliacionNomina {
  disbursement_id: string;
  /** Periodo de la dispersión: sin esto el resultado no se puede leer fuera de contexto. */
  period_date: string;
  estado: 'conciliado' | 'diferencia' | 'sin_movimiento';
  total_dispersion: number;
  monto_banco: number | null;
  /** Movimientos adicionales que completan el pago (pago mixto). */
  coberturas: CoberturaDispersion[];
  coberturas_total: number;
  /** monto_banco + coberturas_total: lo efectivamente pagado del periodo. */
  cubierto: number | null;
  diferencia: number | null;
  bank_transaction_id: string | null;
  nota: string;
}

/** Coberturas registradas de una dispersión (pago mixto). */
export async function listarCoberturas(
  disbursementId: string
): Promise<CoberturaDispersion[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('payroll_disbursement_coverages')
    .select('id, bank_transaction_id, monto, motivo, referencia, bank_transactions(transaction_date, description)')
    .eq('disbursement_id', disbursementId)
    .order('created_at', { ascending: true });
  if (error) return [];

  type FilaCobertura = {
    id: string;
    bank_transaction_id: string;
    monto: number | string;
    motivo: string;
    referencia: string | null;
    bank_transactions:
      | { transaction_date?: string; description?: string }
      | Array<{ transaction_date?: string; description?: string }>
      | null;
  };

  return ((data ?? []) as unknown as FilaCobertura[]).map((c) => {
    const banco = Array.isArray(c.bank_transactions)
      ? c.bank_transactions[0]
      : c.bank_transactions;
    return {
      id: String(c.id),
      bank_transaction_id: String(c.bank_transaction_id),
      monto: Number(c.monto),
      motivo: String(c.motivo),
      referencia: c.referencia === null ? null : String(c.referencia),
      fecha: banco?.transaction_date ? String(banco.transaction_date) : null,
      descripcion: banco?.description ? String(banco.description) : null,
    };
  });
}

/**
 * Busca un movimiento bancario que explique la diferencia pendiente de una dispersión.
 *
 * Candidatos: cargos (débitos) del mismo ente, NO usados por otra dispersión, con importe
 * cercano a la diferencia (tolerancia de un peso para absorber centavos) y dentro de ±45
 * días del periodo. No se vincula solo: se propone para que lo confirme una persona.
 */
export async function buscarCobertura(params: {
  disbursementId: string;
  toleranciaDias?: number;
}): Promise<{
  bank_transaction_id: string;
  fecha: string;
  monto: number;
  descripcion: string;
  diferencia_tras_cubrir: number;
} | null> {
  const sb = getSupabase();
  const { data: disb } = await sb
    .from('payroll_disbursements')
    .select('id, legal_entity_id, period_date, total, diferencia, bank_transaction_id')
    .eq('id', params.disbursementId)
    .single();
  if (!disb) return null;

  const diferencia = Number(disb.diferencia ?? 0);
  if (Math.abs(diferencia) < 0.01) return null;

  const tolerancia = params.toleranciaDias ?? 45;
  const periodo = new Date(String(disb.period_date));
  const desde = new Date(periodo);
  desde.setDate(desde.getDate() - tolerancia);
  const hasta = new Date(periodo);
  hasta.setDate(hasta.getDate() + tolerancia);
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  const { data: usados } = await sb
    .from('payroll_disbursement_coverages')
    .select('bank_transaction_id');
  const ocupados = new Set((usados ?? []).map((u) => String(u.bank_transaction_id)));

  const { data: movs } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, amount, description')
    .eq('legal_entity_id', String(disb.legal_entity_id))
    .eq('transaction_type', 'debit')
    .neq('id', String(disb.bank_transaction_id ?? '00000000-0000-0000-0000-000000000000'))
    .gte('transaction_date', iso(desde))
    .lte('transaction_date', iso(hasta))
    .order('transaction_date', { ascending: true });

  const objetivo = Math.abs(diferencia);
  const candidatos = (movs ?? [])
    .filter((m) => !ocupados.has(String(m.id)))
    .map((m) => ({
      id: String(m.id),
      fecha: String(m.transaction_date),
      monto: Number(m.amount),
      descripcion: String(m.description),
      delta: Math.abs(Math.abs(Number(m.amount)) - objetivo),
    }))
    .filter((c) => c.delta <= 1.0)
    .sort((a, b) => a.delta - b.delta);

  if (candidatos.length === 0) return null;
  const mejor = candidatos[0];
  return {
    bank_transaction_id: mejor.id,
    fecha: mejor.fecha,
    monto: mejor.monto,
    descripcion: mejor.descripcion,
    diferencia_tras_cubrir: Math.round((Math.abs(diferencia) - mejor.monto) * 100) / 100,
  };
}

/** Vincula un movimiento bancario como cobertura de la dispersión y reconilia. */
export async function cubrirConMovimiento(params: {
  disbursementId: string;
  bankTransactionId: string;
  motivo: string;
  referencia?: string | null;
}): Promise<ResultadoConciliacionNomina> {
  const sb = getSupabase();
  const userId = (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para cubrir la dispersión.');

  const { data: disb } = await sb
    .from('payroll_disbursements')
    .select('id, organization_id, legal_entity_id')
    .eq('id', params.disbursementId)
    .single();
  if (!disb) throw new Error('No se encontró la dispersión.');

  const { data: mov } = await sb
    .from('bank_transactions')
    .select('id, amount, transaction_date, description')
    .eq('id', params.bankTransactionId)
    .single();
  if (!mov) throw new Error('No se encontró el movimiento bancario.');

  const { error } = await sb.from('payroll_disbursement_coverages').insert({
    organization_id: String(disb.organization_id),
    legal_entity_id: String(disb.legal_entity_id),
    disbursement_id: String(disb.id),
    bank_transaction_id: String(mov.id),
    monto: Number(mov.amount),
    motivo: params.motivo,
    referencia: params.referencia ?? null,
    created_by: userId,
  });
  if (error) throw new Error(`Registrando la cobertura: ${error.message}`);

  await registrarDecisionAudit({
    organizationId: String(disb.organization_id),
    legalEntityId: String(disb.legal_entity_id),
    eventType: 'payroll_disbursement_reconciled',
    entityType: 'payroll_disbursement',
    entityId: String(disb.id),
    payload: {
      accion: 'cobertura_registrada',
      bank_transaction_id: String(mov.id),
      monto: Number(mov.amount),
      motivo: params.motivo,
      referencia: params.referencia ?? null,
    },
  });

  return conciliarDispersion({ disbursementId: params.disbursementId });
}

/**
 * Concilia una dispersión contra movimientos bancarios de nómina.
 *
 * Estrategia:
 *   1. Candidatos: mismo ente, tipo `debit`, descripción con «NÓMINA», dentro de
 *      ±`toleranciaDias` del periodo, y que no estén ya tomados por otra dispersión.
 *   2. Se prefiere el importe EXACTO. Si no hay, el más cercano → estado `diferencia`.
 *   3. Se suman las COBERTURAS (pago mixto: cheque, efectivo, transferencia aparte):
 *      la comparación es `banco + coberturas` contra el total dispersado.
 *   4. Sin candidatos → `sin_movimiento` (la dispersión existe pero el pago no está en
 *      el extracto importado).
 */
export async function conciliarDispersion(params: {
  disbursementId: string;
  toleranciaDias?: number;
}): Promise<ResultadoConciliacionNomina> {
  const sb = getSupabase();
  const tolerancia = params.toleranciaDias ?? 5;

  const { data: disb, error } = await sb
    .from('payroll_disbursements')
    .select('id, organization_id, legal_entity_id, period_date, total, estado, bank_transaction_id')
    .eq('id', params.disbursementId)
    .single();
  if (error || !disb) throw new Error(`No se encontró la dispersión: ${error?.message}`);

  const total = Number(disb.total);
  const periodoTxt = String(disb.period_date).slice(0, 10);
  const [py, pm, pd] = periodoTxt.split('-').map((v) => Number.parseInt(v, 10));
  const baseUtc =
    Number.isFinite(py) && Number.isFinite(pm) && Number.isFinite(pd)
      ? Date.UTC(py!, (pm! - 1), pd!)
      : new Date(String(disb.period_date)).getTime();
  const diaMs = 24 * 60 * 60 * 1000;
  const desde = new Date(baseUtc - tolerancia * diaMs);
  const hasta = new Date(baseUtc + tolerancia * diaMs);
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  // Dispersiones que ya tomaron un movimiento: no se puede asignar el mismo cargo a dos.
  const { data: tomados } = await sb
    .from('payroll_disbursements')
    .select('bank_transaction_id')
    .eq('legal_entity_id', String(disb.legal_entity_id))
    .not('bank_transaction_id', 'is', null)
    .neq('id', String(disb.id));
  const ocupados = new Set((tomados ?? []).map((t) => String(t.bank_transaction_id)));

  const { data: candidatos, error: errCand } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, amount, description')
    .eq('legal_entity_id', String(disb.legal_entity_id))
    .eq('transaction_type', 'debit')
    .ilike('description', '%NOMINA%')
    .gte('transaction_date', iso(desde))
    .lte('transaction_date', iso(hasta))
    .order('transaction_date', { ascending: true });
  if (errCand) throw new Error(`Buscando movimientos de nómina: ${errCand.message}`);

  const disponibles = (candidatos ?? []).filter((c) => !ocupados.has(String(c.id)));

  // Coberturas del pago mixto: se leen una sola vez y alimentan todas las salidas.
  const coberturas = await listarCoberturas(String(disb.id));
  const sumaCoberturas =
    Math.round(coberturas.reduce((a, c) => a + c.monto, 0) * 100) / 100;

  const resultado = (campos: {
    estado: ResultadoConciliacionNomina['estado'];
    monto: number | null;
    diferencia: number | null;
    bancoId: string | null;
    nota: string;
  }): ResultadoConciliacionNomina => ({
    disbursement_id: String(disb.id),
    period_date: String(disb.period_date),
    estado: campos.estado,
    total_dispersion: total,
    monto_banco: campos.monto,
    coberturas,
    coberturas_total: sumaCoberturas,
    cubierto:
      campos.monto === null
        ? null
        : Math.round((campos.monto + sumaCoberturas) * 100) / 100,
    diferencia: campos.diferencia,
    bank_transaction_id: campos.bancoId,
    nota: campos.nota,
  });

  if (disponibles.length === 0) {
    await sb
      .from('payroll_disbursements')
      .update({
        estado: 'sin_movimiento',
        bank_transaction_id: null,
        diferencia: null,
        nota: `Sin movimiento de nómina en el banco entre ${iso(desde)} y ${iso(hasta)}.`,
        updated_at: new Date().toISOString(),
      })
      .eq('id', String(disb.id));
    return resultado({
      estado: 'sin_movimiento',
      monto: null,
      diferencia: null,
      bancoId: null,
      nota: `No hay cargo de nómina en el banco dentro de ±${tolerancia} días del periodo.`,
    });
  }

  // El candidato se elige por cercanía al importe dispersado.
  const conDif = disponibles.map((c) => ({
    fila: c,
    monto: Number(c.amount),
    diferencia: Math.round((Number(c.amount) - total) * 100) / 100,
  }));
  conDif.sort((a, b) => Math.abs(a.diferencia) - Math.abs(b.diferencia));
  const elegido = conDif[0];

  // PAGO MIXTO (ver comentario arriba): `coberturas` y `sumaCoberturas` ya se leyeron.
  const cubierto = Math.round((elegido.monto + sumaCoberturas) * 100) / 100;
  const diferencia = Math.round((cubierto - total) * 100) / 100;

  // Tolerancia de un peso: absorbe centavos de redondeo entre el recibo y el cheque
  // (el caso real difiere 7 centavos). Se reporta el residual en la nota.
  const conciliado = Math.abs(diferencia) <= 1.0;

  const detalleCobertura =
    coberturas.length > 0
      ? ` Cubierto además con ${coberturas
          .map((c) => `${c.motivo} ${c.monto.toFixed(2)}${c.referencia ? ` (${c.referencia})` : ''}`)
          .join(', ')}.`
      : '';

  const estado: ResultadoConciliacionNomina['estado'] = conciliado ? 'conciliado' : 'diferencia';
  const nota = conciliado
    ? sumaCoberturas > 0
      ? `Cargo bancario del ${String(elegido.fila.transaction_date)} por ${elegido.monto.toFixed(2)}` +
        ` más coberturas por ${sumaCoberturas.toFixed(2)}: total ${cubierto.toFixed(2)} contra ` +
        `dispersión ${total.toFixed(2)}${Math.abs(diferencia) > 0 ? ` (residual ${diferencia.toFixed(2)})` : ''}.` +
        detalleCobertura
      : `El cargo bancario del ${String(elegido.fila.transaction_date)} coincide al centavo con la dispersión.`
    : `El cargo bancario del ${String(elegido.fila.transaction_date)} difiere en ` +
      `${diferencia.toFixed(2)} de la dispersión (banco ${elegido.monto.toFixed(2)}` +
      `${sumaCoberturas > 0 ? ` + coberturas ${sumaCoberturas.toFixed(2)}` : ''} vs ` +
      `dispersión ${total.toFixed(2)}).${detalleCobertura}`;

  await sb
    .from('payroll_disbursements')
    .update({
      estado,
      bank_transaction_id: String(elegido.fila.id),
      diferencia,
      nota,
      updated_at: new Date().toISOString(),
    })
    .eq('id', String(disb.id));

  // Los movimientos quedan conciliados solo si el conjunto cuadra. Con diferencia, se dejan
  // pendientes: el cargo sigue sin explicación completa y no debe contar como resuelto.
  const idsBanco = conciliado
    ? [String(elegido.fila.id), ...coberturas.map((c) => c.bank_transaction_id)]
    : [];
  if (idsBanco.length > 0) {
    await sb
      .from('bank_transactions')
      .update({ status: 'reconciled' })
      .in('id', idsBanco)
      .eq('legal_entity_id', String(disb.legal_entity_id));
  }

  await registrarDecisionAudit({
    organizationId: String(disb.organization_id),
    legalEntityId: String(disb.legal_entity_id),
    eventType: 'payroll_disbursement_reconciled',
    entityType: 'payroll_disbursement',
    entityId: String(disb.id),
    payload: {
      estado,
      total_dispersion: total,
      monto_banco: elegido.monto,
      coberturas: coberturas.map((c) => ({ id: c.id, monto: c.monto, motivo: c.motivo })),
      cubierto,
      diferencia,
      bank_transaction_id: String(elegido.fila.id),
    },
  });

  return resultado({
    estado,
    monto: elegido.monto,
    diferencia,
    bancoId: String(elegido.fila.id),
    nota,
  });
}

// ---------------------------------------------------------------------------
// Dispersión generada desde el export de nómina (20 campos)
// ---------------------------------------------------------------------------

export interface ReciboParaDispersion {
  uuid: string;
  numEmpleado: string;
  nombre: string;
  rfc: string;
  fechaPago: string;
  neto: number;
}

export interface ResultadoNominaADispersion {
  period_date: string;
  recibos: number;
  total: number;
  importacion: ResultadoImportacionDispersion;
  conciliacion: ResultadoConciliacionNomina;
  advertencias: string[];
}

/**
 * Construye la dispersión de una quincena a partir de sus recibos de nómina y la
 * concilia contra el banco.
 *
 * POR QUÉ ESTO Y NO UN ARCHIVO DE DISPERSIÓN
 *
 * La empresa no está dada de alta en el sistema de checador, así que no hay «archivo de
 * dispersión» que exportar. Pero sí existe el export de nómina: una fila por recibo con
 * el neto a pagar. El neto por trabajador ES la dispersión; sólo hay que agruparlo por
 * fecha de pago.
 *
 * Sin CLABE el detalle no dice a qué cuenta fue cada importe, pero el total —que es lo
 * que se concilia contra el cargo del banco— queda completo.
 */
export async function importarDispersionDesdeRecibos(params: {
  organizationId: string;
  legalEntityId: string;
  recibos: ReciboParaDispersion[];
  userId?: string;
  source?: string;
}): Promise<ResultadoNominaADispersion> {
  if (params.recibos.length === 0) {
    throw new Error('No hay recibos de nómina para construir la dispersión.');
  }
  const fechas = [...new Set(params.recibos.map((r) => r.fechaPago))];
  if (fechas.length !== 1) {
    throw new Error(
      `Los recibos pertenecen a ${fechas.length} fechas de pago (${fechas.join(', ')}). ` +
        'Importa cada quincena por separado: cada fecha corresponde a un cargo bancario.'
    );
  }
  const periodDate = fechas[0];
  const advertencias: string[] = [];

  // El autor se resuelve de la sesión si no lo pasa el llamador: `imported_by` es NOT NULL
  // y un string vacío no es un uuid válido.
  const sb = getSupabase();
  const userId = params.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para importar la dispersión.');

  // Recibos sin RFC o sin nombre no impiden conciliar el total, pero se avisa.
  const sinRfc = params.recibos.filter((r) => !r.rfc).length;
  if (sinRfc > 0) advertencias.push(`${sinRfc} recibo(s) sin RFC.`);
  const sinEmpleado = params.recibos.filter((r) => !r.numEmpleado).length;
  if (sinEmpleado > 0) advertencias.push(`${sinEmpleado} recibo(s) sin número de empleado.`);

  const lineas: LineaDispersion[] = params.recibos.map((r, idx) => ({
    sec: idx + 1,
    clabe: '',
    monto: Math.round(r.neto * 100) / 100,
    nombre: r.nombre || r.rfc || `Empleado ${idx + 1}`,
    concepto: `NÓMINA ${periodDate} · ${r.numEmpleado || 's/n'} · ${r.uuid.slice(0, 8)}`,
    rfc: r.rfc,
  }));

  // Hash canónico: los UUID de los recibos y sus importes. Reimportar la misma quincena
  // actualiza, no duplica, aunque el archivo venga con otro orden.
  const canonico = params.recibos
    .map((r) => `${r.uuid}:${r.neto.toFixed(2)}`)
    .sort()
    .join('|');
  const fileHash = await calculateSha256(canonico);

  const importacion = await persistirDispersion({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    periodDate,
    source: params.source ?? 'nomina_20_campos',
    fileHash,
    lineas,
    concepto: `NÓMINA ${periodDate}`,
    userId,
    advertencias,
  });

  const conciliacion = await conciliarDispersion({ disbursementId: importacion.id });
  return {
    period_date: periodDate,
    recibos: params.recibos.length,
    total: importacion.total,
    importacion,
    conciliacion,
    advertencias,
  };
}

/** Concilia todas las dispersiones pendientes de un ente. */
export async function conciliarPendientes(params: {
  legalEntityId: string;
  toleranciaDias?: number;
}): Promise<ResultadoConciliacionNomina[]> {
  const sb = getSupabase();
  const { data } = await sb
    .from('payroll_disbursements')
    .select('id')
    .eq('legal_entity_id', params.legalEntityId)
    .neq('estado', 'conciliado')
    .order('period_date', { ascending: true });

  const resultados: ResultadoConciliacionNomina[] = [];
  for (const d of data ?? []) {
    resultados.push(
      await conciliarDispersion({
        disbursementId: String(d.id),
        toleranciaDias: params.toleranciaDias,
      })
    );
  }
  return resultados;
}

// ---------------------------------------------------------------------------
// Consultas para la pantalla
// ---------------------------------------------------------------------------

export interface DispersionListada {
  id: string;
  period_date: string;
  total: number;
  lineas: number;
  concepto: string | null;
  estado: 'pendiente' | 'conciliado' | 'diferencia' | 'sin_movimiento';
  diferencia: number | null;
  nota: string | null;
  bank_transaction_id: string | null;
  banco_fecha: string | null;
  banco_monto: number | null;
}

/** Dispersiones importadas, de la más reciente a la más antigua. */
export async function listarDispersiones(legalEntityId: string): Promise<DispersionListada[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('payroll_disbursements')
    .select('id, period_date, total, lineas, concepto, estado, diferencia, nota, bank_transaction_id')
    .eq('legal_entity_id', legalEntityId)
    .order('period_date', { ascending: false });
  if (error) throw new Error(`Leyendo las dispersiones: ${error.message}`);

  const filas = data ?? [];
  const movIds = [...new Set(filas.map((f) => String(f.bank_transaction_id ?? '')).filter(Boolean))];
  const infoMov = new Map<string, { fecha: string; monto: number }>();
  if (movIds.length > 0) {
    const { data: movs } = await sb
      .from('bank_transactions')
      .select('id, transaction_date, amount')
      .in('id', movIds);
    for (const m of movs ?? []) {
      infoMov.set(String(m.id), {
        fecha: String(m.transaction_date),
        monto: Number(m.amount),
      });
    }
  }

  return filas.map((f) => {
    const mov = f.bank_transaction_id ? infoMov.get(String(f.bank_transaction_id)) : undefined;
    return {
      id: String(f.id),
      period_date: String(f.period_date),
      total: Number(f.total),
      lineas: Number(f.lineas),
      concepto: (f.concepto as string | null) ?? null,
      estado: String(f.estado) as DispersionListada['estado'],
      diferencia: f.diferencia === null ? null : Number(f.diferencia),
      nota: (f.nota as string | null) ?? null,
      bank_transaction_id: (f.bank_transaction_id as string | null) ?? null,
      banco_fecha: mov?.fecha ?? null,
      banco_monto: mov?.monto ?? null,
    };
  });
}

/** Líneas (trabajadores) de una dispersión. */
export async function listarLineasDispersion(disbursementId: string): Promise<LineaDispersion[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('payroll_disbursement_lines')
    .select('sec, clabe, monto, nombre, concepto, rfc')
    .eq('disbursement_id', disbursementId)
    .order('sec', { ascending: true });
  if (error) throw new Error(`Leyendo las líneas: ${error.message}`);
  return (data ?? []).map((l) => ({
    sec: Number(l.sec),
    clabe: String(l.clabe),
    monto: Number(l.monto),
    nombre: String(l.nombre),
    concepto: String(l.concepto),
    rfc: String(l.rfc),
  }));
}

export interface MovimientoNomina {
  id: string;
  fecha: string;
  monto: number;
  descripcion: string;
  estado_banco: string;
  /** Dispersión que ya lo cubre, si hay alguna. */
  dispersion_id: string | null;
  estado_dispersion: string | null;
  diferencia: number | null;
}

/**
 * Cargos de nómina del banco, marcando cuáles NO tienen dispersión importada.
 *
 * Es la vista que hace visible el hueco: un cargo con `dispersion_id = null` es un pago
 * que el banco registró y el sistema no puede explicar todavía.
 */
export async function movimientosNomina(legalEntityId: string): Promise<MovimientoNomina[]> {
  const sb = getSupabase();
  const { data: movs, error } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, amount, description, status')
    .eq('legal_entity_id', legalEntityId)
    .eq('transaction_type', 'debit')
    .ilike('description', '%NOMINA%')
    .order('transaction_date', { ascending: false });
  if (error) throw new Error(`Leyendo los movimientos de nómina: ${error.message}`);

  const { data: disps } = await sb
    .from('payroll_disbursements')
    .select('id, bank_transaction_id, estado, diferencia')
    .eq('legal_entity_id', legalEntityId)
    .not('bank_transaction_id', 'is', null);
  const porMov = new Map(
    (disps ?? []).map((d) => [
      String(d.bank_transaction_id),
      {
        id: String(d.id),
        estado: String(d.estado),
        diferencia: d.diferencia === null ? null : Number(d.diferencia),
      },
    ])
  );

  return (movs ?? []).map((m) => {
    const d = porMov.get(String(m.id));
    return {
      id: String(m.id),
      fecha: String(m.transaction_date),
      monto: Number(m.amount),
      descripcion: String(m.description),
      estado_banco: String(m.status),
      dispersion_id: d?.id ?? null,
      estado_dispersion: d?.estado ?? null,
      diferencia: d?.diferencia ?? null,
    };
  });
}

/** Elimina una dispersión importada por error (las líneas se van en cascada). */
export async function eliminarDispersion(disbursementId: string): Promise<void> {
  const sb = getSupabase();
  const { data: disb } = await sb
    .from('payroll_disbursements')
    .select('id, organization_id, legal_entity_id, bank_transaction_id')
    .eq('id', disbursementId)
    .single();
  if (!disb) throw new Error('No se encontró la dispersión.');

  // Si había conciliado un movimiento, se devuelve a pendiente: el cargo vuelve a estar
  // sin explicación, que es la verdad una vez borrada la dispersión.
  if (disb.bank_transaction_id) {
    await sb
      .from('bank_transactions')
      .update({ status: 'pending' })
      .eq('id', String(disb.bank_transaction_id));
  }
  const { error } = await sb.from('payroll_disbursements').delete().eq('id', disbursementId);
  if (error) throw new Error(`Eliminando la dispersión: ${error.message}`);
}
