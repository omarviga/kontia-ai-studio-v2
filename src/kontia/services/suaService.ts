// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — SUA/IDSE fase 1: orquestación (Supabase + archivos para carga manual)
 * ---------------------------------------------------------------------------
 * Esta fase sólo GENERA archivos para cargarlos a mano en IDSE (DISPMAG) y
 * en el SUA 3.7.1. No presenta nada al IMSS ni a ninguna autoridad (ADR-001),
 * no autentica con e.firma ni con certificado dentro de KONTIA y no descarga
 * acuses del portal: el acuse se registra a mano con `idseAcusesService.ts`
 * (migración 0162). Cada generación queda registrada en
 * `sua_archivos_generados` con su hash SHA-256, para auditar qué se generó,
 * cuándo y con qué contenido.
 *
 * La generación del contenido vive en los servicios puros `suaDispmag.ts`
 * (registros 08/07/02 de 168 posiciones, verificados contra la Guía oficial
 * IMSS) y `suaArchivos.ts` (formatos SUA verificados + constructor por
 * mapeo confirmado). Este servicio sólo lee/escribe Supabase y arma las
 * filas de datos para esos generadores.
 */
import { zipSync, strToU8 } from 'fflate';
import { getSupabase } from '@/kontia/lib/supabase';
import { sha256Hex } from './imssService';
import {
  ajustarFechaDescuentoSua,
  formatearValorDescuentoSua,
  nombreConSeparadorSua,
  validarMapeoSua,
  type ArchivoSua,
  type CampoMapeoSua,
  type FilaSua,
} from './suaArchivos';
import {
  generarContenidoDispmag,
  generarRegistroDispmag,
  nombreArchivoDispmag,
  validarDatosDispmag,
  type DatosTrabajadorDispmag,
  type TipoMovimientoDispmag,
} from './suaDispmag';

export type TipoMovimientoAfiliatorio =
  | 'alta'
  | 'baja'
  | 'reingreso'
  | 'modificacion'
  | 'ausentismo'
  | 'incapacidad';

export type TipoArchivoGenerado =
  | 'dispmag_alta'
  | 'dispmag_baja'
  | 'dispmag_modificacion'
  | 'sua_aseg'
  | 'sua_afil'
  | 'sua_movt'
  | 'sua_cred'
  | 'sua_incap';

export interface RegistroPatronalSua {
  id: string;
  legalEntityId: string;
  claseRiesgo: string;
  primaRt: number;
  numeroRegistroPatronal: string | null;
}

export interface TrabajadorSua {
  id: string;
  legalEntityId: string;
  nss: string;
  curp: string | null;
  rfc: string | null;
  nombre: string;
  apellidoPaterno: string | null;
  apellidoMaterno: string | null;
  nombres: string | null;
  salarioDiario: number;
  sbc: number;
  fechaIngreso: string;
  fechaBaja: string | null;
  activo: boolean;
  tipoTrabajador: string;
  tipoSalario: string;
  tipoJornada: string;
  umf: string | null;
  claveTrabajador: string | null;
}

export interface CreditoSua {
  id: string;
  trabajadorId: string;
  modalidad: 'porcentaje' | 'cuota_fija' | 'factor_vsm';
  valor: number;
  fechaInicio: string;
  activo: boolean;
  numeroCredito: string | null;
  avisoRef: string | null;
}

export interface MovimientoAfiliatorio {
  id: string;
  trabajadorId: string;
  registroPatronalId: string | null;
  tipo: TipoMovimientoAfiliatorio;
  fechaMovimiento: string;
  fechaFin: string | null;
  sbc: number | null;
  dias: number | null;
  folioIncapacidad: string | null;
  causaBaja: string | null;
  estado: 'pendiente' | 'generado' | 'cancelado' | 'operado' | 'rechazado';
  archivoGeneradoId: string | null;
  /** Acuse IDSE que resolvió el movimiento (0162) y motivo del rechazo, si lo hubo. */
  resultadoAcuseId: string | null;
  motivoResultado: string | null;
  observaciones: string | null;
  createdAt: string;
}

