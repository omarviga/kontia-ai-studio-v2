export interface CuentaCatalogoMin {
  id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  sat_grouping_code: string | null;
  is_active: boolean;
}

export interface LineaPolizaPropuesta {
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  concept: string;
  uuidCfdi: string;
  rfc: string | null;
}

export interface DfnParaPoliza {
  id: string;
  uuid: string;
  cfdiType: string;
  issueDate: string;
  subtotal: number;
  discount: number;
  taxesTransferred: number;
  taxesWithheld: number;
  total: number;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  receiverName: string;
  entityRfc: string;
  satGroupingCode?: string | null;
  draftEntries?: Array<{
    account_number: string;
    account_name?: string | null;
    debit: number;
    credit: number;
  }>;
}

export interface AsientoConstruido {
  entryType: "ingreso" | "egreso" | "diario";
  entryDate: string;
  concept: string;
  lines: LineaPolizaPropuesta[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
  missingAccounts: string[];
}

export interface ResultadoGenerarPolizas {
  created: Array<{
    dfnId: string;
    uuid: string;
    entryId: string;
    entryNumber: number;
    entryType: "ingreso" | "egreso" | "diario";
  }>;
  skipped: Array<{ dfnId: string; reason: string }>;
  errors: string[];
}

function roundCents(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function resolverCuentaCatalogo(
  codigoBuscado: string,
  catalogo: ReadonlyArray<CuentaCatalogoMin>,
  tipoRespaldo?: "asset" | "liability" | "revenue" | "expense",
): CuentaCatalogoMin | null {
  const activos = catalogo.filter((c) => c.is_active !== false);
  const norm = codigoBuscado.trim();
  if (norm) {
    const exactCode = activos.find((c) => c.account_code === norm);
    if (exactCode) return exactCode;

    const exactSat = activos.find((c) => (c.sat_grouping_code ?? "").trim() === norm);
    if (exactSat) return exactSat;

    const prefix = norm.split(".")[0];
    if (prefix) {
      const sameGroup = activos.find((c) => (c.sat_grouping_code ?? "").startsWith(prefix));
      if (sameGroup) return sameGroup;
    }
  }
  if (tipoRespaldo) {
    return activos.find((c) => c.account_type === tipoRespaldo) ?? null;
  }
  return null;
}

/**
 * Pure builder turning an approved DFN into a balanced draft journal entry
 * proposal using the legal entity's real chart of accounts. Never posts.
 */
export function construirAsientoDesdeDfn(
  dfn: DfnParaPoliza,
  catalogo: ReadonlyArray<CuentaCatalogoMin>,
): AsientoConstruido {
  const entryDate = (dfn.issueDate || new Date().toISOString()).slice(0, 10);
  const esEmitida =
    Boolean(dfn.entityRfc) &&
    dfn.issuerRfc.trim().toUpperCase() === dfn.entityRfc.trim().toUpperCase();
  const entryType: "ingreso" | "egreso" | "diario" =
    dfn.cfdiType === "N" || dfn.cfdiType === "T" ? "diario" : esEmitida ? "ingreso" : "egreso";
  const contraparteRfc = esEmitida ? dfn.receiverRfc : dfn.issuerRfc;
  const contraparteNombre = esEmitida ? dfn.receiverName : dfn.issuerName;
  const concept = `${esEmitida ? "Ingreso" : "Gasto"} CFDI ${dfn.uuid.slice(0, 8)} · ${contraparteNombre || contraparteRfc}`;

  const missingAccounts: string[] = [];
  const lines: LineaPolizaPropuesta[] = [];

  const pushLine = (
    code: string,
    fallbackType: "asset" | "liability" | "revenue" | "expense",
    debit: number,
    credit: number,
    lineConcept: string,
  ) => {
    const d = roundCents(debit);
    const c = roundCents(credit);
    if (d <= 0 && c <= 0) return;
    const acc = resolverCuentaCatalogo(code, catalogo, fallbackType);
    if (!acc) {
      missingAccounts.push(code || fallbackType);
      return;
    }
    lines.push({
      accountId: acc.id,
      accountCode: acc.account_code,
      accountName: acc.account_name,
      debit: d,
      credit: c,
      concept: lineConcept,
      uuidCfdi: dfn.uuid,
      rfc: contraparteRfc || null,
    });
  };

  if (dfn.draftEntries && dfn.draftEntries.length > 0) {
    for (const e of dfn.draftEntries) {
      const fallback: "asset" | "liability" | "revenue" | "expense" =
        e.debit > 0 ? (esEmitida ? "asset" : "expense") : esEmitida ? "revenue" : "liability";
      pushLine(e.account_number, fallback, e.debit, e.credit, e.account_name || concept);
    }
  } else {
    const neto = Math.max(0, roundCents(dfn.subtotal - dfn.discount));
    const iva = Math.max(0, roundCents(dfn.taxesTransferred));
    const reten = Math.max(0, roundCents(dfn.taxesWithheld));
    const total = Math.max(0, roundCents(dfn.total));

    if (esEmitida) {
      pushLine("105.01", "asset", total, 0, `Cliente · ${contraparteNombre || contraparteRfc}`);
      if (reten > 0) {
        pushLine("113.01", "asset", reten, 0, `Retenciones a favor ${dfn.uuid.slice(0, 8)}`);
      }
      pushLine(
        dfn.satGroupingCode || "401.01",
        "revenue",
        0,
        neto,
        `Ingreso CFDI ${dfn.uuid.slice(0, 8)}`,
      );
      if (iva > 0) {
        pushLine("208.01", "liability", 0, iva, `IVA trasladado ${dfn.uuid.slice(0, 8)}`);
      }
    } else {
      pushLine(
        dfn.satGroupingCode || "601.84",
        "expense",
        neto,
        0,
        `Gasto CFDI ${dfn.uuid.slice(0, 8)}`,
      );
      if (iva > 0) {
        pushLine("118.01", "asset", iva, 0, `IVA acreditable ${dfn.uuid.slice(0, 8)}`);
      }
      if (reten > 0) {
        pushLine("216.01", "liability", 0, reten, `Retenciones por pagar ${dfn.uuid.slice(0, 8)}`);
      }
      pushLine(
        "201.01",
        "liability",
        0,
        total,
        `Proveedor · ${contraparteNombre || contraparteRfc}`,
      );
    }
  }

  const totalDebit = roundCents(lines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = roundCents(lines.reduce((s, l) => s + l.credit, 0));
  const balanced =
    missingAccounts.length === 0 && lines.length >= 2 && Math.abs(totalDebit - totalCredit) <= 0.01;

  return {
    entryType,
    entryDate,
    concept,
    lines,
    totalDebit,
    totalCredit,
    balanced,
    missingAccounts,
  };
}

async function obtenerOCrearPeriodo(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  organizationId: string,
  legalEntityId: string,
  fecha: string,
): Promise<string> {
  if (typeof sb.rpc === "function") {
    const { data, error } = await sb.rpc("get_or_create_fiscal_period", {
      p_organization_id: organizationId,
      p_legal_entity_id: legalEntityId,
      p_fecha: fecha,
    });
    if (!error && data) return String(data);
  }
  const year = Number(fecha.slice(0, 4));
  const month = Number(fecha.slice(5, 7));
  const { data: existing } = await sb
    .from("fiscal_periods")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("legal_entity_id", legalEntityId)
    .eq("fiscal_year", year)
    .eq("month", month)
    .maybeSingle();
  if (existing?.id) return String(existing.id);

  const { data: inserted, error: errIns } = await sb
    .from("fiscal_periods")
    .insert({
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      fiscal_year: year,
      month,
      status: "open",
    })
    .select("id")
    .single();
  if (errIns || !inserted?.id) {
    throw new Error(
      `No se pudo obtener/crear el período fiscal ${year}-${String(month).padStart(2, "0")}: ${errIns?.message ?? "sin id"}`,
    );
  }
  return String(inserted.id);
}

/**
 * Batch-generates draft journal entries (`status: 'draft'`) from APPROVED DFNs
 * strictly scoped to one organization and legal entity. Never posts entries.
 */
export async function generarPolizasBorradorDesdeDfns(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  opts: {
    organizationId: string;
    legalEntityId: string;
    entityRfc: string;
    dfnIds: string[];
    actorId: string;
  },
): Promise<ResultadoGenerarPolizas> {
  const created: ResultadoGenerarPolizas["created"] = [];
  const skipped: ResultadoGenerarPolizas["skipped"] = [];
  const errors: string[] = [];
  const uniqueIds = [...new Set(opts.dfnIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return { created, skipped, errors };

  const { data: accData, error: accErr } = await sb
    .from("chart_of_accounts")
    .select("id,account_code,account_name,account_type,sat_grouping_code,is_active")
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityId);

  if (accErr) {
    return {
      created,
      skipped,
      errors: [`No se pudo leer el catálogo de cuentas: ${accErr.message}`],
    };
  }
  const catalogo = (accData ?? []) as CuentaCatalogoMin[];
  if (catalogo.length === 0) {
    return {
      created,
      skipped,
      errors: [
        "La empresa no tiene cuentas en el catálogo contable. Inicialízalo antes de generar pólizas borrador.",
      ],
    };
  }

  for (const dfnId of uniqueIds) {
    try {
      const { data: doc, error: docErr } = await sb
        .from("fiscal_documents")
        .select(
          "id,uuid_cfdi,cfdi_type,issue_date,subtotal,discount,taxes_transferred,taxes_withheld,total,workflow_status",
        )
        .eq("id", dfnId)
        .eq("tenant_id", opts.organizationId)
        .eq("legal_entity_id", opts.legalEntityId)
        .maybeSingle();

      if (docErr) {
        errors.push(`${dfnId}: ${docErr.message}`);
        continue;
      }
      if (!doc?.id) {
        skipped.push({ dfnId, reason: "No encontrado en la empresa activa" });
        continue;
      }
      if (String(doc.workflow_status) !== "APPROVED") {
        skipped.push({
          dfnId,
          reason: `Solo se generan pólizas desde DFN aprobados (estado: ${String(doc.workflow_status)})`,
        });
        continue;
      }

      const uuid = String(doc.uuid_cfdi ?? "").toUpperCase();
      const { count: existingLines } = await sb
        .from("journal_lines")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", opts.organizationId)
        .eq("legal_entity_id", opts.legalEntityId)
        .eq("uuid_cfdi", uuid);
      if ((existingLines ?? 0) > 0) {
        skipped.push({
          dfnId,
          reason: `Ya existe una póliza vinculada al UUID ${uuid.slice(0, 8)}`,
        });
        continue;
      }

      const [partiesRes, draftRes] = await Promise.all([
        sb
          .from("fiscal_document_parties")
          .select("role,rfc,business_name")
          .eq("fiscal_document_id", dfnId),
        sb
          .from("accounting_policy_drafts")
          .select("id")
          .eq("fiscal_document_id", dfnId)
          .maybeSingle(),
      ]);

      const partes = (partiesRes?.data ?? []) as Array<{
        role: string;
        rfc: string;
        business_name: string | null;
      }>;
      const emisor = partes.find((p) => p.role === "ISSUER");
      const receptor = partes.find((p) => p.role === "RECEIVER");

      let draftEntries: DfnParaPoliza["draftEntries"];
      if (draftRes?.data?.id) {
        const { data: entRows } = await sb
          .from("accounting_policy_entries")
          .select("account_number,account_name,debit,credit")
          .eq("draft_id", String(draftRes.data.id));
        if (Array.isArray(entRows) && entRows.length > 0) {
          draftEntries = entRows.map((r: Record<string, unknown>) => ({
            account_number: String(r["account_number"] ?? ""),
            account_name: r["account_name"] ? String(r["account_name"]) : null,
            debit: Number(r["debit"] ?? 0),
            credit: Number(r["credit"] ?? 0),
          }));
        }
      }

      const asiento = construirAsientoDesdeDfn(
        {
          id: dfnId,
          uuid,
          cfdiType: String(doc.cfdi_type ?? "I"),
          issueDate: String(doc.issue_date ?? ""),
          subtotal: Number(doc.subtotal ?? 0),
          discount: Number(doc.discount ?? 0),
          taxesTransferred: Number(doc.taxes_transferred ?? 0),
          taxesWithheld: Number(doc.taxes_withheld ?? 0),
          total: Number(doc.total ?? 0),
          issuerRfc: String(emisor?.rfc ?? ""),
          issuerName: String(emisor?.business_name ?? ""),
          receiverRfc: String(receptor?.rfc ?? ""),
          receiverName: String(receptor?.business_name ?? ""),
          entityRfc: opts.entityRfc,
          ...(draftEntries !== undefined ? { draftEntries } : {}),
        },
        catalogo,
      );

      if (asiento.missingAccounts.length > 0) {
        errors.push(
          `${uuid.slice(0, 8)}: faltan cuentas en el catálogo (${asiento.missingAccounts.join(", ")}).`,
        );
        continue;
      }
      if (!asiento.balanced) {
        errors.push(
          `${uuid.slice(0, 8)}: asiento descuadrado (Debe $${asiento.totalDebit} / Haber $${asiento.totalCredit}).`,
        );
        continue;
      }

      const periodId = await obtenerOCrearPeriodo(
        sb,
        opts.organizationId,
        opts.legalEntityId,
        asiento.entryDate,
      );

      const { data: lastEntry } = await sb
        .from("journal_entries")
        .select("entry_number")
        .eq("legal_entity_id", opts.legalEntityId)
        .eq("entry_type", asiento.entryType)
        .order("entry_number", { ascending: false })
        .limit(1);
      const entryNumber = Number(lastEntry?.[0]?.entry_number ?? 0) + 1;

      const { data: insertedEntry, error: entryErr } = await sb
        .from("journal_entries")
        .insert({
          organization_id: opts.organizationId,
          legal_entity_id: opts.legalEntityId,
          fiscal_period_id: periodId,
          entry_number: entryNumber,
          entry_date: asiento.entryDate,
          entry_type: asiento.entryType,
          concept: asiento.concept,
          status: "draft",
        })
        .select("id")
        .single();

      if (entryErr || !insertedEntry?.id) {
        errors.push(`${uuid.slice(0, 8)}: ${entryErr?.message ?? "no se pudo crear la póliza"}`);
        continue;
      }
      const entryId = String(insertedEntry.id);

      const lineRows = asiento.lines.map((l, idx) => ({
        organization_id: opts.organizationId,
        legal_entity_id: opts.legalEntityId,
        journal_entry_id: entryId,
        account_id: l.accountId,
        concept: l.concept,
        debit: l.debit,
        credit: l.credit,
        uuid_cfdi: l.uuidCfdi,
        rfc: l.rfc,
        line_number: idx + 1,
      }));
      const { error: linesErr } = await sb.from("journal_lines").insert(lineRows);
      if (linesErr) {
        await sb.from("journal_entries").delete().eq("id", entryId);
        errors.push(`${uuid.slice(0, 8)} (partidas): ${linesErr.message}`);
        continue;
      }

      const now = new Date().toISOString();
      await sb
        .from("fiscal_documents")
        .update({ workflow_status: "POLICY_DRAFTED", updated_at: now })
        .eq("id", dfnId)
        .eq("tenant_id", opts.organizationId)
        .eq("legal_entity_id", opts.legalEntityId);

      await sb
        .from("workflow_events")
        .insert({
          fiscal_document_id: dfnId,
          previous_status: "APPROVED",
          new_status: "POLICY_DRAFTED",
          performed_by: opts.actorId,
          comments: `Póliza borrador #${entryNumber} (${asiento.entryType}) creada para revisión.`,
          created_at: now,
        })
        .select("id")
        .single();

      created.push({
        dfnId,
        uuid,
        entryId,
        entryNumber,
        entryType: asiento.entryType,
      });
    } catch (err) {
      errors.push(`${dfnId}: ${err instanceof Error ? err.message : "Error generando póliza"}`);
    }
  }

  return { created, skipped, errors };
}
