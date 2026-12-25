/**
 * KONTIA — Nómina & Dispersión bancaria
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE ESTA PANTALLA
 *
 * El banco registra la nómina como UN cargo global ($56,692.00). El detalle de a quién se
 * pagó vive en el sistema de nómina. Sin ese detalle el cargo es irreconciliable: no hay
 * CFDI contra el cual cruzarlo.
 *
 * Esta pantalla muestra las dos mitades del problema y las une:
 *
 *   1. Los cargos de nómina del banco, marcando cuáles NO tienen dispersión importada.
 *      Ese listado es el hueco hecho visible: pagos que el banco registró y el sistema
 *      no puede explicar.
 *   2. Las dispersiones importadas (SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC), su total por
 *      trabajador y el resultado de la conciliación: cuadra, difiere o falta el cargo.
 *
 * VISTA PREVIA ANTES DE IMPORTAR
 *
 * El archivo se parsea en el navegador y se muestra el total, las líneas y los errores
 * ANTES de guardar nada. Un layout de pago mal importado dispersa dinero a la cuenta
 * equivocada: no se sube a ciegas.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { NominaTabs } from '../components/nomina/NominaTabs';
import { NominaSuaBatchExport } from '../components/nomina/NominaSuaBatchExport';
import { NominaRecibosExportPanel } from '../components/nomina/NominaRecibosExportPanel';
import { NominaXmlImportPanel } from '../components/nomina/NominaXmlImportPanel';
import { AuditoriaIsrPasoAPasoPanel } from '../components/nomina/AuditoriaIsrPasoAPasoPanel';
import {
  buscarCobertura,
  conciliarDispersion,
  conciliarPendientes,
  cubrirConMovimiento,
  eliminarDispersion,
  importarDispersion,
  importarDispersionDesdeRecibos,
  listarCoberturas,
  listarDispersiones,
  listarLineasDispersion,
  movimientosNomina,
  parsearDispersion,
  type CoberturaDispersion,
  type DispersionListada,
  type LineaDispersion,
  type MovimientoNomina,
} from '@/kontia/services/nominaService';
import { parsearNomina20Campos, fechaAISO, type ReciboNomina } from '@/kontia/services/nomina20Campos';
import {
  ejecutarFlujoConciliacionNomina,
  type ResultadoFlujoConciliacionNomina,
} from '@/kontia/services/nominaConciliacionFlujo';

const dinero = (n: number | null) =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const fechaCorta = (iso: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

const enmascararClabe = (clabe: string) =>
  clabe.length >= 18 ? `${clabe.slice(0, 4)} ·········· ${clabe.slice(-4)}` : clabe;

const COLOR_ESTADO: Record<string, string> = {
  conciliado: 'bg-emerald-500/15 text-emerald-800',
  diferencia: 'bg-amber-500/15 text-amber-800',
  sin_movimiento: 'bg-red-500/15 text-red-300',
  pendiente: 'bg-surface-container-high text-on-surface-variant',
};

const ETIQUETA_ESTADO: Record<string, string> = {
  conciliado: 'conciliado',
  diferencia: 'con diferencia',
  sin_movimiento: 'sin movimiento',
  pendiente: 'pendiente',
};

export function NominaPage() {
  const { activeOrganization, user } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [xmlImportVersion, setXmlImportVersion] = useState(0);

  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [empresaNombre, setEmpresaNombre] = useState<string | null>(null);
  const [empresaRfc, setEmpresaRfc] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [movimientos, setMovimientos] = useState<MovimientoNomina[]>([]);
  const [dispersiones, setDispersiones] = useState<DispersionListada[]>([]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [lineas, setLineas] = useState<LineaDispersion[]>([]);
  const [coberturasVista, setCoberturasVista] = useState<CoberturaDispersion[]>([]);
  const [candidato, setCandidato] = useState<{
    disbursementId: string;
    bank_transaction_id: string;
    fecha: string;
    monto: number;
    descripcion: string;
    motivo: string;
    referencia: string;
  } | null>(null);

  // Importación
  const [contenido, setContenido] = useState<string>('');
  const [nombreArchivo, setNombreArchivo] = useState<string>('');
  const [periodDate, setPeriodDate] = useState<string>('');
  // El mismo input acepta dos cosas: un archivo de dispersión (montos por trabajador) o el
  // export de nómina de 20 campos (una fila por recibo). Se detecta al leer el archivo.
  const [modo, setModo] = useState<'dispersion' | 'nomina' | null>(null);
  const [nomina, setNomina] = useState<{
    recibos: ReciboNomina[];
    porFecha: Map<string, ReciboNomina[]>;
    errores: Array<{ numero: number; motivo: string }>;
  } | null>(null);
  const [vistaPrevia, setVistaPrevia] = useState<{
    total: number;
    lineas: number;
    conceptos: string[];
    formato: string;
    errores: Array<{ numero: number; motivo: string }>;
  } | null>(null);
  const [importando, setImportando] = useState(false);
  const [resumenFlujo, setResumenFlujo] = useState<ResultadoFlujoConciliacionNomina | null>(null);

  const orgId = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const { entities, activa: entidad } = await cargarEmpresasYActiva(orgId);
      setLegalEntityId(entidad);
      const ent = entities.find((e) => e.id === entidad) ?? null;
      setEmpresaNombre(ent?.legal_name ?? null);
      setEmpresaRfc(ent?.rfc ?? null);
      if (!entidad) {
        setMovimientos([]);
        setDispersiones([]);
        return;
      }
      const [movs, disps] = await Promise.all([
        movimientosNomina(entidad),
        listarDispersiones(entidad),
      ]);
      setMovimientos(movs);
      setDispersiones(disps);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const leerArchivo = async (file: File) => {
    setError(null);
    setAviso(null);
    setContenido('');
    setVistaPrevia(null);
    setNomina(null);
    setModo(null);
    const texto = await file.text();
    setNombreArchivo(file.name);

    // Detección por ENCABEZADOS del export de nómina: «UUID» + «Fecha Pago» + «Total».
    // Si no los tiene, se trata como archivo de dispersión.
    const primeraLinea = texto
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .find((l) => l.trim() !== '') ?? '';
    const normalizada = primeraLinea
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    const esNomina =
      normalizada.includes('uuid') &&
      normalizada.includes('fechapago') &&
      normalizada.includes('total') &&
      primeraLinea.includes('\t');

    if (esNomina) {
      try {
        const parsed = parsearNomina20Campos(texto);
        setModo('nomina');
        setNomina({
          recibos: parsed.recibos,
          porFecha: parsed.porFecha,
          errores: parsed.errores.map((e) => ({ numero: e.numero, motivo: e.motivo })),
        });
        setVistaPrevia({
          total: parsed.totalGeneral,
          lineas: parsed.recibos.length,
          conceptos: [`${parsed.porFecha.size} fecha(s) de pago`],
          formato: 'export de nómina (20 campos)',
          errores: parsed.errores.map((e) => ({ numero: e.numero, motivo: e.motivo })),
        });
      } catch (e) {
        setError((e as Error).message);
      }
      return;
    }

    const { dispersion, errores, formato } = parsearDispersion(texto);
    setModo('dispersion');
    setContenido(texto);
    setVistaPrevia({
      total: dispersion.total,
      lineas: dispersion.lineas.length,
      conceptos: dispersion.conceptos,
      formato:
        formato === 'chekdor_pipe' ? 'layout Chekdor' : 'delimitado con encabezado',
      errores: errores.map((e) => ({ numero: e.numero, motivo: e.motivo })),
    });
  };

  const importar = async () => {
    if (!legalEntityId || !orgId) return;

    // --- Modo nómina: el export trae la fecha de pago, así que no se pide. -----------
    if (modo === 'nomina' && nomina) {
      setImportando(true);
      setError(null);
      try {
        const fechas = [...nomina.porFecha.keys()].sort();
        const partes: string[] = [];
        for (const fecha of fechas) {
          const recibos = nomina.porFecha.get(fecha) ?? [];
          const res = await importarDispersionDesdeRecibos({
            organizationId: orgId,
            legalEntityId,
            recibos: recibos.map((r) => ({
              uuid: r.uuid,
              numEmpleado: r.numEmpleado,
              nombre: r.nombre,
              rfc: r.rfc,
              fechaPago: r.fechaPago,
              neto: r.neto,
            })),
            source: nombreArchivo || 'nomina_20_campos',
          });
          partes.push(
            `${fechaAISO(fecha) || fecha}: ${recibos.length} recibo(s) por ${dinero(res.total)} → ` +
              (res.conciliacion.estado === 'conciliado'
                ? 'conciliada al centavo'
                : res.conciliacion.estado === 'diferencia'
                  ? `diferencia de ${dinero(res.conciliacion.diferencia)}`
                  : 'sin movimiento en el banco')
          );
        }
        setAviso(partes.join(' · '));
        setContenido('');
        setNombreArchivo('');
        setPeriodDate('');
        setVistaPrevia(null);
        setNomina(null);
        setModo(null);
        if (fileRef.current) fileRef.current.value = '';
        await cargar();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setImportando(false);
      }
      return;
    }

    // --- Modo dispersión: la fecha de pago la indica el usuario. --------------------
    if (!contenido) return;
    if (!periodDate) {
      setError('Falta la fecha de pago. El layout de dispersión NO la trae: hay que indicarla.');
      return;
    }
    setImportando(true);
    setError(null);
    try {
      const res = await importarDispersion({
        organizationId: orgId,
        legalEntityId,
        periodDate,
        contenido,
        source: nombreArchivo || 'chekdor_dispersion',
      });
      const conc = await conciliarDispersion({ disbursementId: res.id });
      setAviso(
        `Dispersión ${res.lineas} línea(s) por ${dinero(res.total)} importada. ` +
          (conc.estado === 'conciliado'
            ? 'Conciliada al centavo con el cargo del banco.'
            : conc.estado === 'diferencia'
              ? `Diferencia de ${dinero(conc.diferencia)} contra el banco.`
              : 'Sin movimiento bancario en el periodo: queda sin conciliar.')
      );
      setContenido('');
      setNombreArchivo('');
      setPeriodDate('');
      setVistaPrevia(null);
      setModo(null);
      setNomina(null);
      if (fileRef.current) fileRef.current.value = '';
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const conciliarTodas = async () => {
    if (!legalEntityId) return;
    setImportando(true);
    setError(null);
    try {
      const res = await conciliarPendientes({ legalEntityId });
      const ok = res.filter((r) => r.estado === 'conciliado').length;
      const dif = res.filter((r) => r.estado === 'diferencia').length;
      const sin = res.filter((r) => r.estado === 'sin_movimiento').length;
      setAviso(
        res.length === 0
          ? 'No hay dispersiones por conciliar.'
          : `${ok} conciliada(s) · ${dif} con diferencia · ${sin} sin movimiento.`
      );
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const correrFlujoConciliacion = async () => {
    if (!orgId || !legalEntityId) return;
    setImportando(true);
    setError(null);
    setAviso(null);
    setResumenFlujo(null);
    try {
      const res = await ejecutarFlujoConciliacionNomina({
        organizationId: orgId,
        legalEntityId,
        ...(user?.id ? { userId: user.id } : {}),
      });
      setResumenFlujo(res);
      if (res.detalles.length === 0) {
        setAviso(
          'No se encontraron recibos CFDI Nómina 1.2 vigentes ni dispersiones pendientes para conciliar.'
        );
      } else {
        setAviso(
          `Flujo completado: ${res.conciliadas} conciliada(s) · ${res.conDiferencia} con diferencia · ${res.sinMovimiento} sin movimiento en banco.`
        );
      }
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const alternar = async (id: string) => {
    if (abierta === id) {
      setAbierta(null);
      setLineas([]);
      setCoberturasVista([]);
      return;
    }
    setAbierta(id);
    const [ls, cs] = await Promise.all([
      listarLineasDispersion(id),
      listarCoberturas(id),
    ]);
    setLineas(ls);
    setCoberturasVista(cs);
  };

  /** Propone un movimiento bancario que explique la diferencia pendiente. */
  const proponerCobertura = async (id: string) => {
    setError(null);
    setAviso(null);
    try {
      const cand = await buscarCobertura({ disbursementId: id });
      if (!cand) {
        setAviso(
          'No hay ningún cargo del banco con el importe de la diferencia. ' +
            'Puede que el pago se hizo por otro medio fuera de esta cuenta.'
        );
        setCandidato(null);
        return;
      }
      setCandidato({ ...cand, disbursementId: id, motivo: 'cheque', referencia: '' });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const aplicarCobertura = async () => {
    if (!candidato) return;
    setImportando(true);
    setError(null);
    try {
      const res = await cubrirConMovimiento({
        disbursementId: candidato.disbursementId,
        bankTransactionId: candidato.bank_transaction_id,
        motivo: candidato.motivo || 'otro',
        referencia: candidato.referencia || null,
      });
      setAviso(
        res.estado === 'conciliado'
          ? `Cubierta: banco ${dinero(res.monto_banco)} + coberturas ` +
            `${dinero(res.coberturas_total)} = ${dinero(res.cubierto)} contra ` +
            `dispersión ${dinero(res.total_dispersion)}.`
          : `Sigue con diferencia de ${dinero(res.diferencia)}.`
      );
      setCandidato(null);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const borrar = async (id: string) => {
    setError(null);
    try {
      await eliminarDispersion(id);
      setAviso('Dispersión eliminada. Si había conciliado un cargo, volvió a pendiente.');
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const sinDispersion = movimientos.filter((m) => !m.dispersion_id);
  const totalSinDispersion = sinDispersion.reduce((a, m) => a + m.monto, 0);
  const conciliadas = dispersiones.filter((d) => d.estado === 'conciliado').length;
  const conDiferencia = dispersiones.filter((d) => d.estado === 'diferencia').length;

  return (
    <div className="mx-auto w-full max-w-6xl p-space-md">
      <h1 className="font-headline-lg font-bold tracking-tight">Nómina &amp; Dispersión</h1>
      <p className="font-body-sm text-on-surface-variant mt-1">
        El banco registra la nómina como un cargo global; el detalle por trabajador vive en
        la dispersión. Aquí se cruzan: si la suma no cuadra, la diferencia es el hallazgo.
      </p>
      <div className="mt-4">
        <NominaTabs />
      </div>

      <section aria-label="Importación principal de recibos XML tipo N" className="mt-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-label-md font-semibold flex items-center gap-2">
              <span className="inline-block size-2 rounded-full bg-emerald-500" />
              Importación masiva de recibos XML (CFDI tipo N)
            </h2>
            <p className="mt-1 font-body-sm text-on-surface-variant max-w-3xl">
              Flujo principal y predeterminado: sube ZIP o múltiples XML de nómina (hasta 500), con
              detección estricta de duplicados por UUID y huella, desglose por periodo y conciliación bancaria.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/facturas"
              className="rounded-lg border border-outline-variant px-3 py-1.5 font-label-xs font-semibold text-on-surface hover:bg-surface-container-high"
            >
              Bandeja y descarga SAT
            </Link>
          </div>
        </div>
        <div className="mt-4">
          <NominaXmlImportPanel
            organizationId={orgId}
            legalEntityId={legalEntityId}
            empresaRfc={empresaRfc}
            userId={user?.id ?? null}
            onImportado={() => void cargar()}
          />
        </div>
      </section>

      <section aria-label="Chekdor y dispersión bancaria secundaria" className="mt-4 rounded-xl border border-outline-variant bg-surface-container-low p-space-md">
        <h2 className="font-label-md font-semibold">Flujo secundario: Chekdor y dispersión bancaria</h2>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Chekdor y layouts auxiliares de dispersión bancaria como apoyo secundario para control de asistencia y pagos.
        </p>
      </section>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/40 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}
      {aviso && (
        <div className="mt-4 p-space-sm rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600">
          <p className="font-label-xs text-emerald-800">{aviso}</p>
        </div>
      )}

      {/* Acción rápida: ejecutar conciliación completa desde CFDI Nómina 1.2 y dispersiones */}
      <div className="mt-4 rounded-xl border border-outline-variant bg-surface-container-low p-space-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-label-md font-semibold">Conciliación automática de nómina</p>
          <p className="font-label-xs text-on-surface-variant">
            Agrupa tus recibos CFDI Nómina 1.2 vigentes por fecha de pago, crea las dispersiones
            faltantes sin duplicar y las cruza contra los cargos de nómina del banco (±5 días,
            tolerancia ±$1.00).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void correrFlujoConciliacion()}
          disabled={importando || cargando || !orgId || !legalEntityId}
          className="px-space-sm py-2 rounded-lg bg-primary text-on-primary font-label-xs font-semibold disabled:opacity-40 shrink-0"
        >
          {importando ? 'Conciliando nómina…' : 'Conciliar nómina ahora'}
        </button>
      </div>

      {resumenFlujo && resumenFlujo.detalles.length > 0 && (
        <div className="mt-3 rounded-xl border border-outline-variant overflow-hidden">
          <div className="px-space-sm py-2 bg-surface-container-high flex items-center justify-between">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Resultado de la conciliación ({resumenFlujo.recibosCfdi} CFDI vigentes)
            </p>
            <button
              type="button"
              onClick={() => setResumenFlujo(null)}
              className="font-label-xs text-on-surface-variant hover:text-on-surface"
            >
              cerrar
            </button>
          </div>
          <div className="divide-y divide-outline-variant">
            {resumenFlujo.detalles.map((d, idx) => (
              <div
                key={`${d.fechaPago}-${d.accion}-${idx}`}
                className="px-space-sm py-2 flex flex-wrap items-center gap-2 font-label-xs"
              >
                <span className="tabular-nums font-semibold">{fechaCorta(d.fechaPago)}</span>
                <span className="tabular-nums">{dinero(d.total)}</span>
                {d.recibos > 0 && (
                  <span className="text-on-surface-variant">{d.recibos} recibo(s)</span>
                )}
                {d.montoBanco !== null && (
                  <span className="text-on-surface-variant">
                    banco {dinero(d.montoBanco)}
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-full ${COLOR_ESTADO[d.estado] ?? ''}`}
                >
                  {ETIQUETA_ESTADO[d.estado] ?? d.estado}
                  {d.diferencia !== null && Math.abs(d.diferencia) > 0.01
                    ? ` · ${dinero(d.diferencia)}`
                    : ''}
                </span>
                <span className="text-on-surface-variant truncate flex-1">{d.nota}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Resumen */}
      <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
        {[
          {
            etiqueta: 'Cargos sin dispersión',
            valor: String(sinDispersion.length),
            detalle: sinDispersion.length > 0 ? dinero(totalSinDispersion) : 'todo explicado',
            alerta: sinDispersion.length > 0,
          },
          {
            etiqueta: 'Cargos de nómina',
            valor: String(movimientos.length),
            detalle: dinero(movimientos.reduce((a, m) => a + m.monto, 0)),
          },
          {
            etiqueta: 'Dispersiones',
            valor: String(dispersiones.length),
            detalle: `${conciliadas} conciliada(s)`,
          },
          {
            etiqueta: 'Con diferencia',
            valor: String(conDiferencia),
            detalle: conDiferencia > 0 ? 'revisar' : 'ninguna',
            alerta: conDiferencia > 0,
          },
        ].map((c) => (
          <div
            key={c.etiqueta}
            className={`p-space-sm rounded-xl border ${
              c.alerta ? 'border-amber-700 bg-amber-500/5' : 'border-outline-variant bg-surface-container-lowest'
            }`}
          >
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
            <p className="font-label-xs text-on-surface-variant mt-0.5">{c.detalle}</p>
          </div>
        ))}
      </div>

      {/* Cargos del banco */}
      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high flex items-center justify-between">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Cargos de nómina en el banco
          </p>
          <p className="font-label-xs text-on-surface-variant">
            {sinDispersion.length} sin dispersión
          </p>
        </div>
        {cargando && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        )}
        {!cargando && movimientos.length === 0 && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            No hay cargos con «nómina» en la descripción del extracto.
          </p>
        )}
        <div className="divide-y divide-outline-variant max-h-72 overflow-y-auto">
          {movimientos.map((m) => (
            <div key={m.id} className="px-space-sm py-2 flex flex-wrap items-center gap-2">
              <span className="font-label-xs text-on-surface-variant tabular-nums">
                {fechaCorta(m.fecha)}
              </span>
              <span className="font-body-sm font-semibold tabular-nums">{dinero(m.monto)}</span>
              <span className="font-label-xs text-on-surface-variant truncate flex-1">
                {m.descripcion}
              </span>
              {m.dispersion_id ? (
                <span
                  className={`font-label-xs px-2 py-0.5 rounded-full ${
                    COLOR_ESTADO[m.estado_dispersion ?? 'pendiente'] ?? ''
                  }`}
                >
                  dispersión {ETIQUETA_ESTADO[m.estado_dispersion ?? 'pendiente'] ?? ''}
                  {m.diferencia !== null && Math.abs(m.diferencia) > 0.01
                    ? ` · ${dinero(m.diferencia)}`
                    : ''}
                </span>
              ) : (
                <span className="font-label-xs px-2 py-0.5 rounded-full bg-red-500/15 text-red-300">
                  sin dispersión importada
                </span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Importación masiva de recibos XML de nómina con deduplicación estricta */}
      <div className="mt-6">
        <NominaXmlImportPanel
          organizationId={orgId}
          legalEntityId={legalEntityId}
          empresaRfc={empresaRfc}
          userId={user?.id ?? null}
          onImportado={() => {
            setXmlImportVersion((v) => v + 1);
            void cargar();
          }}
        />
      </div>

      {/* Exportación directa de recibos de nómina por periodo (PDF y Excel) */}
      <div className="mt-6">
        <NominaRecibosExportPanel
          organizationId={orgId}
          legalEntityId={legalEntityId}
          empresaNombre={empresaNombre}
          empresaRfc={empresaRfc}
          dispersiones={dispersiones}
          refreshKey={xmlImportVersion}
        />
      </div>

      {/* Auditoría paso a paso de retenciones ISR frente al Anexo 8 de la RMF */}
      <div className="mt-6">
        <AuditoriaIsrPasoAPasoPanel
          organizationId={orgId}
          legalEntityId={legalEntityId}
          refreshKey={xmlImportVersion}
        />
      </div>

      {/* Exportación Batch de Nómina y Dispersión (TXT real) */}
      <div className="mt-6">
        <NominaSuaBatchExport
          organizationId={orgId}
          legalEntityId={legalEntityId}
          empresaRfc={empresaRfc}
          dispersiones={dispersiones}
          refreshKey={xmlImportVersion}
        />
      </div>

      {/* Importar */}
      <section className="mt-6 rounded-xl border border-outline-variant p-space-md">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-label-md font-semibold">Importar dispersión bancaria</p>
            <p className="font-label-xs text-on-surface-variant mt-1">
              Acepta el <strong>export de nómina de 20 campos</strong> (se detecta solo y usa la fecha de pago del archivo), el <strong>layout de Chekdor</strong>:{' '}
              <code className="font-mono">SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC</code>. O{' '}
              <strong>CSV/TSV con encabezados</strong> de cualquier sistema de nómina o del
              portal del banco: basta una columna de importe (MONTO, IMPORTE, NETO); CLABE,
              nombre y RFC son opcionales. La fecha de pago no viene en el archivo: hay que
              indicarla.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void conciliarTodas()}
            disabled={importando || dispersiones.length === 0}
            className="px-space-sm py-1.5 rounded-lg bg-surface-container-high border border-outline-variant font-label-xs font-semibold disabled:opacity-40"
          >
            Conciliar pendientes
          </button>
        </div>

        <div className="mt-3 grid grid-cols-1 md:grid-cols-[1fr_180px_auto] gap-2 items-end">
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">Archivo de dispersión</span>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv,text/plain"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void leerArchivo(f);
              }}
              className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">
              Fecha de pago{modo === 'nomina' ? ' (viene en el archivo)' : ''}
            </span>
            <input
              type="date"
              value={periodDate}
              onChange={(e) => setPeriodDate(e.target.value)}
              disabled={modo === 'nomina'}
              className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant disabled:opacity-50"
            />
          </label>
          <button
            type="button"
            onClick={() => void importar()}
            disabled={importando || !vistaPrevia || vistaPrevia.errores.length > 0 || (modo === 'dispersion' && !periodDate)}
            className="px-space-sm py-1.5 rounded-lg bg-primary text-on-primary font-label-xs font-semibold disabled:opacity-40"
          >
            {importando ? 'Importando…' : 'Importar y conciliar'}
          </button>
        </div>

        {vistaPrevia && (
          <div className="mt-3 p-space-sm rounded-lg bg-surface-container-high/40">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-label-xs px-2 py-0.5 rounded-full bg-primary/15 text-primary">
                {nombreArchivo}
              </span>
              <span className="font-label-xs text-on-surface-variant">
                formato: {vistaPrevia.formato}
              </span>
              <span className="font-label-xs">
                {vistaPrevia.lineas} línea(s)
              </span>
              <span className="font-label-xs font-semibold tabular-nums">
                total {dinero(vistaPrevia.total)}
              </span>
              {vistaPrevia.conceptos.length > 0 && (
                <span className="font-label-xs text-on-surface-variant truncate">
                  {vistaPrevia.conceptos[0]}
                </span>
              )}
            </div>
            {vistaPrevia.errores.length > 0 && (
              <div className="mt-2">
                <p className="font-label-xs text-error font-semibold">
                  {vistaPrevia.errores.length} línea(s) inválida(s) — no se importará nada:
                </p>
                <ul className="mt-1 space-y-0.5">
                  {vistaPrevia.errores.slice(0, 6).map((e) => (
                    <li key={e.numero} className="font-label-xs text-on-surface-variant">
                      línea {e.numero}: {e.motivo}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Dispersiones */}
      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high flex items-center justify-between">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Dispersiones importadas
          </p>
          <p className="font-label-xs text-on-surface-variant">{dispersiones.length}</p>
        </div>
        {dispersiones.length === 0 && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin dispersiones todavía. Importa el archivo de la quincena para conciliar los
            cargos del banco.
          </p>
        )}
        <div className="divide-y divide-outline-variant">
          {dispersiones.map((d) => (
            <div key={d.id}>
              <div className="px-space-sm py-2 flex flex-wrap items-center gap-2">
                <span className="font-label-xs text-on-surface-variant tabular-nums">
                  {fechaCorta(d.period_date)}
                </span>
                <span className="font-body-sm font-semibold tabular-nums">{dinero(d.total)}</span>
                <span className="font-label-xs text-on-surface-variant">
                  {d.lineas} trabajador(es)
                </span>
                <span
                  className={`font-label-xs px-2 py-0.5 rounded-full ${
                    COLOR_ESTADO[d.estado] ?? ''
                  }`}
                >
                  {ETIQUETA_ESTADO[d.estado] ?? d.estado}
                  {d.diferencia !== null && Math.abs(d.diferencia) > 0.01
                    ? ` · ${dinero(d.diferencia)}`
                    : ''}
                </span>
                {d.banco_fecha && (
                  <span className="font-label-xs text-on-surface-variant">
                    banco {fechaCorta(d.banco_fecha)} · {dinero(d.banco_monto)}
                  </span>
                )}
                <span className="ml-auto flex items-center gap-2">
                  {d.estado !== 'conciliado' && (
                    <button
                      type="button"
                      onClick={async () => {
                        setImportando(true);
                        setError(null);
                        try {
                          const r = await conciliarDispersion({ disbursementId: d.id });
                          setAviso(
                            r.estado === 'conciliado'
                              ? 'Conciliada al centavo.'
                              : r.nota
                          );
                          await cargar();
                        } catch (e) {
                          setError((e as Error).message);
                        } finally {
                          setImportando(false);
                        }
                      }}
                      disabled={importando}
                      className="font-label-xs px-2 py-0.5 rounded-full bg-primary/15 text-primary disabled:opacity-40"
                    >
                      conciliar
                    </button>
                  )}
                  {d.estado === 'diferencia' && (
                    <button
                      type="button"
                      onClick={() => void proponerCobertura(d.id)}
                      className="font-label-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800"
                      title="Buscar un cargo del banco que explique la diferencia (cheque, efectivo)"
                    >
                      cubrir diferencia
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void alternar(d.id)}
                    className="font-label-xs px-2 py-0.5 rounded-full bg-surface-container-high"
                  >
                    {abierta === d.id ? 'ocultar' : 'ver detalle'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void borrar(d.id)}
                    className="font-label-xs px-2 py-0.5 rounded-full text-error/80 hover:text-error"
                    title="Eliminar dispersión"
                  >
                    ×
                  </button>
                </span>
              </div>
              {d.nota && (
                <p className="px-space-sm pb-2 font-label-xs text-on-surface-variant/80">
                  {d.nota}
                </p>
              )}
              {abierta === d.id && (
                <div className="px-space-sm pb-space-sm space-y-2">
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-outline-variant divide-y divide-outline-variant">
                    {lineas.map((l) => (
                      <div
                        key={`${l.sec}-${l.clabe}`}
                        className="px-space-sm py-1.5 flex flex-wrap items-center gap-2 font-label-xs"
                      >
                        <span className="font-mono text-on-surface-variant w-8">{l.sec}</span>
                        <span className="flex-1 truncate">{l.nombre}</span>
                        <span className="font-mono text-on-surface-variant">{l.rfc}</span>
                        <span className="font-mono text-on-surface-variant/70">
                          {enmascararClabe(l.clabe)}
                        </span>
                        <span className="tabular-nums font-semibold">{dinero(l.monto)}</span>
                      </div>
                    ))}
                  </div>
                  {coberturasVista.length > 0 && (
                    <div className="rounded-lg bg-surface-container-high/50 p-space-sm">
                      <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                        Cubierto con otros medios
                      </p>
                      {coberturasVista.map((c) => (
                        <p key={c.id} className="font-label-xs mt-1">
                          <strong>{c.motivo}</strong> {dinero(c.monto)}
                          {c.referencia ? ` · ref ${c.referencia}` : ''}
                          {c.fecha ? ` · ${fechaCorta(c.fecha)}` : ''}
                          {c.descripcion ? ` · ${c.descripcion}` : ''}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {candidato && candidato.disbursementId === d.id && (
                <div className="px-space-sm pb-space-sm">
                  <div className="rounded-lg border-l-2 border-amber-700 bg-amber-500/5 p-space-sm">
                    <p className="font-label-xs text-on-surface-variant">
                      Este cargo del banco explica la diferencia:
                    </p>
                    <p className="font-label-xs mt-1">
                      {fechaCorta(candidato.fecha)} · <strong>{dinero(candidato.monto)}</strong>
                      {' · '}
                      {candidato.descripcion}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <select
                        value={candidato.motivo}
                        onChange={(e) =>
                          setCandidato({ ...candidato, motivo: e.target.value })
                        }
                        className="font-label-xs px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant"
                      >
                        <option value="cheque">cheque</option>
                        <option value="efectivo">efectivo</option>
                        <option value="transferencia">transferencia aparte</option>
                        <option value="otro">otro</option>
                      </select>
                      <input
                        value={candidato.referencia}
                        onChange={(e) =>
                          setCandidato({ ...candidato, referencia: e.target.value })
                        }
                        placeholder="referencia (núm. cheque)"
                        className="font-label-xs px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant w-44"
                      />
                      <button
                        type="button"
                        onClick={() => void aplicarCobertura()}
                        disabled={importando}
                        className="font-label-xs px-2 py-1 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-40"
                      >
                        vincular y conciliar
                      </button>
                      <button
                        type="button"
                        onClick={() => setCandidato(null)}
                        className="font-label-xs px-2 py-1 rounded-lg text-on-surface-variant"
                      >
                        descartar
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <p className="mt-4 font-label-xs text-on-surface-variant">
        Un cargo con diferencia NO se marca como conciliado: el banco pagó algo que la
        dispersión no explica. Un cargo sin dispersión sigue siendo un pago que el sistema
        no puede justificar.
      </p>
    </div>
  );
}
