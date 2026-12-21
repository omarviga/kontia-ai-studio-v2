// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
import {ExpenseFromCfdi} from '../components/gastos/ExpenseFromCfdi';
import {TravelValidationPanel,type GenerarPolizaViaticoEntrada} from '../components/gastos/TravelValidationPanel';
/**
 * KONTIA — Gastos & Viáticos

 * ---------------------------------------------------------------------------
 * Dos pestañas:
 *   · Gastos: alta con IVA automático, flujo borrador → aprobado → reembolsado / rechazado.
 *   · Viáticos: destino, fechas y conceptos; la validación muestra EXCESOS contra los topes
 *     (alimentos 750/día, hospedaje 2.500/noche, km 3,50) antes de aprobar.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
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
import {
  CATEGORIAS_GASTO,
  cambiarEstadoGasto,
  calcularTotalesGasto,
  crearGasto,
  crearViatico,
  diasViatico,
  dineroGasto,
  listarGastos,
  resumenGastos,
  validarViatico,
  type CategoriaGasto,
  type ComprobanteTipo,
  type Gasto,
  type Viatico,
} from '@/kontia/services/gastosService';
import { AnticiposPanel } from '@/kontia/components/gastos/AnticiposPanel';
import { ComprobacionesPanel } from '@/kontia/components/gastos/ComprobacionesPanel';
import {
  generarPolizaViaticoCfdi,
  guardarAsignacionViajero,
} from '@/kontia/services/viaticosDesdeCfdi';


type Pestana = 'gastos' | 'viaticos' | 'comprobaciones' | 'anticipos';

interface CuentaOpcion {
  id: string;
  codigo: string;
  nombre: string;
}

const COMPROBANTES: Array<{ valor: ComprobanteTipo; etiqueta: string }> = [
  { valor: 'cfdi', etiqueta: 'CFDI (requiere revisión fiscal)' },
  { valor: 'ticket', etiqueta: 'Ticket (no deducible)' },
  { valor: 'extranjero', etiqueta: 'Comprobante extranjero' },
  { valor: 'sin_comprobante', etiqueta: 'Sin comprobante' },
];

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

const ETIQUETA_CATEGORIA: Record<CategoriaGasto, string> = {
  operativo: 'Operativo',
  administrativo: 'Administrativo',
  ventas: 'Ventas',
  viaticos: 'Viáticos',
  otros: 'Otros',
};

export function GastosPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const userId = null; // se resuelve en el servicio mediante la sesión; aquí no se necesita
  const [seleccionEntidad,setSeleccionEntidad]=useState('');
  const [entidadesDisponibles,setEntidadesDisponibles]=useState<Array<{id:string;legal_name:string}>>([]);
  const cargaActual=useRef(0);
  const contextoCarga=useRef('');
  contextoCarga.current=(orgId??'')+':'+seleccionEntidad;
  const [entidadId, setEntidadId] = useState<string | null>(null);
  const [gastos, setGastos] = useState<Gasto[]>([]);
  const [viaticos, setViaticos] = useState<Viatico[]>([]);
  const [pestana, setPestana] = useState<Pestana>('gastos');
  const [cuentas, setCuentas] = useState<CuentaOpcion[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [subtotalForm, setSubtotalForm] = useState(0);
  const [previewViatico, setPreviewViatico] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if(contextoCarga.current!==(orgId??'')+':'+seleccionEntidad)return;
    const version=++cargaActual.current;
    if (!orgId) {
      setGastos([]);
      setViaticos([]);
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      if(version!==cargaActual.current)return;
      setEntidadesDisponibles(entities);
      const ent = String(entities.find(e=>e.id===seleccionEntidad)?.id ?? entities.find(e=>e.id===activa)?.id ?? entities[0]?.id ?? '');
      setEntidadId(ent || null);
      if (!ent) {
        setGastos([]);
        setViaticos([]);
        return;
      }
      const { data: cuentasData, error: errorCuentas } = await getSupabase()
        .from('chart_of_accounts')
        .select('id, account_code, account_name, account_type')
        .eq('legal_entity_id', ent)
        .eq('is_active', true)
        .in('account_type', ['expense', 'cost'])
        .order('account_code', { ascending: true });
      if(version!==cargaActual.current)return;
      if(errorCuentas)throw errorCuentas;
      setCuentas(
        (cuentasData ?? []).map((c) => ({
          id: String(c.id),
          codigo: String(c.account_code),
          nombre: String(c.account_name),
        }))
      );
      const datos = await listarGastos(orgId, ent);
      if(version!==cargaActual.current)return;
      setGastos(datos.gastos);
      setViaticos(datos.viaticos);
    } catch (e) {
      if(version===cargaActual.current)setError((e as Error).message);
    } finally {
      if(version===cargaActual.current)setCargando(false);
    }
  }, [orgId,seleccionEntidad]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const resumen = useMemo(() => resumenGastos(gastos), [gastos]);
  const viaticosPorGasto = useMemo(
    () => new Map(viaticos.map((v) => [v.expenseId, v])),
    [viaticos]
  );

  const totalesForm = calcularTotalesGasto(subtotalForm);

  const guardarGasto = async (form: FormData) => {
    if (!orgId || !entidadId) return;
    try {
      setError(null);
      await crearGasto({
        organizationId: orgId,
        legalEntityId: entidadId,
        fecha: String(form.get('fecha') ?? ''),
        categoria: String(form.get('categoria') ?? 'operativo') as CategoriaGasto,
        proveedorRfc: String(form.get('proveedorRfc') ?? '') || undefined,
        proveedorNombre: String(form.get('proveedorNombre') ?? '') || undefined,
        descripcion: String(form.get('descripcion') ?? ''),
        subtotal: Number(form.get('subtotal') ?? 0),
        formaPago: String(form.get('formaPago') ?? '') || undefined,
        userId: userId ?? undefined,
        colaboradorNombre: String(form.get('colaborador') ?? '') || undefined,
        comprobanteTipo: String(form.get('comprobanteTipo') ?? 'cfdi') as ComprobanteTipo,
        cuentaId: String(form.get('cuentaId') ?? '') || undefined,
      });
      setAviso('Gasto registrado en borrador.');
      setMostrarForm(false);
      setSubtotalForm(0);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const guardarViatico = async (form: FormData) => {
    if (!orgId || !entidadId) return;
    try {
      setError(null);
      const entrada = {
        organizationId: orgId,
        legalEntityId: entidadId,
        fecha: String(form.get('fecha') ?? ''),
        descripcion: String(form.get('descripcion') ?? ''),
        destino: String(form.get('destino') ?? ''),
        fechaInicio: String(form.get('fechaInicio') ?? ''),
        fechaFin: String(form.get('fechaFin') ?? ''),
        transporte: Number(form.get('transporte') ?? 0),
        hospedaje: Number(form.get('hospedaje') ?? 0),
        alimentos: Number(form.get('alimentos') ?? 0),
        otros: Number(form.get('otros') ?? 0),
        km: Number(form.get('km') ?? 0) || null,
        tarifaKm: Number(form.get('tarifaKm') ?? 0),
      };
      const { validacion } = await crearViatico(entrada);
      setAviso(
        `Viático registrado por ${dineroGasto(validacion.total)}` +
          (validacion.excesos.length > 0
            ? ` · ${validacion.excesos.length} exceso(s) de política para revisar`
            : '')
      );
      setMostrarForm(false);
      setPreviewViatico(null);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const generarPolizaViatico = async (e: GenerarPolizaViaticoEntrada) => {
    if (!orgId || !entidadId) throw new Error('Selecciona primero una entidad.');
    const { data: doc, error: errDoc } = await getSupabase()
      .from('cfdi_documents')
      .select('id')
      .eq('legal_entity_id', entidadId)
      .eq('uuid', e.p_cfdiUuid)
      .maybeSingle();
    if (errDoc) throw new Error(errDoc.message);
    if (!doc) throw new Error('El CFDI no existe en esta entidad.');
    await guardarAsignacionViajero({
      organizationId: orgId,
      legalEntityId: entidadId,
      cfdiDocumentId: String(doc.id),
      viajeroNombre: e.viajeroNombre,
      relacion: e.relacion,
      employeeId: e.employeeId,
    });
    const resultado = await generarPolizaViaticoCfdi({
      organizationId: orgId,
      legalEntityId: entidadId,
      cfdiDocumentId: String(doc.id),
      distanciaKm: e.distanciaKm,
    });
    setAviso('Póliza contable de viáticos generada en borrador.');
    return { lineas: resultado.lineas, chequeo: resultado.chequeo };
  };

  const cambiar = async (g: Gasto, hacia: 'aprobado' | 'rechazado') => {
    if (!orgId) return;
    try {
      setError(null);
      await cambiarEstadoGasto({
        organizationId: orgId,
        gastoId: g.id,
        desde: g.estado,
        hacia,
        motivoRechazo: hacia === 'rechazado' ? 'Rechazado desde la pantalla de gastos' : undefined,
      });
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const previsualizarViatico = (form: FormData) => {
    const validacion = validarViatico({
      fechaInicio: String(form.get('fechaInicio') ?? ''),
      fechaFin: String(form.get('fechaFin') ?? ''),
      transporte: Number(form.get('transporte') ?? 0),
      hospedaje: Number(form.get('hospedaje') ?? 0),
      alimentos: Number(form.get('alimentos') ?? 0),
      otros: Number(form.get('otros') ?? 0),
      km: Number(form.get('km') ?? 0) || null,
      tarifaKm: Number(form.get('tarifaKm') ?? 0),
    });
    const dias = diasViatico(
      String(form.get('fechaInicio') ?? ''),
      String(form.get('fechaFin') ?? '')
    );
    setPreviewViatico(
      `${dias} día(s) · total ${dineroGasto(validacion.total)}` +
        (validacion.excesos.length === 0
          ? ' · dentro de política'
          : ` · excesos: ${validacion.excesos.map((e) => `${e.concepto} ${dineroGasto(e.exceso)}`).join(', ')}`)
    );
  };

  return (
    <InvoiceSummaryScope organization={orgId} entity={entidadId} uuids={gastos.map(g=>g.cfdiUuid)}><div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-md font-bold">Gastos & Viáticos</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            {pestana === 'viaticos'
              ? 'Revisión fiscal y póliza borrador de los CFDI de viáticos recibidos en la bandeja.'
              : 'Gasto con desglose de IVA y flujo de aprobación. Los viáticos se validan contra la política de topes: se avisa del exceso, no se esconde.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['gastos', 'Gastos'],
              ['viaticos', 'Viáticos'],
              ['comprobaciones', 'Comprobaciones'],
              ['anticipos', 'Anticipos'],
            ] as Array<[Pestana, string]>
          ).map(([p, etiqueta]) => (
            <Button
              key={p}
              variant={pestana === p ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setPestana(p)}
            >
              {etiqueta}
            </Button>
          ))}
          {pestana === 'gastos' && (
            <Button variant="secondary" size="sm" onClick={() => setMostrarForm((v) => !v)}>
              Nuevo gasto
            </Button>
          )}
        </div>
      </header>

      <label className="block mt-4 font-label-sm">Entidad legal<select className={INPUT} value={entidadId??''} onChange={e=>{++cargaActual.current;setSeleccionEntidad(e.target.value);setEntidadId(null);setGastos([]);setViaticos([]);setCuentas([]);setMostrarForm(false);setAviso(null);setPreviewViatico(null);}}>{entidadesDisponibles.map(e=><option key={e.id} value={e.id}>{e.legal_name}</option>)}</select></label>
      {error && (
        <p className="mt-3 rounded-xl border border-error-container bg-error-container/40 p-space-sm font-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {aviso && (
        <p className="mt-3 rounded-xl border border-emerald-700 bg-emerald-500/10 p-space-sm font-body-sm">
          {aviso}
        </p>
      )}

      {pestana !== 'viaticos' && (
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { etiqueta: 'Total gastos', valor: dineroGasto(resumen.total) },
            { etiqueta: 'Por aprobar', valor: dineroGasto(resumen.porAprobar) },
            { etiqueta: 'Aprobados', valor: dineroGasto(resumen.aprobado) },
            { etiqueta: 'Reembolsados', valor: dineroGasto(resumen.reembolsado) },
          ].map((c) => (
            <div key={c.etiqueta} className="rounded-xl border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                {c.etiqueta}
              </p>
              <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
            </div>
          ))}
        </div>
      )}

      {/* Encargo 2026-12-10: el formulario genérico de Gastos NO se monta en
          Viáticos. Antes se renderizaba en ambas pestañas y arrastraba un CFDI
          que no era viático. Viáticos usa solo sus propios componentes. */}
      {pestana === 'gastos' && orgId && entidadId && <ExpenseFromCfdi key={orgId+':'+entidadId} organization={orgId} entity={entidadId} onSaved={()=>void cargar()}/>}
      {pestana === 'viaticos' && entidadId && (
        <TravelValidationPanel
          key={entidadId}
          entity={entidadId}
          organization={orgId}
          trips={viaticos}
          onGenerarPoliza={generarPolizaViatico}
        />
      )}
      {mostrarForm && pestana === 'gastos' && (
        <form
          className="mt-4 rounded-xl border border-outline-variant p-space-md"
          onSubmit={(e) => {
            e.preventDefault();
            void guardarGasto(new FormData(e.currentTarget));
          }}
        >
          <p className="font-label-md font-semibold">Nuevo gasto</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs">
              Fecha
              <input
                name="fecha"
                type="date"
                defaultValue={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}
                className={INPUT}
              />
            </label>
            <label className="font-label-xs">
              Categoría
              <select name="categoria" className={INPUT} defaultValue="operativo">
                {CATEGORIAS_GASTO.map((c) => (
                  <option key={c} value={c}>
                    {ETIQUETA_CATEGORIA[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              Forma de pago
              <select name="formaPago" className={INPUT} defaultValue="Transferencia">
                <option>Transferencia</option>
                <option>Efectivo</option>
                <option>Tarjeta de crédito</option>
                <option>Tarjeta de débito</option>
              </select>
            </label>
            <label className="font-label-xs">
              Colaborador
              <input name="colaborador" placeholder="Quién hizo el gasto" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Comprobante
              <select name="comprobanteTipo" className={INPUT} defaultValue="cfdi">
                {COMPROBANTES.map((c) => (
                  <option key={c.valor} value={c.valor}>
                    {c.etiqueta}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              Cuenta contable
              <select name="cuentaId" className={INPUT} defaultValue="">
                <option value="">Sin cuenta (no contabilizable)</option>
                {cuentas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.codigo} · {c.nombre}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              RFC proveedor
              <input name="proveedorRfc" placeholder="Opcional" className={INPUT} />
            </label>
            <label className="font-label-xs md:col-span-2">
              Proveedor
              <input name="proveedorNombre" placeholder="Opcional" className={INPUT} />
            </label>
            <label className="font-label-xs md:col-span-3">
              Descripción
              <input name="descripcion" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Subtotal (sin IVA)
              <input
                name="subtotal"
                type="number"
                step="0.01"
                min="0"
                required
                className={INPUT}
                onChange={(e) => setSubtotalForm(Number(e.target.value))}
              />
            </label>
            <div className="font-label-xs">
              IVA 16 % (automático)
              <p className="mt-1 font-body-sm tabular-nums">{dineroGasto(totalesForm.iva)}</p>
            </div>
            <div className="font-label-xs">
              Total
              <p className="mt-1 font-body-sm font-semibold tabular-nums">
                {dineroGasto(totalesForm.total)}
              </p>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Guardar gasto
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMostrarForm(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {pestana === 'viaticos' && (
        <details className="mt-4 rounded-xl border border-outline-variant bg-surface-container-lowest">
          <summary className="cursor-pointer select-none px-4 py-3 font-label-md font-semibold text-on-surface-variant">
            Captura rápida de viático manual (gastos sin CFDI)
          </summary>
          <form
            className="border-t border-outline-variant p-space-md"
            onSubmit={(e) => {
              e.preventDefault();
              void guardarViatico(new FormData(e.currentTarget));
            }}
            onChange={(e) => previsualizarViatico(new FormData(e.currentTarget))}
          >
            <p className="font-label-md font-semibold">Registro manual de viático</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs">
              Fecha del gasto
              <input
                name="fecha"
                type="date"
                defaultValue={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}
                className={INPUT}
              />
            </label>
            <label className="font-label-xs">
              Destino
              <input name="destino" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Descripción
              <input name="descripcion" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Inicio
              <input name="fechaInicio" type="date" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Fin
              <input name="fechaFin" type="date" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Transporte
              <input name="transporte" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Hospedaje
              <input name="hospedaje" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Alimentos
              <input name="alimentos" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Otros
              <input name="otros" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Km
              <input name="km" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Tarifa por km
              <input name="tarifaKm" type="number" step="0.0001" min="0" defaultValue="3.5" className={INPUT} />
            </label>
          </div>
          {previewViatico && (
            <p className="mt-3 rounded-lg border border-outline-variant bg-surface-container-low p-space-sm font-body-sm">
              {previewViatico}
            </p>
          )}
          <p className="mt-2 font-label-xs text-on-surface-variant">
            Política interna del presupuesto: alimentos $750/día · hospedaje $2,500/noche · km $3.50. No acredita límites fiscales diarios.
          </p>
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Guardar viático
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={(e) => {
                const detalle = (e.currentTarget as HTMLButtonElement).closest('details');
                if (detalle) detalle.open = false;
              }}
            >
              Cancelar
            </Button>
          </div>
          </form>
        </details>
      )}

      {pestana === 'comprobaciones' && orgId && entidadId && (
        <div className="mt-6">
          <ComprobacionesPanel
            key={`${orgId}:${entidadId}`}
            organizationId={orgId}
            legalEntityId={entidadId}
            gastos={gastos}
            onChanged={() => void cargar()}
          />
        </div>
      )}

      {pestana === 'anticipos' && orgId && entidadId && (
        <div className="mt-6">
          <AnticiposPanel
            organizationId={orgId}
            legalEntityId={entidadId}
            onChanged={() => void cargar()}
          />
        </div>
      )}

      {pestana === 'gastos' || pestana === 'viaticos' ? (
      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="flex items-center justify-between bg-surface-container-high px-3 py-2">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            {pestana === 'gastos' ? 'Gastos' : 'Viáticos'}
          </p>
          <p className="font-label-xs text-on-surface-variant">
            {pestana === 'gastos' ? `${gastos.length} registro(s)` : `${viaticos.length} registro(s)`}
          </p>
        </div>
        {cargando ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        ) : pestana === 'gastos' && gastos.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin gastos todavía. Registra el primero con «Nuevo gasto».
          </p>
        ) : pestana === 'viaticos' && viaticos.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin viáticos manuales. Los viáticos se derivan de los CFDI recibidos en la bandeja.
          </p>
        ) : pestana === 'gastos' ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[10%]">Fecha</TableHead>
                <TableHead className="w-[12%] hidden sm:table-cell">Categoría</TableHead>
                <TableHead className="w-[24%]">Descripción</TableHead>
                <TableHead className="w-[11%] text-right">Subtotal</TableHead>
                <TableHead className="w-[9%] text-right hidden md:table-cell">IVA acred.</TableHead>
                <TableHead className="w-[11%] text-right">Total</TableHead>
                <TableHead className="w-[10%]">Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {gastos.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="tabular-nums">{g.fecha}</TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="neutral" size="sm">
                      {ETIQUETA_CATEGORIA[g.categoria]}
                    </Badge>
                  </TableCell>
                  <TableCell className="truncate" title={g.descripcion}>
                    {g.cfdiUuid?<><InvoiceIdentity uuid={g.cfdiUuid}/><details className="text-xs"><summary>Descripción del gasto</summary>{g.descripcion}</details></>:g.descripcion}
                    <span className="block font-label-xs">Cuenta: {g.cuentaId?(cuentas.find(c=>c.id===g.cuentaId)?.codigo??g.cuentaId):'Sin asignar'}</span>
                    {g.proveedorNombre ? (
                      <span className="block font-label-xs text-on-surface-variant">
                        {g.proveedorNombre}
                      </span>
                    ) : null}
                    {!g.deducible && (
                      <Badge variant="warning" size="sm">
                        {g.sourceCfdiGroupId?'Deducción no aplicada':'no deducible'}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{dineroGasto(g.subtotal)}</TableCell>
                  <TableCell className="text-right tabular-nums hidden md:table-cell">
                    {dineroGasto(g.ivaAcreditable)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">
                    {dineroGasto(g.total)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        g.estado === 'aprobado'
                          ? 'success'
                          : g.estado === 'rechazado'
                            ? 'danger'
                            : g.estado === 'reembolsado'
                              ? 'info'
                              : 'warning'
                      }
                      size="sm"
                    >
                      {g.estado}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[20%]">Destino</TableHead>
                <TableHead className="w-[18%]">Fechas</TableHead>
                <TableHead className="w-[10%] text-right">Días</TableHead>
                <TableHead className="w-[12%] text-right hidden md:table-cell">Transporte</TableHead>
                <TableHead className="w-[12%] text-right hidden md:table-cell">Hospedaje</TableHead>
                <TableHead className="w-[12%] text-right hidden md:table-cell">Alimentos</TableHead>
                <TableHead className="w-[16%]">Política</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {viaticos.map((v) => {
                const validacion = validarViatico({
                  fechaInicio: v.fechaInicio,
                  fechaFin: v.fechaFin,
                  transporte: v.transporte,
                  hospedaje: v.hospedaje,
                  alimentos: v.alimentos,
                  otros: v.otros,
                  km: v.km,
                  tarifaKm: v.tarifaKm,
                });
                return (
                  <TableRow key={v.id}>
                    <TableCell className="truncate" title={v.destino}>
                      {v.destino}
                      {viaticosPorGasto.get(v.expenseId) ? null : null}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {v.fechaInicio} → {v.fechaFin}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{validacion.dias}</TableCell>
                    <TableCell className="text-right tabular-nums hidden md:table-cell">
                      {dineroGasto(v.transporte)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums hidden md:table-cell">
                      {dineroGasto(v.hospedaje)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums hidden md:table-cell">
                      {dineroGasto(v.alimentos)}
                    </TableCell>
                    <TableCell>
                      {validacion.excesos.length === 0 ? (
                        <Badge variant="success" size="sm">
                          Sin exceso presupuestario
                        </Badge>
                      ) : (
                        <Badge variant="warning" size="sm">
                          {validacion.excesos.length} exceso(s)
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
      ) : null}
    </div></InvoiceSummaryScope>
  );
}

