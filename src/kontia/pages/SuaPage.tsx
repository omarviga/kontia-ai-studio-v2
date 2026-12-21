// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — SUA e IDSE fase 1: archivos para carga manual
 * ---------------------------------------------------------------------------
 * Esta pantalla GENERA archivos para cargarlos a mano en IDSE (DISPMAG) y en
 * el SUA 3.7.1. NO presenta nada al IMSS ni a ninguna autoridad (ADR-001),
 * NO autentica con e.firma ni con certificado dentro de KONTIA y NO descarga
 * acuses del portal: el acuse se registra a mano (folio, fecha de presentación,
 * resultado y PDF) con `idseAcusesService.ts` (migración 0162). Desde el
 * 14/10/2026 la e.firma del SAT es el único certificado válido para
 * movimientos en IDSE (NPIE y certificado IMSS derogados).
 *
 * DISPMAG: registros de detalle 08/07/02 de 168 posiciones, verificados
 * contra la Guía oficial IMSS. La línea sumaria NO se genera (su formato
 * posicional no se pudo verificar en ninguna fuente y no se inventa): el
 * despacho debe validarla/completarla con un archivo real aceptado por IDSE.
 * Los catálogos de tipo de trabajador, tipo de salario, jornada y causa de
 * baja son de fuentes secundarias (no oficiales) y deben validarse contra
 * un DISPMAG real aceptado.
 *
 * SUA: ningún archivo se genera con posiciones inventadas. Cada archivo
 * exige un mapeo campo → posición confirmado por el usuario contra el SUA
 * 3.7.1 del despacho (Utilerías → Exportar Datos a TXT genera los 5
 * archivos de referencia). Sin mapeo confirmado no hay archivo: todos los
 * archivos SUA van marcados BETA. Orden de importación en el SUA: primero
 * Aseg, luego Afil, Movt, Cred, Incap.
 *
 * Cada generación queda registrada en `sua_archivos_generados` con su hash
 * SHA-256. Un movimiento DISPMAG generado cambia a estado «generado»; la
 * generación SUA no consume movimientos (un mismo movimiento va en DISPMAG
 * y en Movt.txt, que son archivos independientes).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  ADVERTENCIA_CATALOGOS_DISPMAG,
  ADVERTENCIA_SUMARIA_DISPMAG,
  CAUSAS_BAJA,
  TIPOS_JORNADA,
  TIPOS_SALARIO,
  TIPOS_TRABAJADOR,
  type TipoMovimientoDispmag,
} from '@/kontia/services/suaDispmag';
import {
  ARCHIVOS_SUA,
  FUENTES_SUA,
  TIPOS_MOVIMIENTO_SUA,
  generarContenidoSua,
  infoArchivoSua,
  nombreArchivoSua,
  validarMapeoSua,
  type ArchivoSua,
  type CampoMapeoSua,
} from '@/kontia/services/suaArchivos';
import {
  ETIQUETAS_EVIDENCIA_ACUSE,
  esMigracionAcusePendiente,
  listarAcuses,
  listarEvidenciasAcuse,
  listarVinculosAcuse,
  registrarAcuse,
  subirPdfAcuse,
  urlFirmadaAcuse,
  vinculosPorDefecto,
  type AcuseEvidencia,
  type AcuseIdse,
  type ResultadoAcuse,
  type TipoEvidenciaAcuse,
  type VinculoAcuseMovimiento,
} from '@/kontia/services/idseAcusesService';
import {
  actualizarDatosDispmagTrabajador,
  actualizarNumeroCredito,
  actualizarNumeroRegistroPatronal,
  cancelarMovimiento,
  crearMovimiento,
  descargarTexto,
  descargarZip,
  descartarArchivo,
  filaSuaDeCredito,
  filaSuaDeMovimiento,
  filaSuaDeTrabajador,
  generarDispmagDeMovimientos,
  guardarMapeoSua,
  listarArchivosGenerados,
  listarCreditosSua,
  listarMapeosSua,
  listarMovimientos,
  listarRegistrosPatronalesSua,
  listarTrabajadoresSua,
  marcarArchivoCargado,
  marcarMovimientosGenerados,
  nombreArchivoDispmagDe,
  registrarArchivoGenerado,
  tipoDispmagDeMovimiento,
  tipoSuaDeMovimiento,
  type ArchivoGeneradoSua,
  type CreditoSua,
  type MapeoSuaConfirmado,
  type MovimientoAfiliatorio,
  type RegistroPatronalSua,
  type TipoArchivoGenerado,
  type TipoMovimientoAfiliatorio,
  type TrabajadorSua,
} from '@/kontia/services/suaService';
import { NominaTabs } from '../components/nomina/NominaTabs';

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm';
const btnPrimario = 'rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50';
const btnSecundario = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50';
const thCls = 'border-b border-slate-200 px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const tdCls = 'border-b border-slate-100 px-2 py-1.5 text-sm';

const ETIQUETA_MOVIMIENTO: Record<TipoMovimientoAfiliatorio, string> = {
  alta: 'Alta',
  baja: 'Baja',
  reingreso: 'Reingreso',
  modificacion: 'Modificación de salario',
  ausentismo: 'Ausentismo',
  incapacidad: 'Incapacidad',
};

const ETIQUETA_TIPO_DISPMAG: Record<TipoMovimientoDispmag, string> = {
  '08': 'Alta / Reingreso',
  '02': 'Baja',
  '07': 'Modificación de salario',
};

const ETIQUETA_ARCHIVO: Record<TipoArchivoGenerado, string> = {
  dispmag_alta: 'DISPMAG Alta / Reingreso (08)',
  dispmag_baja: 'DISPMAG Baja (02)',
  dispmag_modificacion: 'DISPMAG Modificación (07)',
  sua_aseg: 'Aseg.txt',
  sua_afil: 'Afil.txt',
  sua_movt: 'Movt.txt',
  sua_cred: 'Cred.txt',
  sua_incap: 'Incap.txt',
};

const ESTADO_CLASE: Record<string, string> = {
  pendiente: 'bg-slate-100 text-slate-700',
  generado: 'bg-emerald-100 text-emerald-800',
  cancelado: 'bg-red-100 text-red-800',
  operado: 'bg-emerald-100 text-emerald-800',
  rechazado: 'bg-red-100 text-red-800',
  parcial: 'bg-amber-100 text-amber-800',
  confirmado_cargado: 'bg-emerald-100 text-emerald-800',
  descartado: 'bg-slate-100 text-slate-500',
};

const ETIQUETA_ESTADO_MOVIMIENTO: Record<MovimientoAfiliatorio['estado'], string> = {
  pendiente: 'Pendiente',
  generado: 'Generado',
  cancelado: 'Cancelado',
  operado: 'Operado',
  rechazado: 'Rechazado',
};

const ETIQUETA_RESULTADO_ACUSE: Record<ResultadoAcuse, string> = {
  operado: 'Operado',
  rechazado: 'Rechazado',
  parcial: 'Parcial',
};

