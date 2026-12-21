import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — Modelo fiscal multi-actividad (Hito 1)
 * Revisión del backfill, confirmación/corrección versionada y cobertura de cálculo.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import {
  REGIMENES_SAT,
  cargarModeloFiscal,
  confirmarModeloFiscal,
  corregirModeloFiscal,
  esRegimenValido,
  validarRfc,
  type ModeloFiscal,
  type RegistroFiscal,
} from '@/kontia/services/fiscal/registrosFiscalesService';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';
const dinero = (n: number) =>
  Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

const ETIQUETA_REGIMEN: Record<string, string> = {
  '601': '601 · PM Régimen General',
  '603': '603 · PM Fines no lucrativos',
  '605': '605 · PF Sueldos y salarios',
  '606': '606 · PF Arrendamiento',
  '612': '612 · PF Actividades empresariales',
  '626': '626 · RESICO',
};

function TarjetaRegistro({
  registro,
  entityRfc,
  organizationId,
  legalEntityId,
  onCambio,
}: {
  registro: RegistroFiscal;
  entityRfc: string;
  organizationId: string;
  legalEntityId: string;
  onCambio: () => Promise<void>;
}) {
  const actividad = registro.actividades[0];
  const [activityName, setActivityName] = useState(actividad?.name ?? '');
  const [activityCode, setActivityCode] = useState(actividad?.code ?? '');
  const [confirmado, setConfirmado] = useState(false);
  const [nuevoRegimen, setNuevoRegimen] = useState(registro.regimeCode);
  const [motivo, setMotivo] = useState('');
  const [trabajando, setTrabajando] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const confirmar = async () => {
    if (!actividad) return;
    setError(null);
    setMensaje(null);
    if (!confirmado) {
      setError('Debes confirmar que el RFC, el régimen y la actividad son correctos.');
      return;
    }
    if (!validarRfc(entityRfc)) {
      setError('El RFC de la entidad no tiene formato válido; corrige la entidad antes de confirmar.');
      return;
    }
    setTrabajando(true);
    const res = await confirmarModeloFiscal({
      organizationId,
      legalEntityId,
      registrationId: registro.id,
      activityId: actividad.id,
      entityRfc,
      regimeCode: registro.regimeCode,
      activityName,
      activityCode,
      note: 'Confirmación del contador',
    });
    setTrabajando(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo confirmar.');
      return;
    }
    setMensaje('Confirmado y auditado.' + (res.auditWarning ? ` Aviso de auditoría: ${res.auditWarning}` : ''));
    await onCambio();
  };

  const corregir = async () => {
    if (!motivo.trim()) {
      setError('La corrección exige motivo.');
      return;
    }
    setTrabajando(true);
    setError(null);
    const res = await corregirModeloFiscal({
      organizationId,
      legalEntityId,
      registrationId: registro.id,
      newRegimeCode: nuevoRegimen,
      activityName: activityName || 'Actividad corregida',
      activityCode,
      reason: motivo,
      entityRfc,
    });
    setTrabajando(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo corregir.');
      return;
    }
    setMensaje(
      `Corregido. Registro sucesor creado${res.nuevoRegistroId ? ` (${res.nuevoRegistroId.slice(0, 8)}…)` : ''}. ` +
        `Corridas marcadas stale: ${res.staleRuns ?? 0}.` +
        (res.auditWarning ? ` Aviso de auditoría: ${res.auditWarning}` : '')
    );
    await onCambio();
  };

  return (
    <article className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-space-md">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-headline-sm font-semibold">
            {ETIQUETA_REGIMEN[registro.regimeCode] ?? registro.regimeCode}
          </p>
          <p className="mt-1 font-label-xs text-on-surface-variant">
            Vigencia {registro.validFrom} → {registro.validTo ?? 'actual'} · fuente {registro.source}
            {registro.supersedesId ? ` · sucede a ${registro.supersedesId.slice(0, 8)}…` : ''}
          </p>
        </div>
        <Badge
          variant={
            registro.reviewStatus === 'confirmada'
              ? 'success'
              : registro.reviewStatus === 'rechazada'
                ? 'danger'
                : 'warning'
          }
          size="sm"
        >
          {registro.reviewStatus}
        </Badge>
      </div>

      {registro.notes && <p className="mt-2 font-label-xs text-on-surface-variant">{registro.notes}</p>}

      <div className="mt-3 rounded-xl border border-outline-variant bg-surface-container-low p-space-sm">
        <p className="font-label-sm font-semibold">Actividad económica</p>
        {registro.actividades.length === 0 && (
          <p className="mt-1 font-body-sm text-rose-800">Sin actividad: el cálculo queda incompleto.</p>
        )}
        {registro.actividades.map((a) => (
          <p key={a.id} className="mt-1 font-body-sm text-on-surface">
            {a.name} {a.code ? `· ${a.code}` : ''}{' '}
            <span className="font-label-xs text-on-surface-variant">({a.reviewStatus})</span>
          </p>
        ))}
      </div>

      {registro.reviewStatus !== 'confirmada' && actividad && (
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <label className="font-label-xs text-on-surface-variant">
            Nombre de la actividad
            <input className={`${INPUT} mt-1`} value={activityName} onChange={(e) => setActivityName(e.target.value)} />
          </label>
          <label className="font-label-xs text-on-surface-variant">
            Código de actividad (opcional)
            <input className={`${INPUT} mt-1`} value={activityCode} onChange={(e) => setActivityCode(e.target.value)} />
          </label>
          <label className="md:col-span-2 flex items-start gap-2 font-label-sm text-on-surface">
            <input type="checkbox" className="mt-1" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} />
            Confirmo que RFC, régimen y actividad son correctos.
          </label>
          <div className="md:col-span-2">
            <button
              type="button"
              disabled={trabajando}
              onClick={() => void confirmar()}
              className="rounded-lg bg-primary px-3 py-1.5 font-label-sm font-semibold text-on-primary disabled:opacity-50"
            >
              {trabajando ? 'Guardando…' : 'Confirmar y marcar revisado'}
            </button>
          </div>
        </div>
      )}

      {registro.reviewStatus !== 'rechazada' && (
        <details className="mt-3 rounded-xl border border-outline-variant p-space-sm">
          <summary className="cursor-pointer font-label-sm font-semibold text-rose-800">
            Corregir régimen (rechaza el backfill y versiona)
          </summary>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className="font-label-xs text-on-surface-variant">
              Nuevo régimen
              <select className={`${INPUT} mt-1`} value={nuevoRegimen} onChange={(e) => setNuevoRegimen(e.target.value)}>
                {REGIMENES_SAT.map((r) => (
                  <option key={r} value={r}>{ETIQUETA_REGIMEN[r] ?? r}</option>
                ))}
                {!esRegimenValido(nuevoRegimen) && <option value={nuevoRegimen}>{nuevoRegimen}</option>}
              </select>
            </label>
            <label className="font-label-xs text-on-surface-variant">
              Motivo (obligatorio)
              <input className={`${INPUT} mt-1`} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
            </label>
            <div className="md:col-span-2">
              <button
                type="button"
                disabled={trabajando}
                onClick={() => void corregir()}
                className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 font-label-sm font-semibold text-rose-900 disabled:opacity-50"
              >
                Crear registro sucesor
              </button>
            </div>
          </div>
        </details>
      )}

      {error && <p className="mt-2 font-body-sm text-rose-800">{error}</p>}
      {mensaje && <p className="mt-2 font-body-sm text-emerald-800">{mensaje}</p>}
    </article>
  );
}

