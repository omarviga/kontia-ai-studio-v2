// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Certificados SAT y validación offline de sellos (Hito 2)
 * Importa .cer/.pem a staging, permite aprobación admin y corre la validación de CFDI.
 * La validación es offline: no consulta estado vigente en línea ni presenta declaraciones.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import { MonitorCertificadosMultiempresaPanel } from '@/kontia/components/certificados/MonitorCertificadosMultiempresaPanel';

interface Certificado {
  no_certificado: string;
  valid_from: string;
  valid_to: string;
  source: string;
  status?: string;
}
interface Staging {
  id: string;
  no_certificado: string;
  valid_from: string;
  valid_to: string;
  source: string;
  status: string;
  review_reason?: string | null;
}
interface ResumenValidacion {
  revisados: number;
  validos: number;
  invalidos: number;
  no_verificables: number;
  certificados_aprobados: number;
  mensaje: string;
}

const archivoABase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => {
      const res = String(lector.result ?? '');
      resolve(res.includes(',') ? res.slice(res.indexOf(',') + 1) : res);
    };
    lector.onerror = () => reject(new Error('No se pudo leer el certificado.'));
    lector.readAsDataURL(file);
  });

const fecha = (iso: string) => new Date(iso).toLocaleDateString('es-MX');
const porVencer = (iso: string) => new Date(iso).getTime() - Date.now() < 30 * 86_400_000;