export interface ArchivoGeneradoSua {
  id: string;
  legalEntityId: string;
  registroPatronalId: string | null;
  tipoArchivo: TipoArchivoGenerado;
  nombreArchivo: string;
  contenidoHash: string;
  periodo: string | null;
  movimientosIncluidos: number;
  estado: 'generado' | 'confirmado_cargado' | 'descartado';
  advertencias: string[];
  generadoEn: string;
}

export interface MapeoSuaConfirmado {
  id: string;
  archivo: ArchivoSua;
  campos: CampoMapeoSua[];
  notas: string | null;
  confirmadoEn: string;
}

const mapearRegistro = (r: Record<string, unknown>): RegistroPatronalSua => ({
  id: String(r.id),
  legalEntityId: String(r.legal_entity_id),
  claseRiesgo: String(r.clase_riesgo),
  primaRt: Number(r.prima_rt),
  numeroRegistroPatronal: r.numero_registro_patronal ? String(r.numero_registro_patronal) : null,
});

const mapearTrabajador = (r: Record<string, unknown>): TrabajadorSua => ({
  id: String(r.id),
  legalEntityId: String(r.legal_entity_id),
  nss: String(r.nss),
  curp: r.curp ? String(r.curp) : null,
  rfc: r.rfc ? String(r.rfc) : null,
  nombre: String(r.nombre),
  apellidoPaterno: r.apellido_paterno ? String(r.apellido_paterno) : null,
  apellidoMaterno: r.apellido_materno ? String(r.apellido_materno) : null,
  nombres: r.nombres ? String(r.nombres) : null,
  salarioDiario: Number(r.salario_diario),
  sbc: Number(r.sbc),
  fechaIngreso: String(r.fecha_ingreso),
  fechaBaja: r.fecha_baja ? String(r.fecha_baja) : null,
  activo: Boolean(r.activo),
  tipoTrabajador: String(r.tipo_trabajador ?? '1'),
  tipoSalario: String(r.tipo_salario ?? '0'),
  tipoJornada: String(r.tipo_jornada ?? '0'),
  umf: r.umf ? String(r.umf) : null,
  claveTrabajador: r.clave_trabajador ? String(r.clave_trabajador) : null,
});

const mapearCredito = (r: Record<string, unknown>): CreditoSua => ({
  id: String(r.id),
  trabajadorId: String(r.trabajador_id),
  modalidad: String(r.modalidad) as CreditoSua['modalidad'],
  valor: Number(r.valor),
  fechaInicio: String(r.fecha_inicio),
  activo: Boolean(r.activo),
  numeroCredito: r.numero_credito ? String(r.numero_credito) : null,
  avisoRef: r.aviso_ref ? String(r.aviso_ref) : null,
});

const mapearMovimiento = (r: Record<string, unknown>): MovimientoAfiliatorio => ({
  id: String(r.id),
  trabajadorId: String(r.trabajador_id),
  registroPatronalId: r.registro_patronal_id ? String(r.registro_patronal_id) : null,
  tipo: String(r.tipo) as TipoMovimientoAfiliatorio,
  fechaMovimiento: String(r.fecha_movimiento),
  fechaFin: r.fecha_fin ? String(r.fecha_fin) : null,
  sbc: r.sbc === null || r.sbc === undefined ? null : Number(r.sbc),
  dias: r.dias === null || r.dias === undefined ? null : Number(r.dias),
  folioIncapacidad: r.folio_incapacidad ? String(r.folio_incapacidad) : null,
  causaBaja: r.causa_baja ? String(r.causa_baja) : null,
  estado: String(r.estado) as MovimientoAfiliatorio['estado'],
  archivoGeneradoId: r.archivo_generado_id ? String(r.archivo_generado_id) : null,
  resultadoAcuseId: r.resultado_acuse_id ? String(r.resultado_acuse_id) : null,
  motivoResultado: r.motivo_resultado ? String(r.motivo_resultado) : null,
  observaciones: r.observaciones ? String(r.observaciones) : null,
  createdAt: String(r.created_at),
});

