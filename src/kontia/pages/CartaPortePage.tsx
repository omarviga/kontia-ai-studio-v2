// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Carta Porte 3.1: rastreo y validación del complemento
 * ---------------------------------------------------------------------------
 * Esta pantalla ANALIZA los CFDI de tipo I y T ya importados y valida su
 * complemento Carta Porte 3.1 (V1–V30). NO timbra CFDI (ADR-001), NO
 * presenta nada al SAT ni a ninguna autoridad y NO contabiliza nada.
 *
 * La validación es FORMAL/ESTRUCTURAL: no acredita la vigencia de permisos,
 * licencias o pólizas, ni el registro del IdCCP ante el SAT.
 *
 * El CFDI de traslado (tipo T) hoy está excluido de la UI de facturas
 * (FacturasEmitidasPage filtra I/E): este módulo consulta `cfdi_documents`
 * directamente para I y T y no toca esos filtros. La importación de tipo T
 * por UI queda fuera de v1.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import {
  analizarCfdi,
  analizarPendientes,
  filasReporteCartaPorte,
  listarCfdisCartaPorte,
  type EstadoCartaPorte,
  type FilaCartaPorte,
} from '@/kontia/services/cartaPorteService';
import { descargarCsv } from '@/kontia/services/reportes/exportarReporte';

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm';
const btnPrimario = 'rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50';
const btnSecundario = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50';
const thCls = 'border-b border-slate-200 px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const tdCls = 'border-b border-slate-100 px-2 py-1.5 text-sm';

const ETIQUETA_ESTADO: Record<string, string> = {
  pendiente: 'Pendiente de análisis',
  valido: 'Válido',
  advertencias: 'Con advertencias',
  con_errores: 'Con errores',
  sin_complemento: 'Sin complemento',
  no_aplica: 'No aplica',
};

const ESTADO_CLASE: Record<string, string> = {
  pendiente: 'bg-slate-100 text-slate-700',
  valido: 'bg-emerald-100 text-emerald-800',
  advertencias: 'bg-amber-100 text-amber-800',
  con_errores: 'bg-red-100 text-red-800',
  sin_complemento: 'bg-slate-100 text-slate-700',
  no_aplica: 'bg-slate-100 text-slate-500',
};