const hoy = (): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function SuaPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;

  const [entidades, setEntidades] = useState<Array<{ id: string; rfc: string }>>([]);
  const [legalEntityId, setLegalEntityId] = useState('');
  const [registros, setRegistros] = useState<RegistroPatronalSua[]>([]);
  const [trabajadores, setTrabajadores] = useState<TrabajadorSua[]>([]);
  const [movimientos, setMovimientos] = useState<MovimientoAfiliatorio[]>([]);
  const [creditos, setCreditos] = useState<CreditoSua[]>([]);
  const [archivos, setArchivos] = useState<ArchivoGeneradoSua[]>([]);
  const [acuses, setAcuses] = useState<AcuseIdse[]>([]);
  const [vinculosPorAcuse, setVinculosPorAcuse] = useState<Record<string, VinculoAcuseMovimiento[]>>({});
  const [evidenciasPorAcuse, setEvidenciasPorAcuse] = useState<Record<string, AcuseEvidencia[]>>({});
  const [acusesNoDisponibles, setAcusesNoDisponibles] = useState(false);
  const [mapeos, setMapeos] = useState<MapeoSuaConfirmado[]>([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [generando, setGenerando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // Registro patronal (número para DISPMAG)
  const [numeroRp, setNumeroRp] = useState('');

  // Formulario de movimiento
  const [movTrabajadorId, setMovTrabajadorId] = useState('');
  const [movTipo, setMovTipo] = useState<TipoMovimientoAfiliatorio>('alta');
  const [movFecha, setMovFecha] = useState(hoy());
  const [movFechaFin, setMovFechaFin] = useState('');
  const [movSbc, setMovSbc] = useState('');
  const [movDias, setMovDias] = useState('');
  const [movFolio, setMovFolio] = useState('');
  const [movCausa, setMovCausa] = useState('');
  const [movObs, setMovObs] = useState('');

  // Edición de datos DISPMAG del trabajador
  const [editTrabajador, setEditTrabajador] = useState<TrabajadorSua | null>(null);
  const [editApPaterno, setEditApPaterno] = useState('');
  const [editApMaterno, setEditApMaterno] = useState('');
  const [editNombres, setEditNombres] = useState('');
  const [editUmf, setEditUmf] = useState('');
  const [editClave, setEditClave] = useState('');
  const [editTipoTrab, setEditTipoTrab] = useState('1');
  const [editTipoSal, setEditTipoSal] = useState('0');
  const [editJornada, setEditJornada] = useState('0');

  // Número de crédito INFONAVIT (para Cred.txt)
  const [creditoEditId, setCreditoEditId] = useState('');
  const [creditoNumero, setCreditoNumero] = useState('');

  // Período para Movt/Incap y mapeos SUA en edición
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');

  // Registro manual del acuse IDSE (0162)
  const [acuseArchivoId, setAcuseArchivoId] = useState('');
  const [acuseFolio, setAcuseFolio] = useState('');
  const [acuseFecha, setAcuseFecha] = useState(() => new Date().toISOString().slice(0, 16));
  const [acuseResultado, setAcuseResultado] = useState<ResultadoAcuse>('operado');
  const [acuseNotas, setAcuseNotas] = useState('');
  const [acuseVinculos, setAcuseVinculos] = useState<
    Record<string, { incluido: boolean; resultado: 'operado' | 'rechazado'; motivo: string }>
  >({});
  const [acusePdf, setAcusePdf] = useState<File | null>(null);
  // El input de archivo no lo controla React: la key lo limpia al registrar.
  const [acusePdfKey, setAcusePdfKey] = useState(0);
  const [acusePdfKind, setAcusePdfKind] = useState<TipoEvidenciaAcuse>('acuse_recibo');

  // Filtros del historial de acuses (por registro patronal y período)
  const [filtroRp, setFiltroRp] = useState('');
  const [filtroDesde, setFiltroDesde] = useState('');
  const [filtroHasta, setFiltroHasta] = useState('');
  const [mapeosEdicion, setMapeosEdicion] = useState<Record<string, CampoMapeoSua[]>>({});
  const [notasMapeo, setNotasMapeo] = useState<Record<string, string>>({});

  const registro = useMemo(
    () => registros.find((r) => r.legalEntityId === legalEntityId) ?? null,
    [registros, legalEntityId],
  );
  const trabajadoresPorId = useMemo(
    () => new Map(trabajadores.map((t) => [t.id, t])),
    [trabajadores],
  );
  const mapeoDe = useCallback(
    (archivo: ArchivoSua): CampoMapeoSua[] =>
      mapeosEdicion[archivo] ?? mapeos.find((m) => m.archivo === archivo)?.campos ?? [],
    [mapeosEdicion, mapeos],
  );

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const listaEntidades = entities.map((e) => ({ id: e.id, rfc: e.rfc }));
      setEntidades(listaEntidades);
      const entidadActiva = legalEntityId || listaEntidades.find((e) => e.id === activa)?.id || listaEntidades[0]?.id || '';
      if (!legalEntityId && entidadActiva) setLegalEntityId(entidadActiva);
      const [regs, maps] = await Promise.all([
        listarRegistrosPatronalesSua(orgId),
        listarMapeosSua(orgId),
      ]);
      setRegistros(regs);
      setMapeos(maps);
      setMapeosEdicion({});
      setNotasMapeo(Object.fromEntries(maps.map((m) => [m.archivo, m.notas ?? ''])));
      if (entidadActiva) {
        const [trabs, movs, creds, archs] = await Promise.all([
          listarTrabajadoresSua(orgId, entidadActiva),
          listarMovimientos(orgId, entidadActiva),
          listarCreditosSua(orgId, entidadActiva),
          listarArchivosGenerados(orgId, entidadActiva),
        ]);
        setTrabajadores(trabs);
        setMovimientos(movs);
        setCreditos(creds);
        setArchivos(archs);
        // Acuses: si la migración 0162 no está aplicada, la pantalla sigue
        // funcionando sin el registro de acuses (aviso en su sección).
        setAcusesNoDisponibles(false);
        try {
          const acs = await listarAcuses({ organizationId: orgId, legalEntityId: entidadActiva });
          setAcuses(acs);
          const vinc = await Promise.all(acs.map((a) => listarVinculosAcuse(a.id)));
          setVinculosPorAcuse(Object.fromEntries(acs.map((a, i) => [a.id, vinc[i]])));
          const evs = await Promise.all(acs.map((a) => listarEvidenciasAcuse(a.id)));
          setEvidenciasPorAcuse(Object.fromEntries(acs.map((a, i) => [a.id, evs[i]])));
        } catch (e) {
          if (esMigracionAcusePendiente(e)) {
            setAcuses([]);
            setAcusesNoDisponibles(true);
          } else {
            throw e;
          }
        }
        const reg = regs.find((r) => r.legalEntityId === entidadActiva);
        setNumeroRp(reg?.numeroRegistroPatronal ?? '');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const conError = <T extends unknown[]>(fn: (...args: T) => Promise<void>) =>
    async (...args: T) => {
      setError(null);
      setAviso(null);
      try {
        await fn(...args);
      } catch (e) {
        setError((e as Error).message);
      }
    };

  const pendientesDispmag = (tipo: TipoMovimientoDispmag): MovimientoAfiliatorio[] =>
    movimientos.filter((m) => m.estado === 'pendiente' && tipoDispmagDeMovimiento(m.tipo) === tipo);

  const guardarNumeroRp = conError(async () => {
    if (!registro) throw new Error('No hay registro patronal para esta entidad: créalo primero en IMSS e INFONAVIT.');
    setGuardando(true);
    try {
      await actualizarNumeroRegistroPatronal(registro.id, numeroRp);
      setAviso(`Número de registro patronal guardado: ${numeroRp.trim().toUpperCase()}.`);
      await cargar();
    } finally {
      setGuardando(false);
    }
  });

  const crearMovimientoForm = conError(async () => {
    if (!orgId || !legalEntityId) throw new Error('Selecciona una entidad.');
    if (!movTrabajadorId) throw new Error('Selecciona un trabajador.');
    setGuardando(true);
    try {
      await crearMovimiento({
        organizationId: orgId,
        legalEntityId,
        trabajadorId: movTrabajadorId,
        registroPatronalId: registro?.id ?? null,
        tipo: movTipo,
        fechaMovimiento: movFecha,
        fechaFin: movFechaFin || null,
        sbc: movSbc ? Number(movSbc) : null,
        dias: movDias ? Number(movDias) : null,
        folioIncapacidad: movFolio || null,
        causaBaja: movCausa || null,
        observaciones: movObs || null,
      });
      setAviso(`Movimiento «${ETIQUETA_MOVIMIENTO[movTipo]}» creado en estado pendiente (todavía no está en ningún archivo).`);
      setMovSbc('');
      setMovDias('');
      setMovFolio('');
      setMovCausa('');
      setMovObs('');
      setMovFechaFin('');
      await cargar();
    } finally {
      setGuardando(false);
    }
  });

  const cancelarMovimientoForm = conError(async (id: string) => {
    await cancelarMovimiento(id);
    setAviso('Movimiento cancelado: ya no se incluirá en ningún archivo.');
    await cargar();
  });

  const abrirEdicionTrabajador = (t: TrabajadorSua) => {
    setEditTrabajador(t);
    setEditApPaterno(t.apellidoPaterno ?? '');
    setEditApMaterno(t.apellidoMaterno ?? '');
    setEditNombres(t.nombres ?? '');
    setEditUmf(t.umf ?? '');
    setEditClave(t.claveTrabajador ?? '');
    setEditTipoTrab(t.tipoTrabajador);
    setEditTipoSal(t.tipoSalario);
    setEditJornada(t.tipoJornada);
  };

  const guardarEdicionTrabajador = conError(async () => {
    if (!editTrabajador) return;
    setGuardando(true);
    try {
      await actualizarDatosDispmagTrabajador(editTrabajador.id, {
        apellidoPaterno: editApPaterno,
        apellidoMaterno: editApMaterno,
        nombres: editNombres,
        umf: editUmf,
        claveTrabajador: editClave,
        tipoTrabajador: editTipoTrab,
        tipoSalario: editTipoSal,
        tipoJornada: editJornada,
      });
      setAviso(`Datos DISPMAG de ${editTrabajador.nombre} guardados.`);
      setEditTrabajador(null);
      await cargar();
    } finally {
      setGuardando(false);
    }
  });

  const guardarNumeroCredito = conError(async () => {
    if (!creditoEditId) throw new Error('Selecciona un crédito.');
    setGuardando(true);
    try {
      await actualizarNumeroCredito(creditoEditId, creditoNumero);
      setAviso('Número de crédito guardado.');
      setCreditoEditId('');
      setCreditoNumero('');
      await cargar();
    } finally {
      setGuardando(false);
    }
  });

  // -------------------------------------------------------------------------
  // Generación DISPMAG
  // -------------------------------------------------------------------------

  const generarDispmag = conError(async (tipo: TipoMovimientoDispmag) => {
    if (!orgId || !legalEntityId) throw new Error('Selecciona una entidad.');
    if (!registro?.numeroRegistroPatronal) {
      throw new Error('Falta el número de registro patronal: captúralo arriba antes de generar el DISPMAG.');
    }
    const pendientes = pendientesDispmag(tipo);
    if (pendientes.length === 0) throw new Error('No hay movimientos pendientes de este tipo.');
    setGenerando(`dispmag_${tipo}`);
    try {
      const { contenido, advertencias } = generarDispmagDeMovimientos(
        tipo,
        pendientes,
        trabajadoresPorId,
        registro.numeroRegistroPatronal,
      );
      const nombre = nombreArchivoDispmagDe(tipo, registro.numeroRegistroPatronal);
      descargarTexto(nombre, contenido);
      const tipoArchivo: TipoArchivoGenerado =
        tipo === '08' ? 'dispmag_alta' : tipo === '02' ? 'dispmag_baja' : 'dispmag_modificacion';
      const periodo = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
      const archivo = await registrarArchivoGenerado({
        organizationId: orgId,
        legalEntityId,
        registroPatronalId: registro.id,
        tipoArchivo,
        nombreArchivo: nombre,
        contenido,
        periodo,
        movimientosIncluidos: pendientes.length,
        advertencias: [ADVERTENCIA_SUMARIA_DISPMAG, ...advertencias],
      });
      await marcarMovimientosGenerados(pendientes.map((m) => m.id), archivo.id);
      setAviso(
        `Archivo ${nombre} generado con ${pendientes.length} registro(s) y registrado con hash SHA-256. ` +
          'Recuerda: la línea sumaria NO se incluye — valídala/complétala con un archivo real aceptado por IDSE antes de cargar el archivo.',
      );
      await cargar();
    } finally {
      setGenerando(null);
    }
  });

  // -------------------------------------------------------------------------
  // Generación SUA (con mapeo confirmado)
  // -------------------------------------------------------------------------

  const filasSuaDe = (archivo: ArchivoSua): Array<Record<string, string | number | null | undefined>> => {
    if (archivo === 'aseg' || archivo === 'afil') {
      return trabajadores.filter((t) => t.activo).map((t) => filaSuaDeTrabajador(t));
    }
    if (archivo === 'movt') {
      const enPeriodo = movimientos.filter(
        (m) =>
          (m.estado === 'pendiente' || m.estado === 'generado') &&
          tipoSuaDeMovimiento(m.tipo) !== null &&
          (!desde || m.fechaMovimiento >= desde) &&
          (!hasta || m.fechaMovimiento <= hasta),
      );
      return enPeriodo.flatMap((m) => {
        const t = trabajadoresPorId.get(m.trabajadorId);
        return t ? [filaSuaDeMovimiento(m, t)] : [];
      });
    }
    if (archivo === 'cred') {
      return creditos
        .filter((c) => c.activo && c.numeroCredito)
        .flatMap((c) => {
          const t = trabajadoresPorId.get(c.trabajadorId);
          return t ? [filaSuaDeCredito(c, t)] : [];
        });
    }
    // incap
    const enPeriodo = movimientos.filter(
      (m) =>
        (m.estado === 'pendiente' || m.estado === 'generado') &&
        m.tipo === 'incapacidad' &&
        (!desde || m.fechaMovimiento >= desde) &&
        (!hasta || m.fechaMovimiento <= hasta),
    );
    return enPeriodo.flatMap((m) => {
      const t = trabajadoresPorId.get(m.trabajadorId);
      return t ? [filaSuaDeMovimiento(m, t)] : [];
    });
  };

  const generarSua = conError(async (archivo: ArchivoSua) => {
    if (!orgId || !legalEntityId) throw new Error('Selecciona una entidad.');
    const info = infoArchivoSua(archivo);
    const campos = mapeoDe(archivo);
    const validacion = validarMapeoSua(archivo, campos);
    if (validacion.errores.length > 0) {
      throw new Error(`El mapeo de ${info.nombre} tiene errores: ${validacion.errores[0]}`);
    }
    if (campos.length === 0) {
      throw new Error(`Confirma primero el mapeo de ${info.nombre} contra el SUA 3.7.1 del despacho.`);
    }
    const filas = filasSuaDe(archivo);
    if (filas.length === 0) {
      throw new Error(`No hay filas para ${info.nombre} (revisa el período y que los datos estén completos).`);
    }
    setGenerando(`sua_${archivo}`);
    try {
      const contenido = generarContenidoSua(campos, filas);
      const nombre = nombreArchivoSua(archivo);
      descargarTexto(nombre, contenido);
      await registrarArchivoGenerado({
        organizationId: orgId,
        legalEntityId,
        registroPatronalId: registro?.id ?? null,
        tipoArchivo: `sua_${archivo}` as TipoArchivoGenerado,
        nombreArchivo: nombre,
        contenido,
        periodo: desde || hasta ? `${desde || '…'} a ${hasta || '…'}` : null,
        movimientosIncluidos: filas.length,
        advertencias: validacion.advertencias,
      });
      setAviso(
        `Archivo ${nombre} generado con ${filas.length} fila(s) y registrado con hash SHA-256. ` +
          'Layout BETA: verifica en el SUA que lo acepte antes de usarlo para pagar.',
      );
      await cargar();
    } finally {
      setGenerando(null);
    }
  });

  const guardarMapeoForm = conError(async (archivo: ArchivoSua) => {
    if (!orgId) throw new Error('Selecciona una entidad.');
    setGuardando(true);
    try {
      await guardarMapeoSua(orgId, archivo, mapeoDe(archivo), notasMapeo[archivo] ?? null);
      setAviso(`Mapeo de ${infoArchivoSua(archivo).nombre} confirmado y guardado.`);
      await cargar();
    } finally {
      setGuardando(false);
    }
  });

  const agregarCampoMapeo = (archivo: ArchivoSua) => {
    const campos = mapeoDe(archivo);
    const fin = campos.reduce((max, c) => Math.max(max, c.inicio + c.longitud - 1), 0);
    setMapeosEdicion((prev) => ({
      ...prev,
      [archivo]: [...campos, { fuente: 'vacio', inicio: fin + 1, longitud: 1 }],
    }));
  };

  const actualizarCampoMapeo = (archivo: ArchivoSua, idx: number, parche: Partial<CampoMapeoSua>) => {
    const campos = mapeoDe(archivo).map((c, i) => (i === idx ? { ...c, ...parche } : c));
    setMapeosEdicion((prev) => ({ ...prev, [archivo]: campos }));
  };

  const quitarCampoMapeo = (archivo: ArchivoSua, idx: number) => {
    const campos = mapeoDe(archivo).filter((_, i) => i !== idx);
    setMapeosEdicion((prev) => ({ ...prev, [archivo]: campos }));
  };

  // -------------------------------------------------------------------------
  // ZIP con todo + estado de archivos generados
  // -------------------------------------------------------------------------

  const generarZip = conError(async () => {
    if (!orgId || !legalEntityId) throw new Error('Selecciona una entidad.');
    if (!registro?.numeroRegistroPatronal) {
      throw new Error('Falta el número de registro patronal: captúralo arriba antes de generar el paquete.');
    }
    setGenerando('zip');
    try {
      const paraZip: Array<{ nombre: string; contenido: string }> = [];
      const paraRegistrar: Array<{
        tipoArchivo: TipoArchivoGenerado;
        nombreArchivo: string;
        contenido: string;
        movimientosIncluidos: number;
        advertencias: string[];
        movimientoIds: string[];
      }> = [];
      for (const tipo of ['08', '02', '07'] as TipoMovimientoDispmag[]) {
        const pendientes = pendientesDispmag(tipo);
        if (pendientes.length === 0) continue;
        const { contenido, advertencias } = generarDispmagDeMovimientos(
          tipo,
          pendientes,
          trabajadoresPorId,
          registro.numeroRegistroPatronal,
        );
        const nombre = nombreArchivoDispmagDe(tipo, registro.numeroRegistroPatronal);
        paraZip.push({ nombre, contenido });
        paraRegistrar.push({
          tipoArchivo: tipo === '08' ? 'dispmag_alta' : tipo === '02' ? 'dispmag_baja' : 'dispmag_modificacion',
          nombreArchivo: nombre,
          contenido,
          movimientosIncluidos: pendientes.length,
          advertencias: [ADVERTENCIA_SUMARIA_DISPMAG, ...advertencias],
          movimientoIds: pendientes.map((m) => m.id),
        });
      }
      for (const info of ARCHIVOS_SUA) {
        const campos = mapeoDe(info.archivo);
        if (campos.length === 0) continue;
        const validacion = validarMapeoSua(info.archivo, campos);
        if (validacion.errores.length > 0) continue;
        const filas = filasSuaDe(info.archivo);
        if (filas.length === 0) continue;
        const contenido = generarContenidoSua(campos, filas);
        const nombre = nombreArchivoSua(info.archivo);
        paraZip.push({ nombre, contenido });
        paraRegistrar.push({
          tipoArchivo: `sua_${info.archivo}` as TipoArchivoGenerado,
          nombreArchivo: nombre,
          contenido,
          movimientosIncluidos: filas.length,
          advertencias: validacion.advertencias,
          movimientoIds: [],
        });
      }
      if (paraZip.length === 0) {
        throw new Error('No hay nada que empaquetar: ni movimientos DISPMAG pendientes ni archivos SUA con mapeo confirmado y filas.');
      }
      const nombreZip = `sua-idse-${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}.zip`;
      descargarZip(nombreZip, paraZip);
      const periodo = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
      for (const r of paraRegistrar) {
        const archivo = await registrarArchivoGenerado({
          organizationId: orgId,
          legalEntityId,
          registroPatronalId: registro.id,
          tipoArchivo: r.tipoArchivo,
          nombreArchivo: r.nombreArchivo,
          contenido: r.contenido,
          periodo,
          movimientosIncluidos: r.movimientosIncluidos,
          advertencias: r.advertencias,
        });
        if (r.movimientoIds.length > 0) await marcarMovimientosGenerados(r.movimientoIds, archivo.id);
      }
      setAviso(`Paquete ${nombreZip} generado con ${paraZip.length} archivo(s) y registrado con hash SHA-256.`);
      await cargar();
    } finally {
      setGenerando(null);
    }
  });

  const marcarCargado = conError(async (id: string) => {
    await marcarArchivoCargado(id);
    setAviso('Archivo marcado como cargado en IDSE/SUA (confirmación manual del despacho).');
    await cargar();
  });

  const descartar = conError(async (id: string) => {
    await descartarArchivo(id);
    setAviso('Archivo descartado (queda en el historial, no se borra).');
    await cargar();
  });

  // -------------------------------------------------------------------------
  // Registro manual del acuse IDSE (0162)
  // -------------------------------------------------------------------------

  /**
   * Movimientos que un acuse puede cubrir. DISPMAG: los que trae el archivo
   * (archivo_generado_id). SUA: el vínculo es explícito — la generación SUA
   * no consume movimientos, así que se ofrecen los pendientes/generados del
   * tipo que va en ese archivo y el despacho elige a mano. Aseg/Afil/Cred
   * no tienen movimientos: su acuse se registra sólo a nivel de archivo.
   */
  const candidatosAcuse = (archivoId: string): MovimientoAfiliatorio[] => {
    const a = archivos.find((x) => x.id === archivoId);
    if (!a) return [];
    const vigentes = (m: MovimientoAfiliatorio) => m.estado === 'pendiente' || m.estado === 'generado';
    if (a.tipoArchivo.startsWith('dispmag_')) {
      return movimientos.filter((m) => m.archivoGeneradoId === archivoId && vigentes(m));
    }
    if (a.tipoArchivo === 'sua_movt') {
      return movimientos.filter((m) => vigentes(m) && tipoSuaDeMovimiento(m.tipo) !== null);
    }
    if (a.tipoArchivo === 'sua_incap') {
      return movimientos.filter((m) => vigentes(m) && m.tipo === 'incapacidad');
    }
    return [];
  };

  const elegirArchivoAcuse = (archivoId: string, resultado: ResultadoAcuse = acuseResultado) => {
    setAcuseArchivoId(archivoId);
    const candidatos = candidatosAcuse(archivoId);
    const omision = vinculosPorDefecto(
      candidatos.map((m) => m.id),
      resultado,
    );
    setAcuseVinculos(
      Object.fromEntries(omision.map((v) => [v.movimientoId, { incluido: true, resultado: v.resultado, motivo: '' }])),
    );
  };

  const cambiarResultadoAcuse = (resultado: ResultadoAcuse) => {
    setAcuseResultado(resultado);
    const omision: 'operado' | 'rechazado' = resultado === 'rechazado' ? 'rechazado' : 'operado';
    setAcuseVinculos((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, v]) => [
          id,
          resultado === 'parcial' ? v : { ...v, resultado: omision },
        ]),
      ),
    );
  };

  const registrarAcuseForm = conError(async () => {
    if (!orgId || !legalEntityId) throw new Error('Selecciona una entidad.');
    if (!acuseFecha) throw new Error('La fecha y hora de presentación es obligatoria.');
    const archivo = archivos.find((a) => a.id === acuseArchivoId);
    if (!archivo) throw new Error('Selecciona el archivo generado que se presentó en IDSE.');
    const seleccionados = Object.entries(acuseVinculos)
      .filter(([, v]) => v.incluido)
      .map(([movimientoId, v]) => ({
        movimientoId,
        resultado: v.resultado,
        motivo: v.motivo.trim() ? v.motivo.trim() : null,
      }));
    const { acuse, auditoriaError } = await registrarAcuse({
      organizationId: orgId,
      legalEntityId,
      registroPatronalId: archivo.registroPatronalId,
      archivoGeneradoId: archivo.id,
      folioLote: acuseFolio,
      fechaPresentacion: new Date(acuseFecha).toISOString(),
      resultado: acuseResultado,
      notas: acuseNotas || null,
      vinculos: seleccionados,
    });
    let avisoPdf = '';
    if (acusePdf) {
      await subirPdfAcuse({ acuseId: acuse.id, kind: acusePdfKind, archivo: acusePdf });
      avisoPdf = ' PDF del acuse guardado con SHA-256.';
    }
    const operados = seleccionados.filter((v) => v.resultado === 'operado').length;
    const rechazados = seleccionados.filter((v) => v.resultado === 'rechazado').length;
    setAviso(
      `Acuse registrado: folio ${acuse.folioLote}, resultado ${ETIQUETA_RESULTADO_ACUSE[acuseResultado]} ` +
        `(${operados} movimiento(s) operado(s), ${rechazados} rechazado(s)).${avisoPdf}` +
        (auditoriaError ? ` Advertencia: la auditoría no se escribió (${auditoriaError}).` : ''),
    );
    setAcuseFolio('');
    setAcuseNotas('');
    setAcusePdf(null);
    setAcusePdfKey((k) => k + 1);
    setAcuseVinculos({});
    await cargar();
  });

  const abrirPdfAcuse = conError(async (evidencia: AcuseEvidencia) => {
    const url = await urlFirmadaAcuse(evidencia);
    window.open(url, '_blank', 'noopener,noreferrer');
  });

  const acusesFiltrados = acuses.filter(
    (a) =>
      (!filtroRp || a.registroPatronalId === filtroRp) &&
      (!filtroDesde || a.fechaPresentacion.slice(0, 10) >= filtroDesde) &&
      (!filtroHasta || a.fechaPresentacion.slice(0, 10) <= filtroHasta),
  );

  const pendientes08 = pendientesDispmag('08');
  const pendientes02 = pendientesDispmag('02');
  const pendientes07 = pendientesDispmag('07');
  const creditosSinNumero = creditos.filter((c) => c.activo && !c.numeroCredito);
  const candidatosAcuseSeleccionado = acuseArchivoId ? candidatosAcuse(acuseArchivoId) : [];

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold">SUA e IDSE</h1>
        <p className="text-sm text-slate-600">
          Archivos para cargar a mano en IDSE (DISPMAG) y en el SUA 3.7.1. KONTIA no presenta nada al IMSS
          ni a ninguna autoridad y no autentica con e.firma ni con certificado: los archivos se descargan y
          se cargan manualmente. Cuando el IDSE devuelve el acuse, se registra a mano abajo con su folio,
          fecha de presentación, resultado y PDF. Desde el 14/10/2026 la e.firma del SAT es el único
          certificado válido para movimientos en IDSE.
        </p>
        <div className="mt-4">
          <NominaTabs />
        </div>
      </header>

      <aside className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900" role="note">
        <strong>Antes de cargar cualquier archivo, lee esto.</strong>
        <ul className="mt-1 list-disc pl-5">
          <li>
            <strong>DISPMAG sin línea sumaria.</strong> {ADVERTENCIA_SUMARIA_DISPMAG}
          </li>
          <li>
            <strong>Catálogos no oficiales.</strong> {ADVERTENCIA_CATALOGOS_DISPMAG}
          </li>
          <li>
            <strong>SUA BETA.</strong> Ningún layout posicional SUA está verificado contra una fuente oficial
            pública: cada archivo exige un mapeo confirmado contra el SUA 3.7.1 del despacho (Utilerías →
            Exportar Datos a TXT). La verificación definitiva es que el SUA acepte el archivo.
          </li>
        </ul>
      </aside>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
          {error}
        </p>
      )}
      {aviso && (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
          {aviso}
        </p>
      )}

      <section className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
        <label className="w-48 text-xs font-medium text-slate-600">
          Entidad (RFC)
          <select className={inputCls} value={legalEntityId} onChange={(e) => setLegalEntityId(e.target.value)}>
            {entidades.map((e) => (
              <option key={e.id} value={e.id}>
                {e.rfc}
              </option>
            ))}
          </select>
        </label>
        <label className="w-56 text-xs font-medium text-slate-600">
          Número de registro patronal (DISPMAG, pos. 1–11)
          <input
            className={inputCls}
            value={numeroRp}
            maxLength={11}
            placeholder="Ej. Y6012345678"
            onChange={(e) => setNumeroRp(e.target.value)}
          />
        </label>
        <button className={btnPrimario} onClick={() => void guardarNumeroRp()} disabled={guardando || !registro}>
          {guardando ? 'Guardando…' : 'Guardar registro patronal'}
        </button>
        {!registro && (
          <p className="text-sm text-amber-800">
            Esta entidad aún no tiene registro patronal: créalo primero en «IMSS e INFONAVIT».
          </p>
        )}
      </section>

      {cargando ? (
        <p className="text-sm text-slate-600">Cargando…</p>
      ) : (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">Trabajadores — datos DISPMAG</h2>
            <p className="mt-1 text-sm text-slate-600">
              El DISPMAG pide apellidos y nombre(s) por separado, UMF y clave del trabajador. Complétalos aquí;
              el SBC y los tipos se leen del trabajador (el SBC del movimiento manda al generar).
            </p>
            {trabajadores.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">
                No hay trabajadores en esta entidad. Da de alta trabajadores en «IMSS e INFONAVIT».
              </p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Trabajador</th>
                      <th className={thCls}>NSS</th>
                      <th className={thCls}>SBC</th>
                      <th className={thCls}>Datos DISPMAG</th>
                      <th className={thCls}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {trabajadores.map((t) => {
                      const faltantes: string[] = [];
                      if (!t.apellidoPaterno || !t.nombres) faltantes.push('apellidos/nombre(s)');
                      if (!t.curp) faltantes.push('CURP');
                      if (!t.umf) faltantes.push('UMF');
                      if (!t.claveTrabajador) faltantes.push('clave');
                      return (
                        <tr key={t.id}>
                          <td className={tdCls}>{t.nombre}</td>
                          <td className={tdCls}>{t.nss}</td>
                          <td className={tdCls}>${t.sbc.toFixed(2)}</td>
                          <td className={tdCls}>
                            {faltantes.length === 0 ? (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                                Completo
                              </span>
                            ) : (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                                Falta: {faltantes.join(', ')}
                              </span>
                            )}
                          </td>
                          <td className={tdCls}>
                            <button className={btnSecundario} onClick={() => abrirEdicionTrabajador(t)}>
                              {faltantes.length === 0 ? 'Editar' : 'Completar'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {editTrabajador && (
            <section className="rounded-lg border border-slate-200 bg-white p-3">
              <h2 className="font-medium">Datos DISPMAG — {editTrabajador.nombre}</h2>
              <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-3">
                <label className="text-xs font-medium text-slate-600">
                  Apellido paterno *
                  <input className={inputCls} value={editApPaterno} onChange={(e) => setEditApPaterno(e.target.value)} />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Apellido materno
                  <input className={inputCls} value={editApMaterno} onChange={(e) => setEditApMaterno(e.target.value)} />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Nombre(s) *
                  <input className={inputCls} value={editNombres} onChange={(e) => setEditNombres(e.target.value)} />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  UMF (3 dígitos)
                  <input className={inputCls} value={editUmf} maxLength={3} onChange={(e) => setEditUmf(e.target.value.replace(/\D/g, ''))} />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Clave del trabajador (máx. 10)
                  <input className={inputCls} value={editClave} maxLength={10} onChange={(e) => setEditClave(e.target.value)} />
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Tipo de trabajador
                  <select className={inputCls} value={editTipoTrab} onChange={(e) => setEditTipoTrab(e.target.value)}>
                    {TIPOS_TRABAJADOR.map((c) => (
                      <option key={c.codigo} value={c.codigo}>
                        {c.codigo} — {c.descripcion}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Tipo de salario
                  <select className={inputCls} value={editTipoSal} onChange={(e) => setEditTipoSal(e.target.value)}>
                    {TIPOS_SALARIO.map((c) => (
                      <option key={c.codigo} value={c.codigo}>
                        {c.codigo} — {c.descripcion}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-medium text-slate-600">
                  Jornada
                  <select className={inputCls} value={editJornada} onChange={(e) => setEditJornada(e.target.value)}>
                    {TIPOS_JORNADA.map((c) => (
                      <option key={c.codigo} value={c.codigo}>
                        {c.codigo} — {c.descripcion}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Los catálogos de tipo de trabajador, tipo de salario y jornada son de fuentes secundarias
                (no oficiales): valídalos contra un DISPMAG real aceptado por IDSE.
              </p>
              <div className="mt-2 flex gap-2">
                <button className={btnPrimario} onClick={() => void guardarEdicionTrabajador()} disabled={guardando}>
                  Guardar datos DISPMAG
                </button>
                <button className={btnSecundario} onClick={() => setEditTrabajador(null)}>
                  Cancelar
                </button>
              </div>
            </section>
          )}

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">Movimientos afiliatorios</h2>
            <p className="mt-1 text-sm text-slate-600">
              Registra el movimiento antes de generar el archivo: la pantalla es la revisión previa. Un
              archivo por tipo de movimiento, por registro patronal y por guía. Los movimientos 54/55 son
              sólo para plataformas digitales y no se generan.
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="w-56 text-xs font-medium text-slate-600">
                Trabajador
                <select className={inputCls} value={movTrabajadorId} onChange={(e) => setMovTrabajadorId(e.target.value)}>
                  <option value="">Selecciona…</option>
                  {trabajadores.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.nombre} ({t.nss})
                    </option>
                  ))}
                </select>
              </label>
              <label className="w-44 text-xs font-medium text-slate-600">
                Tipo
                <select
                  className={inputCls}
                  value={movTipo}
                  onChange={(e) => setMovTipo(e.target.value as TipoMovimientoAfiliatorio)}
                >
                  {(Object.keys(ETIQUETA_MOVIMIENTO) as TipoMovimientoAfiliatorio[]).map((k) => (
                    <option key={k} value={k}>
                      {ETIQUETA_MOVIMIENTO[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="w-36 text-xs font-medium text-slate-600">
                Fecha del movimiento
                <input className={inputCls} type="date" value={movFecha} onChange={(e) => setMovFecha(e.target.value)} />
              </label>
              {(movTipo === 'ausentismo' || movTipo === 'incapacidad') && (
                <>
                  <label className="w-36 text-xs font-medium text-slate-600">
                    Fecha fin
                    <input className={inputCls} type="date" value={movFechaFin} onChange={(e) => setMovFechaFin(e.target.value)} />
                  </label>
                  <label className="w-24 text-xs font-medium text-slate-600">
                    Días *
                    <input className={inputCls} type="number" min={0} value={movDias} onChange={(e) => setMovDias(e.target.value)} />
                  </label>
                </>
              )}
              {movTipo === 'incapacidad' && (
                <label className="w-40 text-xs font-medium text-slate-600">
                  Folio de incapacidad
                  <input className={inputCls} value={movFolio} onChange={(e) => setMovFolio(e.target.value)} />
                </label>
              )}
              {(movTipo === 'alta' || movTipo === 'reingreso' || movTipo === 'modificacion') && (
                <label className="w-32 text-xs font-medium text-slate-600">
                  SBC ($) *
                  <input className={inputCls} type="number" min={0} step="0.01" value={movSbc} onChange={(e) => setMovSbc(e.target.value)} />
                </label>
              )}
              {movTipo === 'baja' && (
                <label className="w-48 text-xs font-medium text-slate-600">
                  Causa de baja *
                  <select className={inputCls} value={movCausa} onChange={(e) => setMovCausa(e.target.value)}>
                    <option value="">Selecciona…</option>
                    {CAUSAS_BAJA.map((c) => (
                      <option key={c.codigo} value={c.codigo}>
                        {c.codigo} — {c.descripcion}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="w-56 text-xs font-medium text-slate-600">
                Observaciones
                <input className={inputCls} value={movObs} onChange={(e) => setMovObs(e.target.value)} />
              </label>
              <button className={btnPrimario} onClick={() => void crearMovimientoForm()} disabled={guardando}>
                Registrar movimiento
              </button>
            </div>

            {movimientos.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">No hay movimientos registrados en esta entidad.</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Fecha</th>
                      <th className={thCls}>Trabajador</th>
                      <th className={thCls}>Tipo</th>
                      <th className={thCls}>SBC / Días</th>
                      <th className={thCls}>DISPMAG</th>
                      <th className={thCls}>SUA Movt</th>
                      <th className={thCls}>Estado</th>
                      <th className={thCls}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {movimientos.map((m) => {
                      const t = trabajadoresPorId.get(m.trabajadorId);
                      const tipoD = tipoDispmagDeMovimiento(m.tipo);
                      const tipoS = tipoSuaDeMovimiento(m.tipo);
                      return (
                        <tr key={m.id}>
                          <td className={tdCls}>{m.fechaMovimiento}</td>
                          <td className={tdCls}>{t?.nombre ?? '—'}</td>
                          <td className={tdCls}>{ETIQUETA_MOVIMIENTO[m.tipo]}</td>
                          <td className={tdCls}>
                            {m.sbc !== null ? `$${m.sbc.toFixed(2)}` : m.dias !== null ? `${m.dias} días` : '—'}
                          </td>
                          <td className={tdCls}>{tipoD ?? '—'}</td>
                          <td className={tdCls}>{tipoS ?? '—'}</td>
                          <td className={tdCls}>
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ESTADO_CLASE[m.estado]}`}>
                              {ETIQUETA_ESTADO_MOVIMIENTO[m.estado]}
                            </span>
                            {m.motivoResultado && (
                              <span className="block text-xs text-slate-500" title={m.motivoResultado}>
                                Motivo: {m.motivoResultado}
                              </span>
                            )}
                          </td>
                          <td className={tdCls}>
                            {m.estado === 'pendiente' && (
                              <button className={btnSecundario} onClick={() => void cancelarMovimientoForm(m.id)}>
                                Cancelar
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">DISPMAG (IDSE) — registros de detalle, 168 posiciones</h2>
            <p className="mt-1 text-sm text-slate-600">
              Un archivo por tipo de movimiento y registro patronal. La generación registra el archivo con
              su hash SHA-256 y marca los movimientos como generados. Tipos de movimiento SUA verificados
              en Movt.txt: {TIPOS_MOVIMIENTO_SUA.map((t) => `${t.codigo} ${t.descripcion}`).join(', ')} (el 09
              no está verificado oficialmente y no se genera).
            </p>
            <div className="mt-2 grid gap-2 md:grid-cols-3">
              {(['08', '02', '07'] as TipoMovimientoDispmag[]).map((tipo) => {
                const pendientes = tipo === '08' ? pendientes08 : tipo === '02' ? pendientes02 : pendientes07;
                return (
                  <div key={tipo} className="rounded-lg border border-slate-200 p-3">
                    <h3 className="font-medium">
                      {ETIQUETA_TIPO_DISPMAG[tipo]} ({tipo})
                    </h3>
                    <p className="mt-1 text-sm text-slate-600">
                      {pendientes.length} movimiento(s) pendiente(s).
                    </p>
                    <button
                      className={btnPrimario}
                      disabled={pendientes.length === 0 || !registro?.numeroRegistroPatronal || generando === `dispmag_${tipo}`}
                      onClick={() => void generarDispmag(tipo)}
                    >
                      {generando === `dispmag_${tipo}` ? 'Generando…' : 'Generar DISPMAG'}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">Créditos INFONAVIT — número de crédito (para Cred.txt)</h2>
            <p className="mt-1 text-sm text-slate-600">
              Cred.txt exige el número de crédito de 10 dígitos mayor que 0. Los créditos sin número no se
              incluyen en el archivo.
            </p>
            {creditosSinNumero.length > 0 && (
              <p className="mt-1 text-sm text-amber-800">
                {creditosSinNumero.length} crédito(s) activo(s) sin número de crédito.
              </p>
            )}
            {creditos.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">No hay créditos INFONAVIT en esta entidad.</p>
            ) : (
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <label className="w-64 text-xs font-medium text-slate-600">
                  Crédito
                  <select
                    className={inputCls}
                    value={creditoEditId}
                    onChange={(e) => {
                      setCreditoEditId(e.target.value);
                      const c = creditos.find((x) => x.id === e.target.value);
                      setCreditoNumero(c?.numeroCredito ?? '');
                    }}
                  >
                    <option value="">Selecciona…</option>
                    {creditos.map((c) => {
                      const t = trabajadoresPorId.get(c.trabajadorId);
                      return (
                        <option key={c.id} value={c.id}>
                          {t?.nombre ?? '—'} — {c.modalidad} {c.valor}
                          {c.numeroCredito ? ` — ${c.numeroCredito}` : ' — sin número'}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <label className="w-40 text-xs font-medium text-slate-600">
                  Número de crédito (10 dígitos)
                  <input
                    className={inputCls}
                    value={creditoNumero}
                    maxLength={10}
                    onChange={(e) => setCreditoNumero(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
                <button className={btnPrimario} onClick={() => void guardarNumeroCredito()} disabled={guardando || !creditoEditId}>
                  Guardar número de crédito
                </button>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">SUA 3.7.1 — archivos de importación (BETA)</h2>
            <p className="mt-1 text-sm text-slate-600">
              Orden de importación en el SUA: primero Aseg, luego Afil, Movt, Cred, Incap. Cada archivo
              necesita su mapeo confirmado contra el SUA del despacho; sin mapeo no se genera. Período para
              Movt/Incap:
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="w-36 text-xs font-medium text-slate-600">
                Desde
                <input className={inputCls} type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
              </label>
              <label className="w-36 text-xs font-medium text-slate-600">
                Hasta
                <input className={inputCls} type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} />
              </label>
              <button className={btnSecundario} onClick={() => void generarZip()} disabled={generando === 'zip'}>
                {generando === 'zip' ? 'Generando…' : 'Descargar paquete ZIP (DISPMAG + SUA)'}
              </button>
            </div>

            <div className="mt-3 space-y-3">
              {ARCHIVOS_SUA.map((info) => {
                const campos = mapeoDe(info.archivo);
                const validacion = validarMapeoSua(info.archivo, campos);
                const filas = filasSuaDe(info.archivo);
                return (
                  <div key={info.archivo} className="rounded-lg border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{info.nombre}</h3>
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                        BETA — {info.estado === 'en_conflicto' ? 'longitud en conflicto' : info.longitudVerificada ? 'longitud verificada, posiciones sin verificar' : 'sin verificar'}
                      </span>
                      <span className="text-xs text-slate-500">
                        Longitud declarada: {info.longitudDeclarada} · {filas.length} fila(s) lista(s)
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{info.nota}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Mapeo guardado:{' '}
                      {mapeos.find((m) => m.archivo === info.archivo)
                        ? `confirmado el ${mapeos.find((m) => m.archivo === info.archivo)?.confirmadoEn.slice(0, 10)}`
                        : 'sin confirmar todavía — confírmalo contra el SUA 3.7.1 del despacho (Utilerías → Exportar Datos a TXT).'}
                    </p>

                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full border-collapse">
                        <thead>
                          <tr>
                            <th className={thCls}>Fuente</th>
                            <th className={thCls}>Inicio</th>
                            <th className={thCls}>Longitud</th>
                            <th className={thCls}>Valor fijo</th>
                            <th className={thCls}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {campos.map((c, i) => (
                            <tr key={`${c.fuente}-${i}`}>
                              <td className={tdCls}>
                                <select
                                  className={inputCls}
                                  value={c.fuente}
                                  onChange={(e) => actualizarCampoMapeo(info.archivo, i, { fuente: e.target.value })}
                                >
                                  {FUENTES_SUA.map((f) => (
                                    <option key={f.fuente} value={f.fuente}>
                                      {f.etiqueta}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className={tdCls}>
                                <input
                                  className={inputCls}
                                  type="number"
                                  min={1}
                                  value={c.inicio}
                                  onChange={(e) => actualizarCampoMapeo(info.archivo, i, { inicio: Number(e.target.value) || 1 })}
                                />
                              </td>
                              <td className={tdCls}>
                                <input
                                  className={inputCls}
                                  type="number"
                                  min={1}
                                  value={c.longitud}
                                  onChange={(e) => actualizarCampoMapeo(info.archivo, i, { longitud: Number(e.target.value) || 1 })}
                                />
                              </td>
                              <td className={tdCls}>
                                <input
                                  className={inputCls}
                                  value={c.valorFijo ?? ''}
                                  disabled={c.fuente !== 'fijo'}
                                  placeholder={c.fuente === 'fijo' ? 'Valor fijo' : '—'}
                                  onChange={(e) => actualizarCampoMapeo(info.archivo, i, { valorFijo: e.target.value })}
                                />
                              </td>
                              <td className={tdCls}>
                                <button className={btnSecundario} onClick={() => quitarCampoMapeo(info.archivo, i)}>
                                  Quitar
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button className={btnSecundario} onClick={() => agregarCampoMapeo(info.archivo)}>
                        Agregar campo
                      </button>
                      <button
                        className={btnPrimario}
                        onClick={() => void guardarMapeoForm(info.archivo)}
                        disabled={guardando || validacion.errores.length > 0}
                      >
                        Guardar mapeo confirmado
                      </button>
                      <button
                        className={btnPrimario}
                        onClick={() => void generarSua(info.archivo)}
                        disabled={generando === `sua_${info.archivo}` || campos.length === 0 || validacion.errores.length > 0}
                      >
                        {generando === `sua_${info.archivo}` ? 'Generando…' : `Generar ${info.archivo.toUpperCase()}.txt`}
                      </button>
                    </div>
                    {validacion.errores.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {validacion.errores.map((e, i) => (
                          <li key={i} className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-sm text-red-900">
                            {e}
                          </li>
                        ))}
                      </ul>
                    )}
                    {validacion.advertencias.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {validacion.advertencias.map((a, i) => (
                          <li key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-sm text-amber-900">
                            {a}
                          </li>
                        ))}
                      </ul>
                    )}
                    <label className="mt-2 block text-xs font-medium text-slate-600">
                      Notas del mapeo (de dónde salió: archivo de referencia del SUA, fecha, quién lo confirmó)
                      <input
                        className={inputCls}
                        value={notasMapeo[info.archivo] ?? ''}
                        onChange={(e) => setNotasMapeo((prev) => ({ ...prev, [info.archivo]: e.target.value }))}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">Archivos generados (auditoría)</h2>
            <p className="mt-1 text-sm text-slate-600">
              Cada generación queda registrada con su hash SHA-256. «Marcar cargado» es la confirmación
              manual del despacho de que el archivo ya se cargó en IDSE/SUA; KONTIA no lo comprueba.
            </p>
            {archivos.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">Todavía no se ha generado ningún archivo.</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={thCls}>Archivo</th>
                      <th className={thCls}>Tipo</th>
                      <th className={thCls}>Generado</th>
                      <th className={thCls}>SHA-256</th>
                      <th className={thCls}>Filas</th>
                      <th className={thCls}>Estado</th>
                      <th className={thCls}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {archivos.map((a) => (
                      <tr key={a.id}>
                        <td className={tdCls}>{a.nombreArchivo}</td>
                        <td className={tdCls}>{ETIQUETA_ARCHIVO[a.tipoArchivo]}</td>
                        <td className={tdCls}>{a.generadoEn.slice(0, 19).replace('T', ' ')}</td>
                        <td className={tdCls} title={a.contenidoHash}>
                          {a.contenidoHash.slice(0, 12)}…
                        </td>
                        <td className={tdCls}>{a.movimientosIncluidos}</td>
                        <td className={tdCls}>
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ESTADO_CLASE[a.estado]}`}>
                            {a.estado === 'generado' ? 'Generado' : a.estado === 'confirmado_cargado' ? 'Cargado (manual)' : 'Descartado'}
                          </span>
                        </td>
                        <td className={tdCls}>
                          {a.estado !== 'descartado' && (
                            <span className="flex gap-1">
                              <button className={btnSecundario} onClick={() => elegirArchivoAcuse(a.id)}>
                                Registrar acuse
                              </button>
                              {a.estado === 'generado' && (
                                <>
                                  <button className={btnSecundario} onClick={() => void marcarCargado(a.id)}>
                                    Marcar cargado
                                  </button>
                                  <button className={btnSecundario} onClick={() => void descartar(a.id)}>
                                    Descartar
                                  </button>
                                </>
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <h2 className="font-medium">Acuses IDSE — registro manual</h2>
            <p className="mt-1 text-sm text-slate-600">
              El acuse lo registra el despacho a mano con lo que devolvió el IDSE: folio o número de lote,
              fecha y hora de presentación, resultado y el PDF del acuse. KONTIA no infiere ni inventa el
              resultado de un lote: si el acuse dice rechazado, el movimiento queda rechazado y visible,
              con su motivo. Un mismo archivo no se registra dos veces con el mismo folio.
            </p>
            {acusesNoDisponibles ? (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                El registro de acuses aún no está habilitado en esta instalación: contacta a soporte con el código K-0162 para usarlo.
              </p>
            ) : (
              <>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className="w-64 text-xs font-medium text-slate-600">
                    Archivo presentado en IDSE
                    <select
                      className={inputCls}
                      value={acuseArchivoId}
                      onChange={(e) => elegirArchivoAcuse(e.target.value)}
                    >
                      <option value="">Selecciona…</option>
                      {archivos
                        .filter((a) => a.estado !== 'descartado')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.nombreArchivo} ({ETIQUETA_ARCHIVO[a.tipoArchivo]})
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="w-48 text-xs font-medium text-slate-600">
                    Folio o número de lote *
                    <input
                      className={inputCls}
                      value={acuseFolio}
                      maxLength={80}
                      placeholder="Ej. 202611130001"
                      onChange={(e) => setAcuseFolio(e.target.value)}
                    />
                  </label>
                  <label className="w-48 text-xs font-medium text-slate-600">
                    Fecha y hora de presentación *
                    <input
                      className={inputCls}
                      type="datetime-local"
                      value={acuseFecha}
                      onChange={(e) => setAcuseFecha(e.target.value)}
                    />
                  </label>
                  <label className="w-40 text-xs font-medium text-slate-600">
                    Resultado *
                    <select
                      className={inputCls}
                      value={acuseResultado}
                      onChange={(e) => cambiarResultadoAcuse(e.target.value as ResultadoAcuse)}
                    >
                      <option value="operado">Operado</option>
                      <option value="rechazado">Rechazado</option>
                      <option value="parcial">Parcial</option>
                    </select>
                  </label>
                  <label className="w-64 text-xs font-medium text-slate-600">
                    Notas (lo que dice el acuse)
                    <input className={inputCls} value={acuseNotas} onChange={(e) => setAcuseNotas(e.target.value)} />
                  </label>
                </div>

                {acuseArchivoId && (
                  <div className="mt-3">
                    <h3 className="text-sm font-medium">Movimientos cubiertos por este acuse</h3>
                    <p className="mt-1 text-sm text-slate-600">
                      {candidatosAcuseSeleccionado.length === 0
                        ? 'Este archivo no tiene movimientos para vincular: el acuse se registra sólo a nivel de archivo (es el caso de Aseg, Afil y Cred).'
                        : 'Marca los movimientos que cubre el acuse y su resultado individual. En DISPMAG son los del archivo; en SUA los eliges tú, porque la generación SUA no consume movimientos.'}
                    </p>
                    {candidatosAcuseSeleccionado.length > 0 && (
                      <div className="mt-2 overflow-x-auto">
                        <table className="w-full border-collapse">
                          <thead>
                            <tr>
                              <th className={thCls}></th>
                              <th className={thCls}>Trabajador</th>
                              <th className={thCls}>Tipo</th>
                              <th className={thCls}>Fecha</th>
                              <th className={thCls}>Resultado</th>
                              <th className={thCls}>Motivo (si rechazado)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {candidatosAcuseSeleccionado.map((m) => {
                              const t = trabajadoresPorId.get(m.trabajadorId);
                              const v = acuseVinculos[m.id] ?? { incluido: true, resultado: 'operado' as const, motivo: '' };
                              return (
                                <tr key={m.id}>
                                  <td className={tdCls}>
                                    <input
                                      type="checkbox"
                                      checked={v.incluido}
                                      onChange={(e) =>
                                        setAcuseVinculos((prev) => ({
                                          ...prev,
                                          [m.id]: { ...v, incluido: e.target.checked },
                                        }))
                                      }
                                    />
                                  </td>
                                  <td className={tdCls}>{t?.nombre ?? '—'}</td>
                                  <td className={tdCls}>{ETIQUETA_MOVIMIENTO[m.tipo]}</td>
                                  <td className={tdCls}>{m.fechaMovimiento}</td>
                                  <td className={tdCls}>
                                    <select
                                      className={inputCls}
                                      value={v.resultado}
                                      disabled={!v.incluido}
                                      onChange={(e) =>
                                        setAcuseVinculos((prev) => ({
                                          ...prev,
                                          [m.id]: { ...v, resultado: e.target.value as 'operado' | 'rechazado' },
                                        }))
                                      }
                                    >
                                      <option value="operado">Operado</option>
                                      <option value="rechazado">Rechazado</option>
                                    </select>
                                  </td>
                                  <td className={tdCls}>
                                    <input
                                      className={inputCls}
                                      value={v.motivo}
                                      disabled={!v.incluido || v.resultado !== 'rechazado'}
                                      placeholder={v.resultado === 'rechazado' ? 'Motivo del rechazo *' : '—'}
                                      onChange={(e) =>
                                        setAcuseVinculos((prev) => ({
                                          ...prev,
                                          [m.id]: { ...v, motivo: e.target.value },
                                        }))
                                      }
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="w-56 text-xs font-medium text-slate-600">
                    Tipo de documento
                    <select
                      className={inputCls}
                      value={acusePdfKind}
                      onChange={(e) => setAcusePdfKind(e.target.value as TipoEvidenciaAcuse)}
                    >
                      {(Object.keys(ETIQUETAS_EVIDENCIA_ACUSE) as TipoEvidenciaAcuse[]).map((k) => (
                        <option key={k} value={k}>
                          {ETIQUETAS_EVIDENCIA_ACUSE[k]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="w-72 text-xs font-medium text-slate-600">
                    PDF del acuse (máx. 10 MB; opcional, se puede subir después)
                    <input
                      key={acusePdfKey}
                      className={inputCls}
                      type="file"
                      accept="application/pdf,image/png,image/jpeg,image/webp"
                      onChange={(e) => setAcusePdf(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <button
                    className={btnPrimario}
                    onClick={() => void registrarAcuseForm()}
                    disabled={guardando || !acuseArchivoId}
                  >
                    {guardando ? 'Registrando…' : 'Registrar acuse'}
                  </button>
                </div>
              </>
            )}

            <div className="mt-4 border-t border-slate-200 pt-3">
              <h3 className="text-sm font-medium">Historial de acuses</h3>
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <label className="w-56 text-xs font-medium text-slate-600">
                  Registro patronal
                  <select className={inputCls} value={filtroRp} onChange={(e) => setFiltroRp(e.target.value)}>
                    <option value="">Todos</option>
                    {registros.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.numeroRegistroPatronal ?? r.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="w-36 text-xs font-medium text-slate-600">
                  Presentado desde
                  <input className={inputCls} type="date" value={filtroDesde} onChange={(e) => setFiltroDesde(e.target.value)} />
                </label>
                <label className="w-36 text-xs font-medium text-slate-600">
                  Presentado hasta
                  <input className={inputCls} type="date" value={filtroHasta} onChange={(e) => setFiltroHasta(e.target.value)} />
                </label>
                <span className="text-sm text-slate-600">
                  {acusesFiltrados.length} acuse(s) · {acusesFiltrados.filter((a) => a.resultado === 'operado').length} operado(s) ·{' '}
                  {acusesFiltrados.filter((a) => a.resultado === 'parcial').length} parcial(es) ·{' '}
                  {acusesFiltrados.filter((a) => a.resultado === 'rechazado').length} rechazado(s)
                </span>
              </div>
              {acusesFiltrados.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">Todavía no hay acuses registrados en esta entidad.</p>
              ) : (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        <th className={thCls}>Archivo</th>
                        <th className={thCls}>Folio / lote</th>
                        <th className={thCls}>Presentado</th>
                        <th className={thCls}>Resultado</th>
                        <th className={thCls}>Movimientos</th>
                        <th className={thCls}>PDF del acuse</th>
                      </tr>
                    </thead>
                    <tbody>
                      {acusesFiltrados.map((a) => {
                        const archivo = archivos.find((x) => x.id === a.archivoGeneradoId);
                        const vinc = vinculosPorAcuse[a.id] ?? [];
                        const operados = vinc.filter((v) => v.resultado === 'operado').length;
                        const rechazados = vinc.filter((v) => v.resultado === 'rechazado').length;
                        const evs = evidenciasPorAcuse[a.id] ?? [];
                        return (
                          <tr key={a.id}>
                            <td className={tdCls}>{archivo?.nombreArchivo ?? '—'}</td>
                            <td className={tdCls}>{a.folioLote}</td>
                            <td className={tdCls}>{a.fechaPresentacion.slice(0, 16).replace('T', ' ')}</td>
                            <td className={tdCls}>
                              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ESTADO_CLASE[a.resultado] ?? ''}`}>
                                {ETIQUETA_RESULTADO_ACUSE[a.resultado]}
                              </span>
                              {a.notas && (
                                <span className="block text-xs text-slate-500" title={a.notas}>
                                  {a.notas}
                                </span>
                              )}
                            </td>
                            <td className={tdCls}>
                              {vinc.length === 0 ? (
                                'Sólo a nivel de archivo'
                              ) : (
                                <details>
                                  <summary className="cursor-pointer">
                                    {operados} operado(s), {rechazados} rechazado(s)
                                  </summary>
                                  <ul className="mt-1 list-disc pl-5 text-xs">
                                    {vinc.map((v) => {
                                      const t = trabajadoresPorId.get(v.trabajadorId ?? '');
                                      return (
                                        <li key={v.id}>
                                          {t?.nombre ?? '—'} — {v.tipoMovimiento ? ETIQUETA_MOVIMIENTO[v.tipoMovimiento as TipoMovimientoAfiliatorio] : ''}{' '}
                                          {v.fechaMovimiento ?? ''}: {v.resultado === 'operado' ? 'Operado' : 'Rechazado'}
                                          {v.motivo ? ` — ${v.motivo}` : ''}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </details>
                              )}
                            </td>
                            <td className={tdCls}>
                              {evs.length === 0 ? (
                                'Sin PDF'
                              ) : (
                                <span className="flex flex-col gap-1">
                                  {evs.map((ev) => (
                                    <button
                                      key={ev.id}
                                      className={btnSecundario}
                                      title={ev.fileHash}
                                      onClick={() => void abrirPdfAcuse(ev)}
                                    >
                                      Ver {ETIQUETAS_EVIDENCIA_ACUSE[ev.kind]} ({ev.fileHash.slice(0, 8)}…)
                                    </button>
                                  ))}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