const mapearArchivo = (r: Record<string, unknown>): ArchivoGeneradoSua => ({
  id: String(r.id),
  legalEntityId: String(r.legal_entity_id),
  registroPatronalId: r.registro_patronal_id ? String(r.registro_patronal_id) : null,
  tipoArchivo: String(r.tipo_archivo) as TipoArchivoGenerado,
  nombreArchivo: String(r.nombre_archivo),
  contenidoHash: String(r.contenido_hash),
  periodo: r.periodo ? String(r.periodo) : null,
  movimientosIncluidos: Number(r.movimientos_incluidos ?? 0),
  estado: String(r.estado) as ArchivoGeneradoSua['estado'],
  advertencias: Array.isArray(r.advertencias) ? (r.advertencias as unknown[]).map(String) : [],
  generadoEn: String(r.generado_en),
});

async function usuarioActualId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error('No hay sesión activa para registrar la generación.');
  return data.user.id;
}

// ---------------------------------------------------------------------------
// Lecturas base (IMSS)
// ---------------------------------------------------------------------------

export async function listarRegistrosPatronalesSua(
  organizationId: string,
): Promise<RegistroPatronalSua[]> {
  const { data, error } = await getSupabase()
    .from('imss_registros_patronales')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at');
  if (error) throw new Error('Listando registros patronales: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => mapearRegistro(r));
}

export async function actualizarNumeroRegistroPatronal(
  registroId: string,
  numero: string,
): Promise<void> {
  const limpio = numero.trim().toUpperCase();
  if (!limpio) throw new Error('El número de registro patronal es obligatorio para generar DISPMAG.');
  if (limpio.length > 11) {
    throw new Error(`El registro patronal tiene ${limpio.length} caracteres (máximo 11, el ancho del campo DISPMAG).`);
  }
  const { error } = await getSupabase()
    .from('imss_registros_patronales')
    .update({ numero_registro_patronal: limpio })
    .eq('id', registroId);
  if (error) throw new Error('Guardando el registro patronal: ' + error.message);
}

export async function listarTrabajadoresSua(
  organizationId: string,
  legalEntityId: string,
): Promise<TrabajadorSua[]> {
  const { data, error } = await getSupabase()
    .from('imss_trabajadores')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('nombre');
  if (error) throw new Error('Listando trabajadores: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => mapearTrabajador(r));
}

/** Completa los datos DISPMAG de un trabajador (apellidos, UMF, clave, tipos). */
export async function actualizarDatosDispmagTrabajador(
  trabajadorId: string,
  datos: {
    apellidoPaterno?: string | null;
    apellidoMaterno?: string | null;
    nombres?: string | null;
    umf?: string | null;
    claveTrabajador?: string | null;
    tipoTrabajador?: string;
    tipoSalario?: string;
    tipoJornada?: string;
  },
): Promise<void> {
  const umf = (datos.umf ?? '').trim();
  if (umf && !/^[0-9]{3}$/.test(umf)) throw new Error('La UMF debe tener 3 dígitos.');
  const clave = (datos.claveTrabajador ?? '').trim();
  if (clave.length > 10) throw new Error('La clave del trabajador tiene más de 10 caracteres.');
  const { error } = await getSupabase()
    .from('imss_trabajadores')
    .update({
      apellido_paterno: (datos.apellidoPaterno ?? '').trim() || null,
      apellido_materno: (datos.apellidoMaterno ?? '').trim() || null,
      nombres: (datos.nombres ?? '').trim() || null,
      umf: umf || null,
      clave_trabajador: clave || null,
      tipo_trabajador: datos.tipoTrabajador ?? '1',
      tipo_salario: datos.tipoSalario ?? '0',
      tipo_jornada: datos.tipoJornada ?? '0',
    })
    .eq('id', trabajadorId);
  if (error) throw new Error('Guardando los datos DISPMAG del trabajador: ' + error.message);
}

export async function listarCreditosSua(
  organizationId: string,
  legalEntityId: string,
): Promise<CreditoSua[]> {
  const { data, error } = await getSupabase()
    .from('imss_creditos_infonavit')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('fecha_inicio');
  if (error) throw new Error('Listando créditos INFONAVIT: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => mapearCredito(r));
}

export async function actualizarNumeroCredito(creditoId: string, numero: string): Promise<void> {
  const limpio = numero.replace(/\D/g, '');
  if (!/^[0-9]{10}$/.test(limpio)) {
    throw new Error('El número de crédito debe tener 10 dígitos (lo exige Cred.txt del SUA).');
  }
  if (Number(limpio) <= 0) throw new Error('El número de crédito debe ser mayor que 0.');
  const { error } = await getSupabase()
    .from('imss_creditos_infonavit')
    .update({ numero_credito: limpio })
    .eq('id', creditoId);
  if (error) throw new Error('Guardando el número de crédito: ' + error.message);
}

// ---------------------------------------------------------------------------
// Movimientos afiliatorios
// ---------------------------------------------------------------------------

export async function listarMovimientos(
  organizationId: string,
  legalEntityId?: string | null,
): Promise<MovimientoAfiliatorio[]> {
  let q = getSupabase()
    .from('imss_movimientos_afiliatorios')
    .select('*')
    .eq('organization_id', organizationId);
  if (legalEntityId) q = q.eq('legal_entity_id', legalEntityId);
  const { data, error } = await q.order('fecha_movimiento', { ascending: false });
  if (error) throw new Error('Listando movimientos afiliatorios: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => mapearMovimiento(r));
}

export async function crearMovimiento(entrada: {
  organizationId: string;
  legalEntityId: string;
  trabajadorId: string;
  registroPatronalId?: string | null;
  tipo: TipoMovimientoAfiliatorio;
  fechaMovimiento: string;
  fechaFin?: string | null;
  sbc?: number | null;
  dias?: number | null;
  folioIncapacidad?: string | null;
  causaBaja?: string | null;
  observaciones?: string | null;
}): Promise<MovimientoAfiliatorio> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entrada.fechaMovimiento)) {
    throw new Error('La fecha del movimiento debe ser AAAA-MM-DD.');
  }
  if ((entrada.tipo === 'alta' || entrada.tipo === 'reingreso' || entrada.tipo === 'modificacion') && !entrada.sbc) {
    throw new Error('El SBC es obligatorio para alta, reingreso y modificación de salario.');
  }
  if (entrada.tipo === 'baja' && !entrada.causaBaja) {
    throw new Error('La causa de baja es obligatoria para la baja.');
  }
  if ((entrada.tipo === 'ausentismo' || entrada.tipo === 'incapacidad') && !entrada.dias) {
    throw new Error('Los días son obligatorios para ausentismo e incapacidad.');
  }
  if (entrada.fechaFin && entrada.fechaFin < entrada.fechaMovimiento) {
    throw new Error('La fecha fin no puede ser anterior a la fecha del movimiento.');
  }
  const sb = getSupabase();
  const { data, error } = await sb
    .from('imss_movimientos_afiliatorios')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      trabajador_id: entrada.trabajadorId,
      registro_patronal_id: entrada.registroPatronalId ?? null,
      tipo: entrada.tipo,
      fecha_movimiento: entrada.fechaMovimiento,
      fecha_fin: entrada.fechaFin ?? null,
      sbc: entrada.sbc ?? null,
      dias: entrada.dias ?? null,
      folio_incapacidad: entrada.folioIncapacidad?.trim() ? entrada.folioIncapacidad.trim() : null,
      causa_baja: entrada.causaBaja ?? null,
      observaciones: entrada.observaciones?.trim() ? entrada.observaciones.trim() : null,
      created_by: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error) throw new Error('Creando el movimiento afiliatorio: ' + error.message);
  return mapearMovimiento(data as Record<string, unknown>);
}