export function CartaPortePage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;

  const [entidades, setEntidades] = useState<Array<{ id: string; rfc: string }>>([]);
  const [legalEntityId, setLegalEntityId] = useState('');
  const [tipoCfdi, setTipoCfdi] = useState('');
  const [estadoFiltro, setEstadoFiltro] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [filas, setFilas] = useState<FilaCartaPorte[]>([]);
  const [seleccionada, setSeleccionada] = useState<FilaCartaPorte | null>(null);
  const [cargando, setCargando] = useState(true);
  const [analizando, setAnalizando] = useState(false);
  const [analizandoUuid, setAnalizandoUuid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { data: ents } = await sb
        .from('legal_entities')
        .select('id,rfc')
        .eq('organization_id', orgId)
        .order('rfc');
      setEntidades((ents ?? []).map((e) => ({ id: String(e.id), rfc: String(e.rfc ?? '') })));
      const estado = estadoFiltro as EstadoCartaPorte | 'pendiente' | null;
      const lista = await listarCfdisCartaPorte(orgId, {
        legalEntityId: legalEntityId || null,
        tipoCfdi: (tipoCfdi || null) as 'I' | 'T' | null,
        estado: estado || null,
        desde: desde || null,
        hasta: hasta || null,
      });
      setFilas(lista);
      setSeleccionada((prev) => (prev ? lista.find((f) => f.cfdi.id === prev.cfdi.id) ?? null : null));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, legalEntityId, tipoCfdi, estadoFiltro, desde, hasta]);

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

  const analizarUna = conError(async (fila: FilaCartaPorte) => {
    if (!orgId) return;
    setAnalizandoUuid(fila.cfdi.uuid);
    try {
      const analisis = await analizarCfdi(fila.cfdi);
      setAviso(`CFDI ${fila.cfdi.uuid.slice(0, 8)}… analizado: ${ETIQUETA_ESTADO[analisis.estado]} (${analisis.errores} errores, ${analisis.advertencias} advertencias).`);
      await cargar();
    } finally {
      setAnalizandoUuid(null);
    }
  });

  const analizarTodos = conError(async () => {
    if (!orgId) return;
    setAnalizando(true);
    try {
      const r = await analizarPendientes(orgId, {
        legalEntityId: legalEntityId || null,
        tipoCfdi: (tipoCfdi || null) as 'I' | 'T' | null,
        desde: desde || null,
        hasta: hasta || null,
      });
      setAviso(
        `Analizados ${r.analizados} CFDI.` +
          (r.fallidos.length > 0
            ? ` ${r.fallidos.length} sin analizar (p. ej. ${r.fallidos[0].uuid.slice(0, 8)}…: ${r.fallidos[0].error})`
            : ''),
      );
      await cargar();
    } finally {
      setAnalizando(false);
    }
  });

  const exportar = () => {
    descargarCsv(filasReporteCartaPorte(filas), `carta-porte-${new Date().toISOString().slice(0, 10)}.csv`);
  };

  const resumen = {
    total: filas.length,
    validos: filas.filter((f) => f.analisis?.estado === 'valido').length,
    advertencias: filas.filter((f) => f.analisis?.estado === 'advertencias').length,
    errores: filas.filter((f) => f.analisis?.estado === 'con_errores').length,
    sinComplemento: filas.filter((f) => f.analisis?.estado === 'sin_complemento').length,
    pendientes: filas.filter((f) => !f.analisis || f.analisis.xmlHash !== f.cfdi.xmlHash).length,
  };

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold">Carta Porte 3.1</h1>
        <p className="text-sm text-slate-600">
          Rastreo y validación formal del complemento en los CFDI de ingreso (I) y traslado (T) ya importados.
          No se timbra, no se presenta nada al SAT y no se contabiliza nada.
        </p>
      </header>

      <aside className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900" role="note">
        <strong>Validación formal/estructural.</strong> Esta revisión comprueba que el complemento exista, esté
        bien formado y cuadre (versión 3.1, IdCCP, ubicaciones, pesos, distancias, medios y figuras).{' '}
        <strong>No acredita</strong> la vigencia de permisos, licencias o pólizas, <strong>ni</strong> el registro
        del IdCCP ante el SAT. Un traslado sin complemento es advertencia, no error: puede estar exceptuado
        (traslado local sin tramo federal, RMF 2.7.7.2.1, o vehículo ≤ C2 con tramo federal ≤ 30 km, RMF 2.7.7.2.8).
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
            <option value="">Todas</option>
            {entidades.map((e) => (
              <option key={e.id} value={e.id}>
                {e.rfc}
              </option>
            ))}
          </select>
        </label>
        <label className="w-28 text-xs font-medium text-slate-600">
          Tipo
          <select className={inputCls} value={tipoCfdi} onChange={(e) => setTipoCfdi(e.target.value)}>
            <option value="">I y T</option>
            <option value="I">Ingreso (I)</option>
            <option value="T">Traslado (T)</option>
          </select>
        </label>
        <label className="w-44 text-xs font-medium text-slate-600">
          Estado
          <select className={inputCls} value={estadoFiltro} onChange={(e) => setEstadoFiltro(e.target.value)}>
            <option value="">Todos</option>
            <option value="pendiente">Pendiente de análisis</option>
            <option value="valido">Válido</option>
            <option value="advertencias">Con advertencias</option>
            <option value="con_errores">Con errores</option>
            <option value="sin_complemento">Sin complemento</option>
          </select>
        </label>
        <label className="w-36 text-xs font-medium text-slate-600">
          Desde
          <input className={inputCls} type="date" value={desde} onChange={(e) => setDesde(e.target.value)} />
        </label>
        <label className="w-36 text-xs font-medium text-slate-600">
          Hasta
          <input className={inputCls} type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </label>
        <button className={btnPrimario} onClick={() => void analizarTodos()} disabled={analizando || cargando}>
          {analizando ? 'Analizando…' : 'Analizar pendientes'}
        </button>
        <button className={btnSecundario} onClick={exportar} disabled={filas.length === 0}>
          Exportar CSV
        </button>
      </section>

      <p className="text-sm text-slate-600">
        {resumen.total} CFDI · {resumen.validos} válidos · {resumen.advertencias} con advertencias ·{' '}
        {resumen.errores} con errores · {resumen.sinComplemento} sin complemento · {resumen.pendientes} pendientes
        de análisis.
      </p>

      {cargando ? (
        <p className="text-sm text-slate-600">Cargando CFDI…</p>
      ) : filas.length === 0 ? (
        <p className="text-sm text-slate-600">
          No hay CFDI de tipo I o T en el período. Recuerda: la importación de tipo T por UI queda fuera de v1;
          los traslados importados por otro medio aparecen aquí al analizarse.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={thCls}>UUID</th>
                <th className={thCls}>Tipo</th>
                <th className={thCls}>Emisión</th>
                <th className={thCls}>Emisor → Receptor</th>
                <th className={thCls}>Total</th>
                <th className={thCls}>Estado</th>
                <th className={thCls}>Err. / Adv.</th>
                <th className={thCls}>IdCCP</th>
                <th className={thCls}>Medios</th>
                <th className={thCls}></th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => {
                const estado = f.analisis ? f.analisis.estado : 'pendiente';
                const desactualizado = !!f.analisis && f.analisis.xmlHash !== f.cfdi.xmlHash;
                return (
                  <tr
                    key={f.cfdi.id}
                    onClick={() => setSeleccionada(f)}
                    className={`cursor-pointer hover:bg-slate-50 ${seleccionada?.cfdi.id === f.cfdi.id ? 'bg-teal-50' : ''}`}
                  >
                    <td className={tdCls} title={f.cfdi.uuid}>
                      {f.cfdi.uuid.slice(0, 8)}…
                    </td>
                    <td className={tdCls}>{f.cfdi.tipoCfdi}</td>
                    <td className={tdCls}>{f.cfdi.issueDate.slice(0, 10)}</td>
                    <td className={tdCls}>
                      {f.cfdi.issuerRfc} → {f.cfdi.receiverRfc}
                    </td>
                    <td className={tdCls}>
                      {f.cfdi.total.toLocaleString('es-MX', { style: 'currency', currency: f.cfdi.currency || 'MXN' })}
                    </td>
                    <td className={tdCls}>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ESTADO_CLASE[estado]}`}>
                        {ETIQUETA_ESTADO[estado]}
                        {desactualizado ? ' (XML cambiado)' : ''}
                      </span>
                    </td>
                    <td className={tdCls}>
                      {f.analisis ? `${f.analisis.errores} / ${f.analisis.advertencias}` : '—'}
                    </td>
                    <td className={tdCls} title={f.analisis?.idccp ?? ''}>
                      {f.analisis?.idccp ? `${f.analisis.idccp.slice(0, 8)}…` : '—'}
                    </td>
                    <td className={tdCls}>{f.analisis ? f.analisis.medios.join(' + ') || '—' : '—'}</td>
                    <td className={tdCls}>
                      <button
                        className={btnSecundario}
                        disabled={analizandoUuid === f.cfdi.uuid || !f.cfdi.xmlStoragePath}
                        title={f.cfdi.xmlStoragePath ? 'Analizar este CFDI' : 'Sin XML en Storage'}
                        onClick={(e) => {
                          e.stopPropagation();
                          void analizarUna(f);
                        }}
                      >
                        {analizandoUuid === f.cfdi.uuid ? 'Analizando…' : 'Analizar'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {seleccionada && (
        <section className="rounded-lg border border-slate-200 bg-white p-3">
          <h2 className="font-medium">
            Detalle del análisis — {seleccionada.cfdi.uuid.slice(0, 8)}… ({seleccionada.cfdi.tipoCfdi})
          </h2>
          {!seleccionada.analisis ? (
            <p className="mt-2 text-sm text-slate-600">
              Sin análisis todavía. Pulsa «Analizar» para descargar el XML de Storage y validar el complemento.
            </p>
          ) : seleccionada.analisis.hallazgos.length === 0 ? (
            <p className="mt-2 text-sm text-emerald-800">
              Sin hallazgos: el complemento está completo y cuadra (validación formal; no acredita permisos,
              licencias, pólizas ni el registro del IdCCP ante el SAT).
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {seleccionada.analisis.hallazgos.map((h, i) => (
                <li
                  key={`${h.codigo}-${i}`}
                  className={`rounded-lg border px-2.5 py-1.5 text-sm ${
                    h.severidad === 'error'
                      ? 'border-red-200 bg-red-50 text-red-900'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  <strong>
                    {h.codigo} · {h.severidad === 'error' ? 'Error' : 'Advertencia'}
                  </strong>
                  : {h.mensaje}
                  {h.ruta && <span className="block text-xs opacity-75">{h.ruta}</span>}
                </li>
              ))}
            </ul>
          )}
          {seleccionada.analisis && (
            <p className="mt-2 text-xs text-slate-500">
              Analizado en {seleccionada.analisis.analizadoEn.slice(0, 19).replace('T', ' ')}
              {seleccionada.analisis.versionCartaPorte
                ? ` · versión del complemento ${seleccionada.analisis.versionCartaPorte}`
                : ''}
              {seleccionada.analisis.transpInternac
                ? ` · transporte internacional: ${seleccionada.analisis.transpInternac}`
                : ''}
              {seleccionada.analisis.pesoBrutoTotal !== null
                ? ` · peso bruto total ${seleccionada.analisis.pesoBrutoTotal} kg`
                : ''}
              {seleccionada.analisis.totalDistRec !== null
                ? ` · distancia total ${seleccionada.analisis.totalDistRec} km`
                : ''}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
