/**
 * KONTIA — Cargar datos contables desde la base
 * ---------------------------------------------------------------------------
 * Traduce `chart_of_accounts` + `journal_entries` + `journal_lines` al formato que consumen
 * las funciones puras de cálculo (`DatosContables`). Separar la carga del cálculo permite
 * probar los reportes con fixtures y conectar la base sin tocar la lógica.
 *
 * QUÉ SE FILTRA AQUÍ
 *
 * - `is_active = false` no se excluye: una cuenta desactivada puede tener saldo histórico y
 *   el balance debe incluirlo. Excluirla descuadraría el reporte.
 * - Los borradores se cargan y el cálculo decide si los usa (por defecto no).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import type { CuentaContable, DatosContables, PolizaContable, PartidaContable } from './tipos';
import {
  conCompatSatPolizaType,
  resolverSatPolizaTypeOpcional,
} from './journalPolizaCompat';

/** Supabase limita cada respuesta: recorrer páginas ordenadas evita reportes truncados. */
async function todas<T>(consultar: (desde:number,hasta:number)=>PromiseLike<{data:T[]|null;error:{message:string}|null}>):Promise<T[]> {
  const filas:T[]=[];
  for(let desde=0;;desde+=500){const resultado=await consultar(desde,desde+499);if(resultado.error)throw new Error(resultado.error.message);const pagina=resultado.data??[];filas.push(...pagina);if(pagina.length<500)return filas;}
}

export async function cargarDatosContables(legalEntityId: string): Promise<DatosContables> {
  const sb = getSupabase();

  const [cuentas, polizas] = await Promise.all([
    todas((desde,hasta)=>sb.from('chart_of_accounts').select('id, account_code, account_name, account_type, sat_grouping_code, tax_role, es_efectivo, actividad_flujo, clasificacion_balance').eq('legal_entity_id',legalEntityId).order('account_code').order('id').range(desde,hasta)),
    todas<Record<string, unknown>>((desde,hasta)=>
      conCompatSatPolizaType(
        ()=>sb.from('journal_entries').select('id, entry_date, status, sat_poliza_type, entry_number, concept').eq('legal_entity_id',legalEntityId).order('entry_date').order('id').range(desde,hasta),
        ()=>sb.from('journal_entries').select('id, entry_date, status, entry_type, entry_number, concept').eq('legal_entity_id',legalEntityId).order('entry_date').order('id').range(desde,hasta),
      ) as PromiseLike<{data:Record<string, unknown>[]|null;error:{message:string}|null}>,
    ),
  ]);

  const idsPolizas = (polizas ?? []).map((p) => String(p['id']));
  const lineasPorPoliza = new Map<
    string,
    PartidaContable[]
  >();
  if (idsPolizas.length > 0) {
    const lineas = await todas((desde,hasta)=>sb.from('journal_lines').select('journal_entry_id, account_id, debit, credit, concept, uuid_cfdi, rfc').eq('legal_entity_id',legalEntityId).order('journal_entry_id').order('line_number').order('id').range(desde,hasta));
    for (const l of lineas ?? []) {
      const k = String(l.journal_entry_id);
      const arr = lineasPorPoliza.get(k) ?? [];
      arr.push({
        accountId: String(l.account_id),
        debit: Number(l.debit ?? 0),
        credit: Number(l.credit ?? 0),
        concept: l.concept ?? null,
        uuidCfdi: l.uuid_cfdi ?? null,
        rfc: l.rfc ?? null,
      });
      lineasPorPoliza.set(k, arr);
    }
  }

  const cuentasContables: CuentaContable[] = (cuentas ?? []).map((c) => ({
    id: String(c.id),
    code: String(c.account_code),
    name: String(c.account_name),
    accountType: String(c.account_type),
    satGroupingCode: c.sat_grouping_code === null ? null : String(c.sat_grouping_code),
    taxRole: c.tax_role === null || c.tax_role === undefined ? null : String(c.tax_role),
    esEfectivo: c.es_efectivo === true,
    actividadFlujo: c.actividad_flujo === null || c.actividad_flujo === undefined ? null : String(c.actividad_flujo),
    clasificacionBalance: c.clasificacion_balance === null || c.clasificacion_balance === undefined ? null : String(c.clasificacion_balance),
  }));

  const polizasContables: PolizaContable[] = (polizas ?? []).map((p) => ({
    id: String(p['id']),
    date: String(p['entry_date']),
    status: String(p['status']),
    satPolizaType: resolverSatPolizaTypeOpcional(p),
    entryNumber: Number(p['entry_number'] ?? 0),
    concept: String(p['concept'] ?? ''),
    lines: lineasPorPoliza.get(String(p['id'])) ?? [],
  }));

  return { cuentas: cuentasContables, polizas: polizasContables };
}