export default function CertificadosPage() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entityId, setEntityId] = useState<string | null>(null);
  const [entidades, setEntidades] = useState<Array<{ id: string; rfc: string; name: string }>>([]);
  const [certificados, setCertificados] = useState<Certificado[]>([]);
  const [staging, setStaging] = useState<Staging[]>([]);
  const [conteos, setConteos] = useState<Record<string, number>>({});
  const [resumen, setResumen] = useState<ResumenValidacion | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subiendo, setSubiendo] = useState(false);
  const [validando, setValidando] = useState(false);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setError(null);
    try {
      const sb = getSupabase();
      const [{ entities: entidadesOrg, activa }, { data: aprobados }, { data: pendientes }] = await Promise.all([
        cargarEmpresasYActiva(orgId),
        sb.from('sat_certificates').select('no_certificado, valid_from, valid_to, source, status').order('valid_to', { ascending: true }),
        sb.from('sat_certificates_staging').select('id, no_certificado, valid_from, valid_to, source, status, review_reason').order('downloaded_at', { ascending: false }).limit(30),
      ]);
      const id =
        (activeLegalEntityId && entidadesOrg.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : null) ?? activa;
      setEntityId(id);
      setEntidades(
        (entidadesOrg ?? []).map((e) => ({
          id: e.id,
          rfc: e.rfc,
          name: e.legal_name ?? e.rfc,
        })),
      );
      setCertificados((aprobados ?? []) as Certificado[]);
      setStaging((pendientes ?? []) as Staging[]);
      if (id) {
        const { data: docs } = await sb
          .from('cfdi_documents')
          .select('sello_sat_status')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', id);
        const c: Record<string, number> = {};
        for (const d of docs ?? []) {
          const k = String(d.sello_sat_status ?? 'no_revisado');
          c[k] = (c[k] ?? 0) + 1;
        }
        setConteos(c);
      } else {
        setConteos({});
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, [orgId, activeLegalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const token = async () => {
    const sb = getSupabase();
    const { data } = await sb.auth.getSession();
    return data.session?.access_token ?? '';
  };

  const importar = async (file: File) => {
    setSubiendo(true);
    setError(null);
    setMensaje(null);
    try {
      const base64 = await archivoABase64(file);
      const respuesta = await fetch('/api/sat/certificados/importar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ fileName: file.name, base64 }),
      });
      const datos = (await respuesta.json()) as { error?: string; estado?: string; no_certificado?: string; mensaje?: string };
      if (!respuesta.ok) throw new Error(datos.error ?? 'No se pudo importar el certificado.');
      setMensaje(`${datos.mensaje ?? 'Certificado procesado.'} (${datos.no_certificado ?? ''})`);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubiendo(false);
    }
  };

  const aprobar = async (id: string) => {
    const motivo = window.prompt('Motivo de aprobación del certificado:');
    if (!motivo) return;
    const sb = getSupabase();
    const { error: err } = await sb.rpc('approve_sat_certificate', { p_staging_id: id, p_reason: motivo });
    if (err) setError(err.message);
    else {
      setMensaje('Certificado aprobado y disponible para validar sellos.');
      await cargar();
    }
  };

  const rechazar = async (id: string) => {
    const motivo = window.prompt('Motivo de rechazo:');
    if (!motivo) return;
    const sb = getSupabase();
    const { error: err } = await sb.rpc('reject_sat_certificate', { p_staging_id: id, p_reason: motivo });
    if (err) setError(err.message);
    else {
      setMensaje('Certificado rechazado.');
      await cargar();
    }
  };

  const validar = async () => {
    if (!orgId || !entityId) return;
    setValidando(true);
    setError(null);
    setResumen(null);
    try {
      const respuesta = await fetch('/api/sat/validar-sellos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ organizationId: orgId, legalEntityId: entityId, limite: 500 }),
      });
      const datos = (await respuesta.json()) as ResumenValidacion & { error?: string };
      if (!respuesta.ok) throw new Error(datos.error ?? 'No se pudo validar.');
      setResumen(datos);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setValidando(false);
    }
  };

  const vencen = certificados.filter((c) => porVencer(c.valid_to));

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Certificados SAT</h1>
          <p className="font-body-sm text-on-surface-variant">
            Validación offline de SelloSAT · {certificados.length} aprobado(s) · {staging.filter((s) => s.status === 'pendiente').length} en staging
          </p>
        </div>
        <label className="cursor-pointer rounded-lg bg-primary px-3 py-1.5 font-label-sm font-semibold text-on-primary">
          {subiendo ? 'Importando…' : 'Importar certificado (.cer/.pem)'}
          <input
            type="file"
            accept=".cer,.crt,.pem"
            className="hidden"
            disabled={subiendo}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importar(file);
            }}
          />
        </label>
      </header>

      {error && <p className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-2 font-body-sm text-rose-900">{error}</p>}
      {mensaje && <p className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 p-2 font-body-sm text-emerald-900">{mensaje}</p>}

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard titulo="Aprobados" valor={String(certificados.length)} detalle="Usados para validar sellos" tono="positive" icono="verified" />
        <StatsCard titulo="Por vencer" valor={String(vencen.length)} detalle="Próximos 30 días" tono={vencen.length ? 'warning' : 'neutral'} icono="schedule" />
        <StatsCard titulo="Sellos válidos" valor={String(conteos.valido ?? 0)} detalle="Verificados criptográficamente" tono="positive" icono="task_alt" />
        <StatsCard titulo="No verificables" valor={String(conteos.no_verificable ?? 0)} detalle="Falta certificado o vigencia" tono={(conteos.no_verificable ?? 0) ? 'warning' : 'neutral'} icono="help" />
      </section>

      {vencen.length > 0 && (
        <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2 font-body-sm text-amber-900">
          {vencen.length} certificado(s) vencen en 30 días: {vencen.map((c) => c.no_certificado).join(', ')}. Importa el sucesor antes de que venza.
        </p>
      )}

      {orgId && (
        <MonitorCertificadosMultiempresaPanel
          organizationId={orgId}
          despachoNombre={activeOrganization?.name}
          entidades={entidades}
        />
      )}

      <section className="mt-4 rounded-2xl border border-outline-variant p-space-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-label-sm font-semibold">Validación de sellos pendientes</p>
          <button
            type="button"
            disabled={validando || !entityId}
            onClick={() => void validar()}
            className="rounded-lg bg-primary px-3 py-1.5 font-label-sm font-semibold text-on-primary disabled:opacity-50"
          >
            {validando ? 'Validando…' : 'Validar sellos pendientes'}
          </button>
        </div>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Revisa hasta 500 CFDI en estado <code>no_revisado</code>. Offline: no consulta estado vigente
          en línea. {conteos.no_revisado ?? 0} pendiente(s).
        </p>
        {resumen && (
          <div className="mt-2 rounded-xl border border-outline-variant bg-surface-container-low p-3 font-body-sm">
            <p>{resumen.mensaje}</p>
            <p className="mt-1 tabular-nums">
              Revisados {resumen.revisados} · válidos {resumen.validos} · inválidos {resumen.invalidos} · no
              verificables {resumen.no_verificables} · certificados aprobados {resumen.certificados_aprobados}
            </p>
          </div>
        )}
      </section>

      <section className="mt-4 rounded-2xl border border-outline-variant">
        <div className="flex items-center justify-between border-b border-outline-variant px-4 py-3">
          <h2 className="font-headline-sm font-semibold">Certificados aprobados</h2>
          <Badge variant="neutral" size="sm">{certificados.length}</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-surface-container-high/60 font-label-xs uppercase tracking-wider text-on-surface-variant">
              <tr><th className="px-4 py-2">No. certificado</th><th className="px-4 py-2">Vigencia</th><th className="px-4 py-2">Fuente</th><th className="px-4 py-2">Estado</th></tr>
            </thead>
            <tbody>
              {certificados.map((c) => (
                <tr key={c.no_certificado} className="border-t border-outline-variant/60">
                  <td className="px-4 py-2 font-mono text-[11px]">{c.no_certificado}</td>
                  <td className="px-4 py-2 font-body-sm">{fecha(c.valid_from)} → {fecha(c.valid_to)}</td>
                  <td className="px-4 py-2 font-body-sm">{c.source}</td>
                  <td className="px-4 py-2">
                    <Badge variant={porVencer(c.valid_to) ? 'warning' : 'success'} size="sm">
                      {porVencer(c.valid_to) ? 'por vencer' : 'vigente'}
                    </Badge>
                  </td>
                </tr>
              ))}
              {certificados.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center font-body-sm text-on-surface-variant">Sin certificados aprobados: los sellos quedan no_verificable.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-4 rounded-2xl border border-outline-variant">
        <div className="flex items-center justify-between border-b border-outline-variant px-4 py-3">
          <h2 className="font-headline-sm font-semibold">Staging (requiere aprobación admin)</h2>
          <Badge variant="warning" size="sm">{staging.filter((s) => s.status === 'pendiente').length} pendiente(s)</Badge>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-surface-container-high/60 font-label-xs uppercase tracking-wider text-on-surface-variant">
              <tr><th className="px-4 py-2">No. certificado</th><th className="px-4 py-2">Vigencia</th><th className="px-4 py-2">Estado</th><th className="px-4 py-2">Acciones</th></tr>
            </thead>
            <tbody>
              {staging.map((s) => (
                <tr key={s.id} className="border-t border-outline-variant/60">
                  <td className="px-4 py-2 font-mono text-[11px]">{s.no_certificado}</td>
                  <td className="px-4 py-2 font-body-sm">{fecha(s.valid_from)} → {fecha(s.valid_to)}</td>
                  <td className="px-4 py-2"><Badge variant={s.status === 'pendiente' ? 'warning' : s.status === 'aprobado' ? 'success' : 'danger'} size="sm">{s.status}</Badge></td>
                  <td className="px-4 py-2">
                    {s.status === 'pendiente' && (
                      <div className="flex gap-2">
                        <button type="button" className="font-label-sm text-primary underline" onClick={() => void aprobar(s.id)}>Aprobar</button>
                        <button type="button" className="font-label-sm text-rose-800 underline" onClick={() => void rechazar(s.id)}>Rechazar</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {staging.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center font-body-sm text-on-surface-variant">Sin certificados en staging.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <p className="mt-3 font-label-xs text-on-surface-variant">
        El SelloCFD del emisor no se verifica criptográficamente porque su certificado no viene en el
        CFDI; solo se valida su estructura. No se presenta nada ante el SAT desde esta pantalla.
      </p>
    </div>
  );
}
