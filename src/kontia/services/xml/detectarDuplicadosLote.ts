/**
 * KONTIA — Detección de duplicados en vista previa de importación CFDI (UUID + hash XML)
 * ------------------------------------------------------------------------------------
 * Verifica cada archivo preparado contra:
 *   1. Duplicados dentro del mismo lote (ZIP / selección múltiple): primera aparición
 *      se conserva como nueva; las repeticiones por UUID o hash se marcan duplicadas.
 *   2. Duplicados ya persistidos en el servidor (acotados a organización y empresa):
 *        - I / E  → `cfdi_documents` por `uuid` y por `xml_hash`
 *        - P      → `payment_complements` por `uuid` y por `xml_hash`
 *        - N / T  → `fiscal_documents` por `uuid_cfdi` y `sat_metadata` por `xml_hash`
 *
 * Todas las consultas `.in(...)` se dividen en lotes de 100 para no exceder límites
 * de longitud de URL en PostgREST al subir archivos ZIP de hasta 300 XML.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { TipoCfdiEnrutado } from "./enrutarCfdiXml";

export interface ItemParaDetectarDuplicado {
  index: number;
  tipoCfdi: TipoCfdiEnrutado;
  uuid: string;
  xmlHash: string;
}

export interface ResultadoDuplicadoItem {
  duplicado: boolean;
  origen: "servidor" | "lote";
  por: "uuid" | "hash" | "uuid_conflicto";
  motivo: string;
  estadoExistente?: string | undefined;
}

export interface ResumenDuplicadosLote {
  porIndice: Map<number, ResultadoDuplicadoItem>;
  totalDuplicados: number;
  duplicadosServidor: number;
  duplicadosLote: number;
  nuevos: number;
  verificacionServidorOk: boolean;
  advertencia?: string | undefined;
}

interface SupabaseQueryResult {
  data: Array<Record<string, unknown>> | null;
  error: { message: string } | null;
}

export interface SupabaseDuplicadosClient {
  from(tabla: string): {
    select(cols: string): {
      eq(col: string, val: string): any;
      in(col: string, vals: string[]): any;
    };
  };
}

const TAMANO_LOTE_IN = 100;

export function enLotes<T>(lista: T[], tamano = TAMANO_LOTE_IN): T[][] {
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) {
    salida.push(lista.slice(i, i + tamano));
  }
  return salida;
}

const normUuid = (u: string) => u.trim().toUpperCase();
const normHash = (h: string) => h.trim().toLowerCase();

interface RegistroExistente {
  uuid: string;
  xmlHash: string;
  estado?: string | undefined;
}

async function consultarCfdiExistentes(
  sb: SupabaseDuplicadosClient,
  organizationId: string,
  legalEntityId: string,
  uuids: string[],
  hashes: string[],
): Promise<RegistroExistente[]> {
  const encontrados: RegistroExistente[] = [];

  for (const lote of enLotes(uuids)) {
    // Variantes mayúsculas/minúsculas para compatibilidad con datos históricos.
    const uuidsConsulta = [...new Set(lote.flatMap((u) => [u.toUpperCase(), u.toLowerCase()]))];
    const res = (await sb
      .from("cfdi_documents")
      .select("uuid, xml_hash, sat_status")
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .in("uuid", uuidsConsulta)) as SupabaseQueryResult;
    if (res.error) throw new Error(`Verificando duplicados por UUID: ${res.error.message}`);
    for (const r of res.data ?? []) {
      encontrados.push({
        uuid: normUuid(String(r["uuid"] ?? "")),
        xmlHash: normHash(String(r["xml_hash"] ?? "")),
        estado: r["sat_status"] ? String(r["sat_status"]) : undefined,
      });
    }
  }

  for (const lote of enLotes(hashes)) {
    const hashesConsulta = [...new Set(lote.flatMap((h) => [h.toLowerCase(), h.toUpperCase()]))];
    const res = (await sb
      .from("cfdi_documents")
      .select("uuid, xml_hash, sat_status")
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .in("xml_hash", hashesConsulta)) as SupabaseQueryResult;
    if (res.error) throw new Error(`Verificando duplicados por hash XML: ${res.error.message}`);
    for (const r of res.data ?? []) {
      encontrados.push({
        uuid: normUuid(String(r["uuid"] ?? "")),
        xmlHash: normHash(String(r["xml_hash"] ?? "")),
        estado: r["sat_status"] ? String(r["sat_status"]) : undefined,
      });
    }
  }

  return encontrados;
}

async function consultarRepExistentes(
  sb: SupabaseDuplicadosClient,
  organizationId: string,
  legalEntityId: string,
  uuids: string[],
  hashes: string[],
): Promise<RegistroExistente[]> {
  const encontrados: RegistroExistente[] = [];

  for (const lote of enLotes(uuids)) {
    const uuidsConsulta = [...new Set(lote.flatMap((u) => [u.toUpperCase(), u.toLowerCase()]))];
    const res = (await sb
      .from("payment_complements")
      .select("uuid, xml_hash, status")
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .in("uuid", uuidsConsulta)) as SupabaseQueryResult;
    if (res.error) throw new Error(`Verificando REP por UUID: ${res.error.message}`);
    for (const r of res.data ?? []) {
      encontrados.push({
        uuid: normUuid(String(r["uuid"] ?? "")),
        xmlHash: normHash(String(r["xml_hash"] ?? "")),
        estado: r["status"] ? String(r["status"]) : undefined,
      });
    }
  }

  for (const lote of enLotes(hashes)) {
    const hashesConsulta = [...new Set(lote.flatMap((h) => [h.toLowerCase(), h.toUpperCase()]))];
    const res = (await sb
      .from("payment_complements")
      .select("uuid, xml_hash, status")
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .in("xml_hash", hashesConsulta)) as SupabaseQueryResult;
    if (res.error) throw new Error(`Verificando REP por hash XML: ${res.error.message}`);
    for (const r of res.data ?? []) {
      encontrados.push({
        uuid: normUuid(String(r["uuid"] ?? "")),
        xmlHash: normHash(String(r["xml_hash"] ?? "")),
        estado: r["status"] ? String(r["status"]) : undefined,
      });
    }
  }

  return encontrados;
}

async function consultarDfnExistentes(
  sb: SupabaseDuplicadosClient,
  organizationId: string,
  legalEntityId: string,
  uuids: string[],
  hashes: string[],
): Promise<RegistroExistente[]> {
  const encontrados: RegistroExistente[] = [];
  const encontradosPorId = new Map<string, RegistroExistente>();
  const idsEmpresa = new Set<string>();

  for (const lote of enLotes(uuids)) {
    const uuidsConsulta = [...new Set(lote.flatMap((u) => [u.toUpperCase(), u.toLowerCase()]))];
    const res = (await sb
      .from("fiscal_documents")
      .select("id, uuid_cfdi, workflow_status")
      .eq("tenant_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .in("uuid_cfdi", uuidsConsulta)) as SupabaseQueryResult;
    if (res.error) throw new Error(`Verificando DFN por UUID: ${res.error.message}`);
    for (const r of res.data ?? []) {
      const id = String(r["id"] ?? "");
      const reg: RegistroExistente = {
        uuid: normUuid(String(r["uuid_cfdi"] ?? "")),
        xmlHash: "",
        estado: r["workflow_status"] ? String(r["workflow_status"]) : undefined,
      };
      if (id) {
        idsEmpresa.add(id);
        encontradosPorId.set(id, reg);
      }
      encontrados.push(reg);
    }
  }

  // Enriquecer los registros encontrados por UUID con su xml_hash para detectar conflictos UUID/hash.
  if (idsEmpresa.size > 0) {
    for (const loteIds of enLotes([...idsEmpresa])) {
      const metaPorIdRes = (await sb
        .from("sat_metadata")
        .select("fiscal_document_id, xml_hash")
        .in("fiscal_document_id", loteIds)) as SupabaseQueryResult;
      if (metaPorIdRes.error) {
        throw new Error(`Verificando huella XML de DFN existente: ${metaPorIdRes.error.message}`);
      }
      for (const m of metaPorIdRes.data ?? []) {
        const reg = encontradosPorId.get(String(m["fiscal_document_id"] ?? ""));
        const h = normHash(String(m["xml_hash"] ?? ""));
        if (reg && h) reg.xmlHash = h;
      }
    }
  }

  // Buscar coincidencias por xml_hash en `sat_metadata` aunque el UUID sea distinto.
  if (hashes.length > 0) {
    for (const lote of enLotes(hashes)) {
      const hashesConsulta = [...new Set(lote.flatMap((h) => [h.toLowerCase(), h.toUpperCase()]))];
      const metaRes = (await sb
        .from("sat_metadata")
        .select("fiscal_document_id, xml_hash")
        .in("xml_hash", hashesConsulta)) as SupabaseQueryResult;
      if (metaRes.error) {
        throw new Error(`Verificando DFN por hash XML: ${metaRes.error.message}`);
      }
      if (!metaRes.data?.length) continue;

      const docIds = [
        ...new Set(
          metaRes.data
            .map((m) => String(m["fiscal_document_id"] ?? ""))
            .filter((id) => id && !idsEmpresa.has(id)),
        ),
      ];
      if (docIds.length > 0) {
        for (const loteDocIds of enLotes(docIds)) {
          const docsRes = (await sb
            .from("fiscal_documents")
            .select("id, uuid_cfdi, workflow_status")
            .eq("tenant_id", organizationId)
            .eq("legal_entity_id", legalEntityId)
            .in("id", loteDocIds)) as SupabaseQueryResult;
          if (docsRes.error) {
            throw new Error(`Verificando empresa de DFN por hash: ${docsRes.error.message}`);
          }
          const docPorId = new Map<string, { uuid: string; estado?: string | undefined }>();
          for (const d of docsRes.data ?? []) {
            const id = String(d["id"] ?? "");
            idsEmpresa.add(id);
            docPorId.set(id, {
              uuid: normUuid(String(d["uuid_cfdi"] ?? "")),
              estado: d["workflow_status"] ? String(d["workflow_status"]) : undefined,
            });
          }
          for (const m of metaRes.data) {
            const d = docPorId.get(String(m["fiscal_document_id"] ?? ""));
            if (d) {
              encontrados.push({
                uuid: d.uuid,
                xmlHash: normHash(String(m["xml_hash"] ?? "")),
                estado: d.estado,
              });
            }
          }
        }
      }
    }
  }

  return encontrados;
}

/**
 * Detecta duplicados contra el servidor (UUID y hash XML) y dentro del mismo lote.
 */
