import {Link} from 'react-router-dom';
/**
 * KONTIA — CRM Fiscal de Proveedores
 * ---------------------------------------------------------------------------
 * Reemplaza al `ProvidersView` derivado del legacy. Los proveedores ya no son una lista
 * calculada al vuelo en el cliente: son expedientes con identidad (`providers`), riesgo y
 * alertas, sincronizados desde los CFDI recibidos y las listas del 69-B.
 *
 * LO QUE LA PANTALLA DEBE DEJAR CLARO
 *
 * - `desvirtuado` y `sentencia_favorable` NO son riesgo. Se muestran con su explicación,
 *   no con una alarma. Acusar a un proveedor que ganó su defensa es un error de negocio.
 * - El score sólo se construye con señales verificadas (hoy: 69-B). No se inventan puntos
 *   por falta de documentos.
 * - La concentración de gasto se muestra como contexto, no como hallazgo: un proveedor con
 *   76% de las compras es un riesgo operativo que el contador debe conocer.
 */
import { useCallback, useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { ExpedienteProveedorModal } from '@/kontia/components/proveedores/ExpedienteProveedorModal';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { getSupabase } from '@/kontia/lib/supabase';
import {
  listarAlertasProveedores,
  listarProveedores,
  sincronizarProveedores,
  type AlertaProveedor,
  type ProveedorListado,
} from '@/kontia/services/providersService';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const fechaCorta = (iso: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

export function ProveedoresPage() {
  const { activeOrganization, activeLegalEntityId, activeLegalEntity } = useAuth();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [proveedores, setProveedores] = useState<ProveedorListado[]>([]);
  const [alertas, setAlertas] = useState<AlertaProveedor[]>([]);
  const [cfdisRecibidosSinSync, setCfdisRecibidosSinSync] = useState<number>(0);
  const [cargando, setCargando] = useState(true);
  const [sincronizando, setSincronizando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<'todos' | 'riesgo'>('todos');
  const [expedienteAbierto, setExpedienteAbierto] = useState<ProveedorListado | null>(null);

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
      const entidad =
        (activeLegalEntityId && entities.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : null) ?? activa;
      setEntityId(entidad);
      setOrgId(orgActiva);
      if (!entidad) {
        setProveedores([]);
        setAlertas([]);
        setCfdisRecibidosSinSync(0);
        return;
      }
      const [ps, as] = await Promise.all([
        listarProveedores(entidad),
        listarAlertasProveedores(entidad),
      ]);
      setProveedores(ps);
      setAlertas(as);
      if (ps.length === 0) {
        const rfcEntidad =
          entities.find((e) => e.id === entidad)?.rfc ?? activeLegalEntity?.rfc ?? '';
        const sb = getSupabase();
        const q = sb
          .from('cfdi_documents')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgActiva)
          .eq('legal_entity_id', entidad);
        const { count } = rfcEntidad
          ? await q.eq('receiver_rfc', rfcEntidad)
          : await q;
        setCfdisRecibidosSinSync(count ?? 0);
      } else {
        setCfdisRecibidosSinSync(0);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva, activeLegalEntityId, activeLegalEntity?.rfc]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const sincronizar = async () => {
    if (!orgId || !entityId) return;
    setSincronizando(true);
    setError(null);
    setAviso(null);
    try {
      const res = await sincronizarProveedores({ organizationId: orgId, legalEntityId: entityId });
      setAviso(
        `${res.proveedores} proveedor(es) desde ${res.cfdisAnalizados} CFDI recibidos · ` +
          `nuevos ${res.creados} · actualizados ${res.actualizados} · ` +
          `${res.marcados69b} en 69-B (${res.definitivos} definitivo(s)) · ` +
          `${res.alertasCreadas} alerta(s) nueva(s)`
      );
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSincronizando(false);
    }
  };

  const totalGasto = proveedores.reduce((a, p) => a + p.gasto, 0);
  const enRiesgo = proveedores.filter((p) => p.is69b);
  const mayor = [...proveedores].sort((a, b) => b.gasto - a.gasto)[0];
  const concentracion = totalGasto > 0 && mayor ? (mayor.gasto / totalGasto) * 100 : 0;
  const visibles = filtro === 'riesgo' ? enRiesgo : proveedores;

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/compras/repse" className="portfolio-link mb-3">Servicios especializados y REPSE →</Link>
          <h1 className="font-headline-lg font-bold tracking-tight">Proveedores &amp; CRM</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Expediente de cada proveedor derivado de los CFDI recibidos, con riesgo 69-B y
            alertas. Los estados «desvirtuado» y «sentencia favorable» no son riesgo.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void sincronizar()}
          disabled={sincronizando || !entityId}
          className="px-space-sm py-1.5 rounded-lg bg-primary text-on-primary font-label-xs font-semibold disabled:opacity-40"
        >
          {sincronizando ? 'Sincronizando…' : 'Sincronizar desde CFDI'}
        </button>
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
            etiqueta: 'Proveedores',
            valor: String(proveedores.length),
            detalle: 'con CFDI recibido',
          },
          {
            etiqueta: 'Gasto total',
            valor: dinero(totalGasto),
            detalle: 'facturas recibidas',
          },
          {
            etiqueta: 'En 69-B',
            valor: String(enRiesgo.length),
            detalle: enRiesgo.length > 0 ? 'requiere revisión' : 'ninguno',
            alerta: enRiesgo.length > 0,
          },
          {
            etiqueta: 'Alertas activas',
            valor: String(alertas.length),
            detalle: 'del módulo de proveedores',
            alerta: alertas.length > 0,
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

      {mayor && concentracion >= 50 && (
        <div className="mt-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-space-sm">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Concentración de compras
          </p>
          <p className="font-body-sm mt-1">
            <strong>{mayor.legalName}</strong> ({mayor.rfc}) concentra{' '}
            <strong>{concentracion.toFixed(1)}%</strong> del gasto en proveedores
            ({dinero(mayor.gasto)}). No es un hallazgo fiscal, es dependencia operativa.
          </p>
        </div>
      )}

      {alertas.length > 0 && (
        <section className="mt-6 rounded-xl border border-amber-700 bg-amber-500/5 p-space-sm">
          <p className="font-label-xs uppercase tracking-wider text-amber-800">
            Alertas de proveedores
          </p>
          {alertas.map((a) => (
            <div key={a.id} className="mt-2">
              <p className="font-body-sm font-semibold">
                {a.providerName} ({a.providerRfc}) · {a.title}
              </p>
              <p className="font-label-xs text-on-surface-variant">{a.message}</p>
            </div>
          ))}
        </section>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high flex flex-wrap items-center gap-2">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant flex-1">
            Proveedores
          </p>
          {(
            [
              ['todos', `todos (${proveedores.length})`],
              ['riesgo', `en 69-B (${enRiesgo.length})`],
            ] as const
          ).map(([valor, etiqueta]) => (
            <Button
              key={valor}
              size="sm"
              variant={filtro === valor ? 'primary' : 'outline'}
              onClick={() => setFiltro(valor)}
            >
              {etiqueta}
            </Button>
          ))}
        </div>

        {cargando && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        )}
        {!cargando && proveedores.length === 0 && (
          <div className="p-space-sm space-y-2">
            <p className="font-body-sm text-on-surface-variant">
              {cfdisRecibidosSinSync > 0 ? (
                <>
                  El directorio <code>providers</code> aún está en 0, pero hay{' '}
                  <strong className="text-on-surface tabular-nums">
                    {cfdisRecibidosSinSync} CFDI recibidos
                  </strong>{' '}
                  listos para derivar proveedores y revisar estatus 69-B.
                </>
              ) : (
                <>
                  Sin proveedores todavía. Pulsa «Sincronizar desde CFDI» para derivarlos de la
                  facturación recibida.
                </>
              )}
            </p>
            <Button
              size="sm"
              variant="primary"
              disabled={sincronizando || !entityId}
              onClick={() => void sincronizar()}
            >
              {sincronizando ? 'Sincronizando…' : 'Sincronizar desde CFDI'}
            </Button>
          </div>
        )}

        <div className="max-h-[30rem] overflow-y-auto overflow-x-auto rounded-b-xl">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[33%]">Proveedor</TableHead>
                <TableHead className="w-[7%] text-right">CFDI</TableHead>
                <TableHead className="w-[12%] text-right">Gasto</TableHead>
                <TableHead className="w-[11%] text-right hidden lg:table-cell">Retención</TableHead>
                <TableHead className="w-[10%] text-right hidden md:table-cell">Última</TableHead>
                <TableHead className="w-[10%]">Riesgo</TableHead>
                <TableHead className="w-[10%] hidden sm:table-cell">Expediente</TableHead>
                <TableHead className="w-[7%] text-right" title="Acciones">Acc.</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibles.map((p) => {
                const retenciones = p.retIsr + p.retIva;
                return (
                  <TableRow key={p.id}>
                    <TableCell className="min-w-0">
                      <div className="flex flex-col gap-0.5">
                        <span className="block font-body-sm text-on-surface truncate" title={p.legalName}>
                          {p.legalName}
                        </span>
                        <span className="font-mono text-[10px] text-on-surface-variant">
                          {p.rfc}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-on-surface-variant">
                      {p.cfdis}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-semibold text-on-surface">
                      {dinero(p.gasto)}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-right tabular-nums text-on-surface-variant">
                      {retenciones > 0 ? dinero(retenciones) : '—'}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-right tabular-nums text-on-surface-variant">
                      {fechaCorta(p.ultimaCompra)}
                    </TableCell>
                    <TableCell>
                      {p.is69bDefinitivo ? (
                        <Badge variant="danger" title="Lista 69-B definitiva: operaciones presuntamente inexistentes">
                          69-B definitivo
                        </Badge>
                      ) : p.is69b ? (
                        <Badge variant="warning" title="Lista 69-B presunta: en investigación">
                          69-B presunto
                        </Badge>
                      ) : (
                        <span className="font-label-xs text-on-surface-variant">sin riesgo</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      {p.documentos === 0 ? (
                        <Badge
                          variant="warning"
                          title="Sin constancia de situación fiscal ni opinión 32-D: la deducción no tiene respaldo documental"
                        >
                          falta CSF
                        </Badge>
                      ) : (
                        <Badge variant="neutral">{p.documentos} doc(s)</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setExpedienteAbierto(p)}
                        title={`Abrir expediente de ${p.legalName}`}
                        aria-label={`Abrir expediente de ${p.legalName}`}
                      >
                        <FolderOpen className="h-4 w-4" aria-hidden />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>

      {expedienteAbierto && orgId && entityId && (
        <ExpedienteProveedorModal
          providerId={expedienteAbierto.id}
          providerName={expedienteAbierto.legalName}
          providerRfc={expedienteAbierto.rfc}
          organizationId={orgId}
          legalEntityId={entityId}
          onClose={() => setExpedienteAbierto(null)}
          onCambio={() => void cargar()}
        />
      )}

      <p className="mt-4 font-label-xs text-on-surface-variant">
        El score de riesgo sólo usa señales verificadas (hoy: listas 69-B). «Sin expediente»
        significa que no hay constancia ni opinión 32-D cargada; no es un hallazgo fiscal por
        sí mismo.
      </p>
    </div>
  );
}
