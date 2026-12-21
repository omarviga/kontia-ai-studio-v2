// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Calendario fiscal
 * ---------------------------------------------------------------------------
 * Vista mensual y anual de obligaciones, con fecha calculada por régimen, obligación y día
 * inhábil. **Cada fecha viaja con la advertencia de verificación**: el calendario del SAT cambia.
 *
 * No presenta ni paga: muestra fechas, estado y dependencias para que el contador no llegue tarde.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { getSupabase } from '@/kontia/lib/supabase';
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
  ADVERTENCIA_VERIFICACION,
  REGIMENES,
  calendarioAnual,
  calendarioMensual,
  evaluarDependencias,
  recordatoriosDeCalendario,
  type Regimen,
} from '@/kontia/services/calendarioFiscalService';

const ESTADOS_CUMPLIDOS = ['presentada', 'pagada', 'no_aplica'];

const VARIANTE_ESTADO: Record<string, 'success' | 'warning' | 'danger' | 'info' | 'neutral'> = {
  pendiente: 'neutral',
  calculada: 'info',
  revisada: 'warning',
  presentada: 'success',
  pagada: 'success',
  no_aplica: 'neutral',
};

export function CalendarioPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [searchParams] = useSearchParams();
  const [periodo, setPeriodo] = useState(() => {
    const param = searchParams.get('periodo');
    return param && /^\d{4}-\d{2}$/.test(param) ? param : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  });
  const [regimen, setRegimen] = useState<Regimen>('601');
  const [incluirNomina, setIncluirNomina] = useState(false);
  const [vista, setVista] = useState<'mensual' | 'anual'>('mensual');
  const [entidad, setEntidad] = useState<{ id: string; rfc: string } | null>(null);
  /** Estado del domicilio fiscal (client_profiles): ajusta el vencimiento del ISN. */
  const [estado, setEstado] = useState<string | null>(null);
  const [estados, setEstados] = useState<Record<string, string>>({});
  const [cierreCompleto, setCierreCompleto] = useState(false);
  const [mesesCerrados, setMesesCerrados] = useState(0);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [anio, mes] = useMemo(() => periodo.split('-').map(Number), [periodo]);
  const hoy = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), []);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const ent = entities.find((e) => e.id === activa) ?? null;
      if (!ent) {
        setEntidad(null);
        setEstado(null);
        setEstados({});
        return;
      }
      setEntidad({ id: ent.id, rfc: ent.rfc });
      const { data: perfil } = await sb
        .from('client_profiles')
        .select('state')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(ent.id))
        .maybeSingle();
      setEstado(perfil?.state ? String(perfil.state) : null);

      const { data: filas } = await sb
        .from('tax_obligations')
        .select('obligation_key, status, period_month')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(ent.id))
        .eq('period_year', anio);
      const mapa: Record<string, string> = {};
      for (const f of filas ?? []) {
        if (Number(f.period_month) === mes) mapa[String(f.obligation_key)] = String(f.status);
      }
      setEstados(mapa);

      const { data: periodos } = await sb
        .from('fiscal_periods')
        .select('month, status')
        .eq('legal_entity_id', String(ent.id))
        .eq('fiscal_year', anio);
      setCierreCompleto((periodos ?? []).some((p) => Number(p.month) === mes && p.status === 'closed'));
      setMesesCerrados((periodos ?? []).filter((p) => p.status === 'closed').length);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, anio, mes]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const mensual = useMemo(
    () => calendarioMensual({ anio, mes, regimen, incluirNomina, estado }),
    [anio, mes, regimen, incluirNomina, estado]
  );
  const anual = useMemo(
    () => calendarioAnual({ anio, regimen, incluirNomina, estado }),
    [anio, regimen, incluirNomina, estado]
  );
  const recordatorios = useMemo(
    () =>
      recordatoriosDeCalendario({
        hoy,
        entradas: mensual.map((e) => ({ ...e, estado: estados[e.key] ?? 'pendiente' })),
      }),
    [mensual, estados, hoy]
  );

  const bloqueos = (key: string): string[] =>
    evaluarDependencias({
      key,
      estados,
      cierreContableCompleto: cierreCompleto,
      mesesCerrados,
    });

  if (!orgId) {
    return (
      <div className="space-y-5">
        <h1 className="font-headline-md font-bold">Calendario fiscal</h1>
        <p className="mt-2 font-body-sm text-on-surface-variant">
          Selecciona una empresa para ver su calendario.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="font-headline-md font-bold">Calendario fiscal</h1>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Fechas calculadas por régimen, obligación y día inhábil para {entidad?.rfc ?? 'la empresa'}.
          KONTIA no presenta ni paga declaraciones.
        </p>
      </header>

      <div
        className="mt-4 rounded-xl border border-amber-700/60 bg-amber-500/10 p-space-md"
        role="alert"
      >
        <p className="font-label-sm font-semibold text-amber-800">Advertencia de verificación</p>
        <p className="mt-1 font-body-sm text-amber-800">{ADVERTENCIA_VERIFICACION}</p>
        <p className="mt-1 font-label-xs text-amber-800">
          Días de suspensión del SAT: lista pendiente de actualización anual (FESTIVOS_SAT). Los
          festivos federales están cargados como datos para 2025–2027.
        </p>
      </div>

      <section className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-outline-variant p-space-md">
        <label className="font-label-xs uppercase tracking-wider text-on-surface-variant">
          Período
          <input
            type="month"
            value={periodo}
            onChange={(e) => setPeriodo(e.target.value || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7))}
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface"
          />
        </label>
        <label className="font-label-xs uppercase tracking-wider text-on-surface-variant">
          Régimen
          <select
            value={regimen}
            onChange={(e) => setRegimen(e.target.value as Regimen)}
            className="mt-1 block rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface"
          >
            {REGIMENES.map((r) => (
              <option key={r.clave} value={r.clave}>
                {r.clave} — {r.nombre}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 font-label-xs uppercase tracking-wider text-on-surface-variant">
          <input
            type="checkbox"
            checked={incluirNomina}
            onChange={(e) => setIncluirNomina(e.target.checked)}
          />
          Nómina (IMSS/INFONAVIT/ISN)
        </label>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={vista === 'mensual' ? 'primary' : 'outline'}
            onClick={() => setVista('mensual')}
          >
            Mensual
          </Button>
          <Button
            size="sm"
            variant={vista === 'anual' ? 'primary' : 'outline'}
            onClick={() => setVista('anual')}
          >
            Anual
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void cargar()} disabled={cargando}>
            Actualizar
          </Button>
        </div>
      </section>

      {error && (
        <p className="mt-3 font-body-sm text-rose-800" role="alert">
          {error}
        </p>
      )}

      {recordatorios.length > 0 && (
        <section className="mt-4 rounded-xl border border-rose-700/60 bg-rose-500/10 p-space-md">
          <p className="font-label-sm font-semibold text-rose-800">Recordatorios del período</p>
          <ul className="mt-1 space-y-1 font-body-sm text-rose-800">
            {recordatorios.map((r) => (
              <li key={r.key}>
                {r.tipo === 'vencida'
                  ? `Vencida hace ${Math.abs(r.dias)} día(s): ${r.nombre} (${r.dueDate}).`
                  : `Vence en ${r.dias} día(s): ${r.nombre} (${r.dueDate}).`}
              </li>
            ))}
          </ul>
        </section>
      )}

      {vista === 'mensual' ? (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Obligaciones de {periodo}
          </p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[30%]">Obligación</TableHead>
                  <TableHead className="w-[14%]">Vence</TableHead>
                  <TableHead className="w-[14%]">Estado</TableHead>
                  <TableHead className="w-[42%]">Dependencias / verificación</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {mensual.map((e) => {
                  const estado = estados[e.key] ?? 'pendiente';
                  const pendientes = bloqueos(e.key);
                  return (
                    <TableRow key={e.key}>
                      <TableCell>
                        <p className="font-body-sm font-semibold">{e.nombre}</p>
                        <p className="font-label-xs text-on-surface-variant">{e.fundamento}</p>
                      </TableCell>
                      <TableCell>
                        <p className="font-body-sm tabular-nums">{e.dueDate}</p>
                        <p className="font-label-xs text-amber-800">Verificar vigencia</p>
                      </TableCell>
                      <TableCell>
                        <Badge variant={VARIANTE_ESTADO[estado] ?? 'neutral'} size="sm">
                          {estado}
                        </Badge>
                        {ESTADOS_CUMPLIDOS.includes(estado) && (
                          <p className="mt-1 font-label-xs text-on-surface-variant">Cumplida</p>
                        )}
                      </TableCell>
                      <TableCell>
                        {pendientes.length === 0 ? (
                          <p className="font-label-xs text-on-surface-variant">
                            Sin dependencias pendientes. {ADVERTENCIA_VERIFICACION}
                          </p>
                        ) : (
                          <ul className="space-y-0.5 font-label-xs text-rose-800">
                            {pendientes.map((p) => (
                              <li key={p}>• {p}</li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </section>
      ) : (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Calendario anual {anio}
          </p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[8%]">Mes</TableHead>
                  <TableHead className="w-[92%]">Vencimientos calculados (verificar vigencia)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {anual.meses.map((m) => (
                  <TableRow key={m.mes}>
                    <TableCell className="font-body-sm tabular-nums">
                      {String(m.mes).padStart(2, '0')}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-2">
                        {m.entradas.map((e) => (
                          <span
                            key={e.key}
                            className="rounded-md border border-outline-variant px-2 py-0.5 font-label-xs"
                          >
                            {e.key}: {e.dueDate}
                          </span>
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="font-body-sm font-semibold">Anual</TableCell>
                  <TableCell>
                    <span className="rounded-md border border-amber-700/60 px-2 py-0.5 font-label-xs text-amber-800">
                      {anual.anual.nombre}: {anual.anual.dueDate}
                    </span>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      <p className="mt-3 font-label-xs text-on-surface-variant">
        {ADVERTENCIA_VERIFICACION} Este calendario es una referencia operativa; no sustituye la
        revisión del contador.
      </p>
    </div>
  );
}