export async function cancelarMovimiento(movimientoId: string): Promise<void> {
  const { data, error } = await getSupabase()
    .from('imss_movimientos_afiliatorios')
    .update({ estado: 'cancelado' })
    .eq('id', movimientoId)
    .eq('estado', 'pendiente')
    .select('id');
  if (error) throw new Error('Cancelando el movimiento: ' + error.message);
  if (!data || data.length === 0) {
    throw new Error('Sólo se puede cancelar un movimiento pendiente (no generado).');
  }
}

// ---------------------------------------------------------------------------
// Construcción de filas para los generadores puros
// ---------------------------------------------------------------------------

/** Tipo DISPMAG de un movimiento (ausentismo/incapacidad no van en DISPMAG). */
export function tipoDispmagDeMovimiento(
  tipo: TipoMovimientoAfiliatorio,
): TipoMovimientoDispmag | null {
  if (tipo === 'alta' || tipo === 'reingreso') return '08';
  if (tipo === 'baja') return '02';
  if (tipo === 'modificacion') return '07';
  return null;
}

/** Tipo SUA Movt.txt de un movimiento (el alta no va en Movt: va en Aseg). */
export function tipoSuaDeMovimiento(tipo: TipoMovimientoAfiliatorio): string | null {
  if (tipo === 'baja') return '02';
  if (tipo === 'modificacion') return '07';
  if (tipo === 'reingreso') return '08';
  if (tipo === 'ausentismo') return '11';
  if (tipo === 'incapacidad') return '12';
  return null;
}