export async function detectarDuplicadosLote(params: {
  organizationId: string;
  legalEntityId: string;
  items: ItemParaDetectarDuplicado[];
  supabase?: SupabaseDuplicadosClient;
}): Promise<ResumenDuplicadosLote> {
  const porIndice = new Map<number, ResultadoDuplicadoItem>();
  if (params.items.length === 0) {
    return {
      porIndice,
      totalDuplicados: 0,
      duplicadosServidor: 0,
      duplicadosLote: 0,
      nuevos: 0,
      verificacionServidorOk: true,
    };
  }

  const sb = (params.supabase ?? getSupabase()) as unknown as SupabaseDuplicadosClient;

  // Separar identificadores por familia de tabla.
  const ieUuids = new Set<string>();
  const ieHashes = new Set<string>();
  const repUuids = new Set<string>();
  const repHashes = new Set<string>();
  const dfnUuids = new Set<string>();
  const dfnHashes = new Set<string>();

  for (const item of params.items) {
    const u = item.uuid ? normUuid(item.uuid) : "";
    const h = item.xmlHash ? normHash(item.xmlHash) : "";
    if (item.tipoCfdi === "I" || item.tipoCfdi === "E") {
      if (u) ieUuids.add(u);
      if (h) ieHashes.add(h);
    } else if (item.tipoCfdi === "P") {
      if (u) repUuids.add(u);
      if (h) repHashes.add(h);
    } else {
      if (u) dfnUuids.add(u);
      if (h) dfnHashes.add(h);
    }
  }

  const advertencias: string[] = [];

  const [ieExistentes, repExistentes, dfnExistentes] = await Promise.all([
    ieUuids.size || ieHashes.size
      ? consultarCfdiExistentes(
          sb,
          params.organizationId,
          params.legalEntityId,
          [...ieUuids],
          [...ieHashes],
        ).catch((err) => {
          advertencias.push(err instanceof Error ? err.message : String(err));
          return [] as RegistroExistente[];
        })
      : Promise.resolve([] as RegistroExistente[]),
    repUuids.size || repHashes.size
      ? consultarRepExistentes(
          sb,
          params.organizationId,
          params.legalEntityId,
          [...repUuids],
          [...repHashes],
        ).catch((err) => {
          advertencias.push(err instanceof Error ? err.message : String(err));
          return [] as RegistroExistente[];
        })
      : Promise.resolve([] as RegistroExistente[]),
    dfnUuids.size || dfnHashes.size
      ? consultarDfnExistentes(
          sb,
          params.organizationId,
          params.legalEntityId,
          [...dfnUuids],
          [...dfnHashes],
        ).catch((err) => {
          advertencias.push(err instanceof Error ? err.message : String(err));
          return [] as RegistroExistente[];
        })
      : Promise.resolve([] as RegistroExistente[]),
  ]);

  const indexar = (regs: RegistroExistente[]) => {
    const porUuid = new Map<string, RegistroExistente>();
    const porHash = new Map<string, RegistroExistente>();
    for (const r of regs) {
      if (r.uuid) porUuid.set(r.uuid, r);
      if (r.xmlHash) porHash.set(r.xmlHash, r);
    }
    return { porUuid, porHash };
  };

  const idxIe = indexar(ieExistentes);
  const idxRep = indexar(repExistentes);
  const idxDfn = indexar(dfnExistentes);

  const vistosUuidLote = new Map<string, string>();
  const vistosHashLote = new Set<string>();
  let duplicadosServidor = 0;
  let duplicadosLote = 0;

  for (const item of params.items) {
    const u = item.uuid ? normUuid(item.uuid) : "";
    const h = item.xmlHash ? normHash(item.xmlHash) : "";
    const idx =
      item.tipoCfdi === "I" || item.tipoCfdi === "E"
        ? idxIe
        : item.tipoCfdi === "P"
          ? idxRep
          : idxDfn;

    const matchUuid = u ? idx.porUuid.get(u) : undefined;
    const matchHash = h ? idx.porHash.get(h) : undefined;

    if (matchUuid) {
      const conflictoHash = Boolean(matchUuid.xmlHash && h && matchUuid.xmlHash !== h);
      porIndice.set(item.index, {
        duplicado: true,
        origen: "servidor",
        por: conflictoHash ? "uuid_conflicto" : "uuid",
        motivo: conflictoHash
          ? "Duplicado en servidor: el UUID ya existe con una huella XML distinta; no se sustituirá."
          : `Duplicado en servidor: ya existe por UUID${matchUuid.estado ? ` (${matchUuid.estado})` : ""}.`,
        estadoExistente: matchUuid.estado,
      });
      duplicadosServidor++;
      if (u && !vistosUuidLote.has(`${item.tipoCfdi}:${u}`)) {
        vistosUuidLote.set(`${item.tipoCfdi}:${u}`, matchUuid.xmlHash || h);
      }
      if (h) vistosHashLote.add(`${item.tipoCfdi}:${h}`);
      continue;
    }

    if (matchHash) {
      porIndice.set(item.index, {
        duplicado: true,
        origen: "servidor",
        por: "hash",
        motivo: `Duplicado en servidor: ya existe un comprobante con la misma huella (hash) XML${matchHash.estado ? ` (${matchHash.estado})` : ""}.`,
        estadoExistente: matchHash.estado,
      });
      duplicadosServidor++;
      if (u && !vistosUuidLote.has(`${item.tipoCfdi}:${u}`)) {
        vistosUuidLote.set(`${item.tipoCfdi}:${u}`, h);
      }
      if (h) vistosHashLote.add(`${item.tipoCfdi}:${h}`);
      continue;
    }

    // Duplicado dentro del mismo ZIP / selección
    const claveUuid = u ? `${item.tipoCfdi}:${u}` : "";
    const claveHash = h ? `${item.tipoCfdi}:${h}` : "";
    if (claveUuid && vistosUuidLote.has(claveUuid)) {
      const hashPrevio = vistosUuidLote.get(claveUuid) ?? "";
      const conflictoHash = Boolean(hashPrevio && h && hashPrevio !== h);
      porIndice.set(item.index, {
        duplicado: true,
        origen: "lote",
        por: conflictoHash ? "uuid_conflicto" : "uuid",
        motivo: conflictoHash
          ? "Duplicado dentro de este lote: UUID repetido con huella XML distinta."
          : "Duplicado dentro de este lote: UUID repetido en la selección.",
      });
      duplicadosLote++;
      continue;
    }
    if (claveHash && vistosHashLote.has(claveHash)) {
      porIndice.set(item.index, {
        duplicado: true,
        origen: "lote",
        por: "hash",
        motivo: "Duplicado dentro de este lote: misma huella (hash) XML repetida.",
      });
      duplicadosLote++;
      continue;
    }

    if (claveUuid) vistosUuidLote.set(claveUuid, h);
    if (claveHash) vistosHashLote.add(claveHash);
  }

  const totalDuplicados = duplicadosServidor + duplicadosLote;
  const nuevos = params.items.length - totalDuplicados;

  return {
    porIndice,
    totalDuplicados,
    duplicadosServidor,
    duplicadosLote,
    nuevos,
    verificacionServidorOk: advertencias.length === 0,
    ...(advertencias.length > 0 ? { advertencia: advertencias.join(" · ") } : {}),
  };
}
