/**
 * KONTIA — Onboarding guiado hasta el primer CFDI clasificado
 * ---------------------------------------------------------------------------
 * Tres hitos reales de valor:
 *   1. Tu primera empresa (con alta rápida directa o ficha completa).
 *   2. Tus primeros comprobantes (descarga SAT con período o subida manual XML/ZIP).
 *   3. Tu primer CFDI clasificado y primeros números (al menos 1 CFDI confirmado).
 *
 * La completitud se deriva exclusivamente de datos reales en Supabase y permite
 * probar el flujo demo con reglas sembradas en cualquier momento.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, FileSpreadsheet, LockKeyhole, Plus, ReceiptText, Sparkles, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { loadSatSetup } from '@/kontia/services/satOnboarding';
import { cargarEmpresasYActiva, escribirEmpresaActiva } from '@/kontia/hooks/useActiveEntity';
import { buscarAperturaExistente } from '@/kontia/services/contabilidad/aperturaService';
import { validarRfc } from '@/kontia/services/anexo24Service';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';

interface PasoHito {
  detalle: string;
  ruta: string;
  accion: string;
  completado: boolean;
  detalleEstado: string;
}

interface Hito {
  id: string;
  titulo: string;
  valor: string;
  pasos: PasoHito[];
  completado: boolean;
}

const ICONO_HITO: Record<string, LucideIcon> = {
  empresa: Building2,
  numeros: ReceiptText,
  reporte: FileSpreadsheet,
};

const REGIMENES_RAPIDOS: Array<[string, string]> = [
  ['601', '601 · General de Ley Personas Morales'],
  ['612', '612 · Actividades Empresariales y Profesionales'],
  ['626', '626 · RESICO'],
  ['603', '603 · Personas Morales sin Fines Lucrativos'],
  ['606', '606 · Arrendamiento'],
];

export default function OnboardingPage() {
  const { activeOrganization, activeRole } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const puedeCrear = ['owner', 'admin'].includes(activeRole ?? '');
  const [hitos, setHitos] = useState<Hito[]>([]);
  const [entityIdActiva, setEntityIdActiva] = useState<string | null>(null);
  const [rfcActivo, setRfcActivo] = useState<string>('');
  const [esDemo, setEsDemo] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);

  // Alta rápida de empresa directamente desde Onboarding
  const [mostrarAltaRapida, setMostrarAltaRapida] = useState(false);
  const [nuevoRfc, setNuevoRfc] = useState('');
  const [nuevaRazon, setNuevaRazon] = useState('');
  const [nuevoRegimen, setNuevoRegimen] = useState('601');
  const [creandoEmpresa, setCreandoEmpresa] = useState(false);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const entityId = activa;
      setEntityIdActiva(entityId);
      const entidadObj = entities.find((e) => e.id === entityId);
      setRfcActivo(entidadObj?.rfc ?? '');

      const [sat, cuentas, porDefecto, cfdis, clasificados, apertura] = await Promise.all([
        loadSatSetup(orgId).catch(() => null),
        entityId
          ? sb
              .from('chart_of_accounts')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', orgId)
              .eq('legal_entity_id', entityId)
              .eq('is_active', true)
          : Promise.resolve({ count: 0 }),
        entityId
          ? sb.from('cuenta_por_defecto').select('id', { count: 'exact', head: true }).eq('legal_entity_id', entityId)
          : Promise.resolve({ count: 0 }),
        entityId
          ? sb
              .from('cfdi_documents')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', orgId)
              .eq('legal_entity_id', entityId)
          : Promise.resolve({ count: 0 }),
        entityId
          ? sb
              .from('cfdi_documents')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', orgId)
              .eq('legal_entity_id', entityId)
              .eq('classification_status', 'confirmed')
          : Promise.resolve({ count: 0 }),
        entityId ? buscarAperturaExistente(entityId).catch(() => null) : Promise.resolve(null),
      ]);

      const demo = sat?.demo_mode === true;
      setEsDemo(demo);
      const satOk = sat !== null && sat.needs_setup === false;
      const totalCfdis = cfdis.count ?? 0;
      const totalClasificados = clasificados.count ?? 0;
      const hayCfdi = totalCfdis > 0;
      const hayClasificado = totalClasificados > 0;
      const cuentasCount = cuentas.count ?? 0;
      const porDefectoCount = porDefecto.count ?? 0;

      const hitoEmpresa: Hito = {
        id: 'empresa',
        titulo: 'Tu primera empresa',
        valor: 'Da de alta el RFC para operar todo sobre la empresa correcta.',
        pasos: [
          {
            detalle: entityId
              ? `Empresa activa: ${entidadObj?.legal_name ?? entidadObj?.rfc ?? 'Registrada'}`
              : 'Registra el RFC, razón social y régimen fiscal.',
            ruta: entityId ? '/configuracion/empresas' : '/clientes/nuevo',
            accion: entityId ? 'Ver empresas' : 'Alta completa',
            completado: entityId !== null,
            detalleEstado: entityId ? `RFC ${entidadObj?.rfc ?? 'activo'}` : 'Pendiente',
          },
        ],
        completado: entityId !== null,
      };

      const hitoNumeros: Hito = {
        id: 'numeros',
        titulo: 'Tus primeros comprobantes',
        valor: 'Descarga por período del SAT o sube tus XML/ZIP de forma directa.',
        pasos: [
          {
            detalle: 'Conecta e.firma/CIEC o descarga por período.',
            ruta: satOk ? '/contabilidad/bandeja-cfdi' : '/inicio/configuracion-sat',
            accion: satOk ? 'Descarga SAT' : 'Conectar SAT',
            completado: satOk,
            detalleEstado: demo ? 'Modo demo activo' : satOk ? 'SAT configurado' : 'Opcional si subes XML',
          },
          {
            detalle: 'Sube XML o ZIP directo desde Facturas.',
            ruta: '/facturas?importar=1',
            accion: 'Subir XML / ZIP',
            completado: hayCfdi,
            detalleEstado: hayCfdi ? `${totalCfdis} CFDI(s) importado(s)` : '0 CFDI(s) aún',
          },
        ],
        completado: hayCfdi,
      };

      const hitoReporte: Hito = {
        id: 'reporte',
        titulo: 'Primer CFDI clasificado',
        valor: 'Clasifica tu primer comprobante y deja listo el catálogo para el cálculo mensual.',
        pasos: [
          {
            detalle: 'Clasifica y confirma tu primer CFDI.',
            ruta: hayCfdi ? '/facturas' : '/contabilidad/bandeja-inteligente',
            accion: hayCfdi ? 'Clasificar CFDI' : 'Probar demo',
            completado: hayClasificado,
            detalleEstado: hayClasificado ? `${totalClasificados} clasificado(s)` : 'Pendiente primer CFDI',
          },
          {
            detalle: 'Revisa catálogo y cuentas por defecto.',
            ruta: cuentasCount > 0 ? '/configuracion/cuentas-por-defecto' : '/plantillas',
            accion: cuentasCount > 0 ? 'Cuentas defecto' : 'Catálogo',
            completado: cuentasCount > 0 && porDefectoCount > 0,
            detalleEstado: `${cuentasCount} cuenta(s) · ${porDefectoCount} defecto`,
          },
          {
            detalle: 'Saldos iniciales (opcional para arranque).',
            ruta: '/contabilidad/apertura',
            accion: apertura ? 'Ver apertura' : 'Cargar saldos',
            completado: Boolean(apertura),
            detalleEstado: apertura ? `Cargada (${apertura.date})` : 'Opcional',
          },
        ],
        completado: hayClasificado,
      };

      setHitos([hitoEmpresa, hitoNumeros, hitoReporte]);
      if (!entityId) setMostrarAltaRapida(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const crearEmpresaRapida = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgId || !puedeCrear) return;
    const rfcNorm = nuevoRfc.trim().toUpperCase();
    if (!validarRfc(rfcNorm)) {
      setError('El RFC no tiene formato válido (12 caracteres moral o 13 física).');
      return;
    }
    if (nuevaRazon.trim().length < 3) {
      setError('Captura la razón social (mínimo 3 caracteres).');
      return;
    }
    setCreandoEmpresa(true);
    setError(null);
    setMensaje(null);
    try {
      const { data: newId, error: rpcErr } = await getSupabase().rpc('create_onboarding_entity', {
        p_org: orgId,
        p_rfc: rfcNorm,
        p_name: nuevaRazon.trim(),
        p_regime: nuevoRegimen,
      });
      if (rpcErr) throw new Error(rpcErr.message);
      const id = String(newId ?? '');
      if (id) escribirEmpresaActiva(orgId, id);
      setNuevoRfc('');
      setNuevaRazon('');
      setMostrarAltaRapida(false);
      setMensaje(`Empresa ${rfcNorm} creada y seleccionada como activa. Siguiente paso: sube un XML o conecta el SAT.`);
      await cargar();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la empresa.');
    } finally {
      setCreandoEmpresa(false);
    }
  };

  const completados = hitos.filter((h) => h.completado).length;

  return (
    <main className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-label-xs font-semibold uppercase tracking-wider text-secondary">Primeros pasos</p>
          <h1 className="font-headline-xl font-bold">Empieza por tu primer CFDI clasificado</h1>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            Crea tu empresa, sube XML o descarga del SAT y confirma tu primera clasificación en minutos.
            {rfcActivo ? ` Empresa activa: ${rfcActivo}.` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/contabilidad/bandeja-inteligente"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-outline-variant px-3 font-label-sm font-semibold text-on-surface hover:bg-surface-container-low"
          >
            <Sparkles size={14} className="text-secondary" /> Probar demo con reglas
          </Link>
          <Button size="sm" variant="secondary" disabled={cargando} onClick={() => void cargar()}>
            {cargando ? 'Comprobando…' : 'Actualizar'}
          </Button>
        </div>
      </header>

      {error && (
        <p role="alert" className="rounded-lg bg-rose-50 p-3 font-body-sm text-rose-800">
          {error}
        </p>
      )}
      {mensaje && (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 font-body-sm text-emerald-800">
          {mensaje}
        </p>
      )}
      {cargando && <p className="font-body-sm text-on-surface-variant">Comprobando la configuración…</p>}

      {!cargando && (
        <div className="flex flex-wrap items-center gap-2 border-y border-outline-variant py-4">
          {hitos.map((h) => (
            <span
              key={h.id}
              aria-hidden="true"
              className={`h-1.5 w-14 rounded-full ${h.completado ? 'bg-secondary' : 'bg-surface-container-high'}`}
            />
          ))}
          <p className="w-full font-label-xs text-on-surface-variant">
            {completados === hitos.length && hitos.length > 0
              ? '¡Listo! Ya clasificaste tu primer CFDI y tu empresa está operando.'
              : `${completados} de ${hitos.length} hitos completados · continúa para lograr tu primer CFDI clasificado`}
          </p>
        </div>
      )}

      {/* Alta rápida de empresa nueva cuando aún no hay RFC o se quiere crear otra */}
      {!cargando && puedeCrear && (!entityIdActiva || mostrarAltaRapida) && !esDemo && (
        <section
          aria-label="Alta rápida de empresa"
          className="rounded-xl border border-primary/30 bg-surface-container-lowest p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-headline-sm">Alta rápida de empresa</h2>
              <p className="font-body-sm text-on-surface-variant">
                Solo necesitas RFC, razón social y régimen fiscal para empezar a subir y clasificar comprobantes.
              </p>
            </div>
            {entityIdActiva && (
              <Button size="sm" variant="secondary" onClick={() => setMostrarAltaRapida(false)}>
                Ocultar
              </Button>
            )}
          </div>
          <form onSubmit={(e) => void crearEmpresaRapida(e)} className="grid gap-3 sm:grid-cols-4 sm:items-end">
            <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
              RFC *
              <input
                required
                maxLength={13}
                value={nuevoRfc}
                onChange={(e) => setNuevoRfc(e.target.value.toUpperCase())}
                placeholder="EKU9003173C9"
                className="h-10 rounded-lg border border-outline-variant bg-surface px-3 font-mono text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant sm:col-span-2">
              Razón social *
              <input
                required
                value={nuevaRazon}
                onChange={(e) => setNuevaRazon(e.target.value)}
                placeholder="Mi Empresa SA de CV"
                className="h-10 rounded-lg border border-outline-variant bg-surface px-3 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
              Régimen *
              <select
                value={nuevoRegimen}
                onChange={(e) => setNuevoRegimen(e.target.value)}
                className="h-10 rounded-lg border border-outline-variant bg-surface px-2 text-sm"
              >
                {REGIMENES_RAPIDOS.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-4">
              <Button type="submit" variant="primary" disabled={creandoEmpresa}>
                <Plus size={14} className="mr-1" />
                {creandoEmpresa ? 'Creando empresa…' : 'Crear empresa y activar'}
              </Button>
              <Link to="/clientes/nuevo" className="font-label-xs text-primary hover:underline">
                ¿Prefieres capturar ficha fiscal completa?
              </Link>
            </div>
          </form>
        </section>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        {hitos.map((h, index) => {
          const Icono = ICONO_HITO[h.id] ?? Building2;
          return (
            <article key={h.id} className="flex min-w-0 flex-col rounded-xl border border-outline-variant bg-surface-container-lowest p-5">
              <div className="mb-4 flex items-center justify-between">
                <span className="font-data-mono-sm text-secondary">{String(index + 1).padStart(2, '0')}</span>
                <Icono size={26} className="text-secondary" aria-hidden="true" />
              </div>
              <h2 className="font-headline-sm">{h.titulo}</h2>
              <p className="mt-1 font-body-sm text-on-surface-variant">{h.valor}</p>
              <ul className="mt-4 space-y-2">
                {h.pasos.map((p, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 rounded-lg bg-surface-container-low px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-body-sm text-on-surface">{p.detalle}</p>
                      <p className={`font-label-xs ${p.completado ? 'text-emerald-700' : 'text-on-surface-variant'}`}>
                        {p.completado ? '✓ ' : ''}
                        {p.detalleEstado}
                      </p>
                    </div>
                    <Link className="shrink-0 font-label-sm font-semibold text-secondary hover:underline" to={p.ruta}>
                      {p.accion} →
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex items-center justify-between pt-4">
                <Badge variant={h.completado ? 'success' : 'warning'} size="sm">
                  {h.completado ? '✓ Completado' : 'Pendiente'}
                </Badge>
                {h.id === 'empresa' && entityIdActiva && puedeCrear && !mostrarAltaRapida && !esDemo && (
                  <button
                    type="button"
                    onClick={() => setMostrarAltaRapida(true)}
                    className="font-label-xs text-primary hover:underline"
                  >
                    + Otra empresa
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="flex gap-2 rounded-xl border-l-4 border-secondary bg-surface-container-low p-3">
        <LockKeyhole size={20} className="mt-0.5 shrink-0 text-secondary" aria-hidden="true" />
        <p className="font-body-sm text-on-surface-variant">
          No necesitas compartir contraseñas fiscales. La información de tu empresa y tus comprobantes se mantiene protegida dentro de tu cuenta.
        </p>
      </div>
    </main>
  );
}