export function filaDispmagDe(
  trabajador: TrabajadorSua,
  registroPatronal: string,
  movimiento: MovimientoAfiliatorio,
  guia: string = '',
  modalidad: 'general' | 'plataformas' = 'general',
): DatosTrabajadorDispmag {
  return {
    registroPatronal,
    nss: trabajador.nss,
    apellidoPaterno: trabajador.apellidoPaterno ?? '',
    apellidoMaterno: trabajador.apellidoMaterno,
    nombres: trabajador.nombres ?? '',
    curp: trabajador.curp ?? '',
    sbc: movimiento.sbc ?? trabajador.sbc,
    tipoTrabajador: trabajador.tipoTrabajador,
    tipoSalario: trabajador.tipoSalario,
    jornada: trabajador.tipoJornada,
    fecha: movimiento.fechaMovimiento,
    umf: trabajador.umf,
    claveTrabajador: trabajador.claveTrabajador,
    causaBaja: movimiento.causaBaja,
    guia,
    modalidad,
  };
}

/** Valida los movimientos pendientes de un tipo DISPMAG y genera el contenido. */
export function generarDispmagDeMovimientos(
  tipo: TipoMovimientoDispmag,
  movimientos: MovimientoAfiliatorio[],
  trabajadores: Map<string, TrabajadorSua>,
  registroPatronal: string,
  guia: string = '',
  modalidad: 'general' | 'plataformas' = 'general',
): { contenido: string; advertencias: string[]; lineas: string[] } {
  if (movimientos.length === 0) throw new Error('No hay movimientos pendientes de este tipo para generar el archivo.');
  const advertencias: string[] = [];
  const lineas = movimientos.map((m) => {
    const t = trabajadores.get(m.trabajadorId);
    if (!t) throw new Error(`No se encontró el trabajador del movimiento ${m.id}.`);
    const datos = filaDispmagDe(t, registroPatronal, m, guia, modalidad);
    const v = validarDatosDispmag(datos, tipo);
    if (v.errores.length > 0) {
      throw new Error(`Trabajador ${t.nombre} (NSS ${t.nss}): ${v.errores[0]}`);
    }
    for (const a of v.advertencias) advertencias.push(`${t.nombre}: ${a}`);
    return generarRegistroDispmag(datos, tipo);
  });
  return { contenido: generarContenidoDispmag(lineas), advertencias, lineas };
}

export function nombreArchivoDispmagDe(
  tipo: TipoMovimientoDispmag,
  registroPatronal: string,
): string {
  return nombreArchivoDispmag(tipo, registroPatronal, new Date());
}

/** Fila SUA de un trabajador (Aseg/Afil). El nombre con $ se compone aparte. */
export function filaSuaDeTrabajador(t: TrabajadorSua): FilaSua {
  return {
    nss: t.nss,
    rfc: t.rfc ?? '',
    curp: t.curp ?? '',
    apellido_paterno: t.apellidoPaterno ?? '',
    apellido_materno: t.apellidoMaterno ?? '',
    nombres: t.nombres ?? '',
    nombre_sua: nombreConSeparadorSua(t.apellidoPaterno ?? '', t.apellidoMaterno, t.nombres ?? ''),
    sbc: t.sbc,
    clave_trabajador: t.claveTrabajador ?? '',
  };
}

