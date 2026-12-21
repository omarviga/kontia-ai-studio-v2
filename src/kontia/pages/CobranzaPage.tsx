import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — Cuentas por cobrar e ingresos
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * El resto del producto mira las salidas. Este es el lado del dinero que ENTRA: los pagos
 * de clientes, cada uno con el UUID de la factura que se pagó.
 *
 * LA DISTINCIÓN QUE IMPORTA
 *
 * «CFDI no importado» NO es «pago sin factura». Hoy sólo hay CFDI de algunos meses, así que
 * un UUID desconocido significa que falta importar esa factura, no que el ingreso carezca de
 * comprobante. Confundirlos produciría alarmas masivas y falsas.
 *
 * Lo que SÍ es un hallazgo verificable sin más datos: dos cobros sobre la misma factura.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  importarCobranza,
  listarCobranza,
  resumenCobranza,
  type PagoListado,
  type ResumenCobranza,
} from '@/kontia/services/cobranzaService';
import { CobranzaTabs } from '../components/cobranza/CobranzaTabs';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const fechaCorta = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

const ETIQUETA_ESTADO: Record<string, string> = {
  aplicado: 'CFDI verificado',
  cfdi_no_importado: 'CFDI por importar',
  sin_referencia: 'sin referencia',
};

const COLOR_ESTADO: Record<string, string> = {
  aplicado: 'bg-emerald-500/15 text-emerald-800',
  cfdi_no_importado: 'bg-surface-container-high text-on-surface-variant',
  sin_referencia: 'bg-amber-500/15 text-amber-800',
};