export default function ModeloFiscalPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entityId, setEntityId] = useState<string | null>(null);
  const [modelo, setModelo] = useState<ModeloFiscal | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const { activa: id } = await cargarEmpresasYActiva(orgId);
      setEntityId(id);
      if (!id) {
        setModelo(null);
        return;
      }
      setModelo(await cargarModeloFiscal(orgId, id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  if (cargando) return <p className="p-space-md font-body-sm">Cargando modelo fiscal…</p>;
  if (error) return <p className="p-space-md font-body-sm text-rose-800">{error}</p>;
  if (!modelo) return <p className="p-space-md font-body-sm">La organización no tiene entidad legal.</p>;

  const pendientes = modelo.registros.filter((r) => r.reviewStatus !== 'confirmada');
  const actividadPorId = new Map(
    modelo.registros.flatMap((r) => r.actividades.map((a) => [a.id, a.name] as const))
  );

  return (
<InvoiceSummaryScope entity={entityId} uuids={modelo.cobertura.pendientes.slice(0,20).map(p=>p.cfdiUuid)}><div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Modelo fiscal</h1>
          <p className="font-body-sm text-on-surface-variant">
            {modelo.entityRfc} · {modelo.registros.length} registro(s) ·{' '}
            {modelo.registros.reduce((n, r) => n + r.actividades.length, 0)} actividad(es)
          </p>
        </div>
        <Badge variant={pendientes.length ? 'warning' : 'success'} size="sm">
          {pendientes.length ? `${pendientes.length} registro(s) pendiente(s)` : 'Backfill confirmado'}
        </Badge>
      </header>

      {error && <p className="mt-2 text-rose-800">{error}</p>}

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard
          titulo="Cobertura de resultado"
          valor={`${modelo.cobertura.porcentaje.toFixed(0)}%`}
          detalle={`${modelo.cobertura.asignadas}/${modelo.cobertura.partidasResultado} partidas asignadas`}
          tendencia={[modelo.cobertura.asignadas, modelo.cobertura.sinActividad]}
          etiquetaTendencia="Asignadas · sin actividad"
          tono={modelo.cobertura.estado === 'completa' ? 'positive' : 'negative'}
          icono="account_tree"
        />
        <StatsCard
          titulo="Ingresos asignados"
          valor={dinero(modelo.consolidado.consolidado.ingresos)}
          detalle={`${modelo.consolidado.cobertura.partidasResultado} partidas de resultado`}
          tono="positive"
          icono="trending_up"
        />
        <StatsCard
          titulo="Gastos asignados"
          valor={dinero(modelo.consolidado.consolidado.gastos)}
          detalle="Solo partidas de resultado; balance excluido"
          tono="negative"
          icono="receipt_long"
        />
        <StatsCard
          titulo="Partidas de balance"
          valor={String(modelo.consolidado.partidasBalanceExcluidas)}
          detalle="Contrapartida: no suman al consolidado"
          tono="neutral"
          icono="account_balance"
        />
      </section>

      <section className="mt-4 rounded-2xl border border-outline-variant p-space-md">
        <p className="font-label-sm font-semibold">Cobertura por cálculo</p>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Estado: <strong>{modelo.cobertura.estado}</strong>.{' '}
          {modelo.cobertura.sinActividad > 0
            ? `${modelo.cobertura.sinActividad} partida(s) de resultado sin actividad bloquean el cierre de su cálculo.`
            : 'Todas las partidas de resultado tienen actividad.'}
        </p>
        {modelo.cobertura.pendientes.length > 0 && (
          <ul className="mt-2 space-y-1">
            {modelo.cobertura.pendientes.slice(0, 20).map((p) => (
              <li key={p.lineaId} className="font-mono text-[11px] text-rose-800">
                línea {p.lineaId.slice(0, 8)}… · póliza {p.entryId?.slice(0, 8) ?? '—'}
                {p.cfdiUuid&&<InvoiceIdentity uuid={p.cfdiUuid}/>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-4 grid gap-3 md:grid-cols-2">
        {Object.entries(modelo.consolidado.actividades).map(([activityId, totales]) => (
          <div key={activityId} className="rounded-2xl border border-outline-variant p-space-sm">
            <p className="font-label-sm font-semibold">
              {actividadPorId.get(activityId) ?? `Actividad ${activityId.slice(0, 8)}…`}
            </p>
            <p className="mt-1 font-body-sm tabular-nums text-on-surface-variant">
              Ingresos {dinero(totales.ingresos)} · Gastos {dinero(totales.gastos)} · Resultado{' '}
              <strong>{dinero(totales.resultado)}</strong> · {totales.partidas} partidas
            </p>
          </div>
        ))}
        {modelo.consolidado.sinActividad.partidas > 0 && (
          <div className="rounded-2xl border border-rose-300 bg-rose-50 p-space-sm">
            <p className="font-label-sm font-semibold text-rose-900">Sin actividad (no suma)</p>
            <p className="font-body-sm text-rose-900">
              Ingresos {dinero(modelo.consolidado.sinActividad.ingresos)} · Gastos{' '}
              {dinero(modelo.consolidado.sinActividad.gastos)} · {modelo.consolidado.sinActividad.partidas} partidas
            </p>
          </div>
        )}
      </section>

      {modelo.corridas.length > 0 && (
        <section className="mt-4 rounded-2xl border border-outline-variant p-space-md">
          <p className="font-label-sm font-semibold">Corridas de cálculo</p>
          <ul className="mt-2 space-y-1">
            {modelo.corridas.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 font-label-sm">
                <span className="font-mono text-[11px]">{c.taxCode}</span>
                <span>{c.periodYear}{c.periodMonth ? `-${String(c.periodMonth).padStart(2, '0')}` : ''}</span>
                <Badge
                  variant={
                    c.status === 'listo_para_declarar'
                      ? 'success'
                      : c.status === 'stale' || c.status === 'incompleto'
                        ? 'warning'
                        : 'neutral'
                  }
                  size="sm"
                >
                  {c.status}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-4 space-y-3">
        <h2 className="font-headline-sm font-semibold">Registros fiscales</h2>
        {modelo.registros.map((registro) => (
          <TarjetaRegistro
            key={registro.id}
            registro={registro}
            entityRfc={modelo.entityRfc}
            organizationId={orgId ?? ''}
            legalEntityId={entityId ?? ''}
            onCambio={cargar}
          />
        ))}
        {modelo.registros.length === 0 && (
          <p className="font-body-sm text-on-surface-variant">No hay registros fiscales; ejecuta el backfill o crea uno.</p>
        )}
      </section>
      <div className="mt-4">
        <Badge variant="warning" size="sm">
          Los cálculos que dependan de registros pendientes no se marcan listos para declarar
        </Badge>
      </div>
    </div></InvoiceSummaryScope>
  );
}