/** Fila SUA de un movimiento (Movt/Incap). */
export function filaSuaDeMovimiento(m: MovimientoAfiliatorio, t: TrabajadorSua): FilaSua {
  return {
    ...filaSuaDeTrabajador(t),
    tipo_movimiento: tipoSuaDeMovimiento(m.tipo) ?? '',
    fecha_movimiento: m.fechaMovimiento,
    fecha_fin: m.fechaFin ?? '',
    dias: m.dias ?? '',
    folio_incapacidad: m.folioIncapacidad ?? '',
  };
}

/**
 * Fila SUA de un crédito INFONAVIT (Cred). La modalidad de KONTIA se traduce
 * al tipo de descuento SUA 1:1 (porcentaje → 1, cuota fija $ → 2, factor
 * VSM → 3) y el valor se codifica en 8 posiciones con la regla verificada
 * del manual. El código de crédito (15–20) NO vive en KONTIA: el despacho
 * lo aporta como campo fijo en el mapeo o lo deja para el SUA.
 */
export function filaSuaDeCredito(c: CreditoSua, t: TrabajadorSua): FilaSua {
  let tipoDescuento = '1';
  let entero = 0;
  let decimales = 0;
  if (c.modalidad === 'porcentaje') {
    tipoDescuento = '1';
    const porcentaje = c.valor * 100;
    entero = Math.floor(porcentaje);
    decimales = Math.round((porcentaje - entero) * 100);
  } else if (c.modalidad === 'cuota_fija') {
    tipoDescuento = '2';
    entero = Math.floor(c.valor);
    decimales = Math.round((c.valor - entero) * 100);
  } else {
    tipoDescuento = '3';
    entero = Math.floor(c.valor);
    decimales = Math.round((c.valor - entero) * 10000);
  }
  return {
    ...filaSuaDeTrabajador(t),
    numero_credito: c.numeroCredito ?? '',
    tipo_descuento: tipoDescuento,
    valor_descuento: formatearValorDescuentoSua(tipoDescuento, entero, decimales),
    fecha_inicio_descuento: ajustarFechaDescuentoSua(c.fechaInicio),
  };
}

// ---------------------------------------------------------------------------
// Archivos generados (auditoría) y mapeos confirmados
// ---------------------------------------------------------------------------

export async function listarArchivosGenerados(
  organizationId: string,
  legalEntityId?: string | null,
): Promise<ArchivoGeneradoSua[]> {
  let q = getSupabase()
    .from('sua_archivos_generados')
    .select('*')
    .eq('organization_id', organizationId);
  if (legalEntityId) q = q.eq('legal_entity_id', legalEntityId);
  const { data, error } = await q.order('generado_en', { ascending: false }).limit(200);
  if (error) throw new Error('Listando archivos generados: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => mapearArchivo(r));
}

export async function registrarArchivoGenerado(entrada: {
  organizationId: string;
  legalEntityId: string;
  registroPatronalId?: string | null;
  tipoArchivo: TipoArchivoGenerado;
  nombreArchivo: string;
  contenido: string;
  periodo?: string | null;
  movimientosIncluidos?: number;
  advertencias?: string[];
}): Promise<ArchivoGeneradoSua> {
  const hash = await sha256Hex(entrada.contenido);
  const sb = getSupabase();
  const { data, error } = await sb
    .from('sua_archivos_generados')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      registro_patronal_id: entrada.registroPatronalId ?? null,
      tipo_archivo: entrada.tipoArchivo,
      nombre_archivo: entrada.nombreArchivo,
      contenido_hash: hash,
      periodo: entrada.periodo ?? null,
      movimientos_incluidos: entrada.movimientosIncluidos ?? 0,
      advertencias: entrada.advertencias ?? [],
      generado_por: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error) throw new Error('Registrando el archivo generado: ' + error.message);
  return mapearArchivo(data as Record<string, unknown>);
}