export function CobranzaPage() {
  const { activeOrganization } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);

  const [orgId, setOrgId] = useState<string | null>(null);
  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [importando, setImportando] = useState(false);
  const [pagos, setPagos] = useState<PagoListado[]>([]);
  const [resumen, setResumen] = useState<ResumenCobranza | null>(null);
  const [filtro, setFiltro] = useState<'todos' | 'sin_referencia' | 'cfdi_no_importado'>('todos');

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    setError(null);
    try {
      const { activa: entidad } = await cargarEmpresasYActiva(orgActiva);
      setLegalEntityId(entidad);
      setOrgId(orgActiva);
      if (!entidad) {
        setPagos([]);
        setResumen(null);
        return;
      }
      const [ls, rs] = await Promise.all([listarCobranza(entidad), resumenCobranza(entidad)]);
      setPagos(ls);
      setResumen(rs);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const importar = async (file: File) => {
    if (!orgId || !legalEntityId) return;
    setImportando(true);
    setError(null);
    setAviso(null);
    try {
      const contenido = await file.text();
      const res = await importarCobranza({
        organizationId: orgId,
        legalEntityId,
        contenido,
        source: file.name || 'bbva_cobranza',
      });
      setAviso(
        `${res.insertados} pago(s) nuevo(s) por ${dinero(res.totalImportado)} · ` +
          `${res.aplicados} con CFDI verificado · ${res.cfdiNoImportado} con CFDI por importar · ` +
          `${res.sinReferencia} sin referencia` +
          (res.yaExistian > 0 ? ` · ${res.yaExistian} ya existían` : '') +
          (res.errores.length > 0 ? ` · ${res.errores.length} línea(s) descartada(s)` : '')
      );
      if (fileRef.current) fileRef.current.value = '';
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const filtrados = pagos.filter((p) => filtro === 'todos' || p.estado === filtro);
  const maxMes = Math.max(1, ...(resumen?.porMes.map((m) => m.total) ?? [1]));

  return (
    <InvoiceSummaryScope organization={orgId} entity={legalEntityId} uuids={pagos.map(p=>p.cfdi_uuid)}><div className="max-w-6xl">
      <h1 className="font-headline-lg font-bold tracking-tight">Cuentas por cobrar e ingresos</h1>
      <p className="font-body-sm text-on-surface-variant mt-1">
        Cada pago de cliente con la factura que pagó. Aquí se ve lo cobrado, lo que falta
        importar de facturación y los pagos repetidos.
      </p>

      <div className="mt-4">
        <CobranzaTabs />
      </div>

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

      <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
        {[
          {
            etiqueta: 'Cobrado',
            valor: resumen ? dinero(resumen.total) : '—',
            detalle: `${resumen?.pagos ?? 0} pago(s)`,
          },
          {
            etiqueta: 'CFDI verificado',
            valor: String(resumen?.aplicados ?? 0),
            detalle: 'cruzados contra facturación',
          },
          {
            etiqueta: 'CFDI por importar',
            valor: String(resumen?.cfdiNoImportado ?? 0),
            detalle: 'falta el CFDI, no el comprobante',
          },
          {
            etiqueta: 'Sin referencia',
            valor: String(resumen?.sinReferencia ?? 0),
            detalle: 'revisar: posible ingreso sin factura',
            alerta: (resumen?.sinReferencia ?? 0) > 0,
          },
        ].map((c) => (
          <div
            key={c.etiqueta}
            className={`p-space-sm rounded-xl border ${
              c.alerta
                ? 'border-amber-700 bg-amber-500/5'
                : 'border-outline-variant bg-surface-container-lowest'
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

      {resumen && resumen.duplicados.length > 0 && (
        <section className="mt-4 rounded-xl border border-amber-700 bg-amber-500/5 p-space-sm">
          <p className="font-label-xs uppercase tracking-wider text-amber-800">
            Pagos repetidos sobre la misma factura
          </p>
          {resumen.duplicados.map((d) => (
            <div key={d.cfdi_uuid} className="font-label-xs mt-1">
              <InvoiceIdentity uuid={d.cfdi_uuid}/> · {d.pagos} pagos ·{' '}
              <strong>{dinero(d.total)}</strong> · {d.fechas.map(fechaCorta).join(', ')}
            </div>
          ))}
          <p className="font-label-xs text-on-surface-variant mt-2">
            Dos pagos del mismo CFDI pueden ser un pago dividido legítimo o un cargo
            duplicado. Hay que revisarlo contra el estado de cuenta.
          </p>
        </section>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-md font-semibold">Importar cobranza</p>
        <p className="font-label-xs text-on-surface-variant mt-1">
          Reporte «Movimientos por Cuenta Bancaria» del banco (CSV con el UUID de la factura
          pagada). Se ignoran las filas que no son pagos y los importes no positivos.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importar(f);
            }}
            className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
          />
          {importando && (
            <span className="font-label-xs text-on-surface-variant">Importando…</span>
          )}
        </div>
      </section>

      {resumen && resumen.porMes.length > 0 && (
        <section className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-space-sm">
          <div className="rounded-xl border border-outline-variant p-space-md">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Cobranza por mes
            </p>
            <div className="mt-2 space-y-1">
              {resumen.porMes.map((m) => (
                <div key={m.mes} className="flex items-center gap-2">
                  <span className="font-label-xs text-on-surface-variant w-16">{m.mes}</span>
                  <div className="flex-1 h-2 rounded bg-surface-container-high overflow-hidden">
                    <div
                      className="h-2 rounded bg-primary/70"
                      style={{ width: `${Math.max(2, (m.total / maxMes) * 100)}%` }}
                    />
                  </div>
                  <span className="font-label-xs tabular-nums w-24 text-right">
                    {dinero(m.total)}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-outline-variant p-space-md">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Principales clientes
            </p>
            <div className="mt-2 space-y-1">
              {resumen.topClientes.map((c) => (
                <div key={c.cliente} className="flex items-center gap-2">
                  <span className="font-label-xs flex-1 truncate">{c.cliente}</span>
                  <span className="font-label-xs text-on-surface-variant">{c.pagos}x</span>
                  <span className="font-label-xs tabular-nums w-24 text-right">
                    {dinero(c.total)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high flex flex-wrap items-center gap-2">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant flex-1">
            Pagos de clientes
          </p>
          {(
            [
              ['todos', `todos (${pagos.length})`],
              ['sin_referencia', `sin referencia (${resumen?.sinReferencia ?? 0})`],
              ['cfdi_no_importado', `CFDI por importar (${resumen?.cfdiNoImportado ?? 0})`],
            ] as const
          ).map(([valor, etiqueta]) => (
            <button
              key={valor}
              type="button"
              onClick={() => setFiltro(valor)}
              className={`font-label-xs px-2 py-0.5 rounded-full ${
                filtro === valor
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-lowest text-on-surface-variant'
              }`}
            >
              {etiqueta}
            </button>
          ))}
        </div>

        {cargando && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        )}
        {!cargando && pagos.length === 0 && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin cobranza importada. Sube el reporte del banco para empezar.
          </p>
        )}

        <div className="max-h-[28rem] overflow-y-auto divide-y divide-outline-variant">
          {filtrados.map((p) => (
            <div key={p.id} className="px-space-sm py-1.5 flex flex-wrap items-center gap-2">
              <span className="font-label-xs text-on-surface-variant tabular-nums">
                {fechaCorta(p.fecha)}
              </span>
              <span className="font-body-sm flex-1 min-w-[160px] truncate">{p.cliente}</span>
              <span className="font-body-sm font-semibold tabular-nums">{dinero(p.monto)}</span>
              <span className="font-label-xs px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant">
                {p.forma_pago.slice(0, 14) || '—'}
              </span>
              <span
                className={`font-label-xs px-2 py-0.5 rounded-full ${
                  COLOR_ESTADO[p.estado] ?? ''
                }`}
              >
                {ETIQUETA_ESTADO[p.estado] ?? p.estado}
              </span>
              {p.cfdi_uuid && (
                <InvoiceIdentity uuid={p.cfdi_uuid}/>
              )}
            </div>
          ))}
        </div>
      </section>

      <p className="mt-4 font-label-xs text-on-surface-variant">
        «CFDI por importar» no significa que el pago carezca de factura: significa que esa
        factura aún no está en el sistema. Sólo «sin referencia» es candidato a ingreso sin
        comprobante.
      </p>
    </div></InvoiceSummaryScope>
  );
}