export async function marcarMovimientosGenerados(
  movimientoIds: string[],
  archivoId: string,
): Promise<void> {
  if (movimientoIds.length === 0) return;
  const unicos = [...new Set(movimientoIds)];
  const { data, error } = await getSupabase()
    .from('imss_movimientos_afiliatorios')
    .update({ estado: 'generado', archivo_generado_id: archivoId, generado_en: new Date().toISOString() })
    .in('id', unicos)
    .eq('estado', 'pendiente')
    .select('id');
  if (error) throw new Error('Marcando los movimientos como generados: ' + error.message);
  // Otra pestaña pudo consumir el movimiento entre la lectura y el update.
  // No se reporta éxito si el archivo quedó incompleto.
  const actualizados = new Set((data ?? []).map((r) => String((r as Record<string, unknown>).id)));
  if (actualizados.size !== unicos.length) {
    throw new Error('El archivo quedó incompleto: otro proceso tomó uno o más movimientos. Descarta este archivo y vuelve a generarlo.');
  }
}

export async function marcarArchivoCargado(archivoId: string): Promise<void> {
  const { error } = await getSupabase()
    .from('sua_archivos_generados')
    .update({ estado: 'confirmado_cargado' })
    .eq('id', archivoId)
    .eq('estado', 'generado');
  if (error) throw new Error('Marcando el archivo como cargado: ' + error.message);
}

export async function descartarArchivo(archivoId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('sua_archivos_generados')
    .update({ estado: 'descartado' })
    .eq('id', archivoId)
    .eq('estado', 'generado');
  if (error) throw new Error('Descartando el archivo: ' + error.message);
  // Un archivo descartado no debe dejar movimientos DISPMAG atorados en
  // «generado»: vuelven a pendiente y se pueden incluir en otro archivo.
  const { error: errMov } = await sb
    .from('imss_movimientos_afiliatorios')
    .update({ estado: 'pendiente', archivo_generado_id: null, generado_en: null })
    .eq('archivo_generado_id', archivoId)
    .eq('estado', 'generado');
  if (errMov) throw new Error('Liberando movimientos del archivo descartado: ' + errMov.message);
}

export async function listarMapeosSua(
  organizationId: string,
): Promise<MapeoSuaConfirmado[]> {
  const { data, error } = await getSupabase()
    .from('sua_mapeos_confirmados')
    .select('*')
    .eq('organization_id', organizationId);
  if (error) throw new Error('Listando mapeos SUA: ' + error.message);
  return (data ?? []).map((r: Record<string, unknown>) => {
    const row = r;
    const campos = Array.isArray(row.campos) ? (row.campos as CampoMapeoSua[]) : [];
    return {
      id: String(row.id),
      archivo: String(row.archivo) as ArchivoSua,
      campos,
      notas: row.notas ? String(row.notas) : null,
      confirmadoEn: String(row.confirmado_en),
    };
  });
}

export async function guardarMapeoSua(
  organizationId: string,
  archivo: ArchivoSua,
  campos: CampoMapeoSua[],
  notas?: string | null,
): Promise<void> {
  const v = validarMapeoSua(archivo, campos);
  if (v.errores.length > 0) throw new Error(`El mapeo tiene errores: ${v.errores[0]}`);
  const sb = getSupabase();
  const { error } = await sb.from('sua_mapeos_confirmados').upsert(
    {
      organization_id: organizationId,
      archivo,
      campos,
      notas: notas?.trim() ? notas.trim() : null,
      confirmado_por: await usuarioActualId(),
      confirmado_en: new Date().toISOString(),
    },
    { onConflict: 'organization_id,archivo' },
  );
  if (error) throw new Error('Guardando el mapeo SUA: ' + error.message);
}

// ---------------------------------------------------------------------------
// Descargas (navegador)
// ---------------------------------------------------------------------------

export function descargarTexto(nombreArchivo: string, contenido: string, tipoMime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([contenido], { type: tipoMime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}

/** Empaqueta varios archivos de texto en un ZIP (fflate, en cliente). */
export function descargarZip(nombreArchivo: string, archivos: Array<{ nombre: string; contenido: string }>): void {
  if (archivos.length === 0) throw new Error('No hay archivos para empaquetar en el ZIP.');
  const entradas: Record<string, Uint8Array> = {};
  for (const f of archivos) entradas[f.nombre] = strToU8(f.contenido);
  const zip = zipSync(entradas);
  const blob = new Blob([zip], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  URL.revokeObjectURL(url);
}
