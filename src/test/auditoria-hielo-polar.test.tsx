import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { SatSetupForm } from "@/kontia/pages/SatSetupPage";
import { resumenCuentas } from "@/kontia/services/bankOverviewService";
import { reconciliationBankBalance } from "@/kontia/services/reconciliationView";
import {
  SAT_CATALOGO_ANEXO24,
  SAT_CATALOGO_MAP,
  SAT_CATALOGO_POSTABLES,
} from "@/kontia/data/satCatalogoAnexo24";
import { parsearNomina12 } from "@/kontia/services/nomina/parserNomina12";
import { insertarJournalEntryCompat } from "@/kontia/services/contabilidad/journalPolizaCompat";
import type { SatSetupStatus } from "@/kontia/services/satOnboarding";

const sampleStatus: SatSetupStatus = {
  demo_mode: false,
  needs_setup: true,
  window: {
    configured: true,
    plan_name: "Despacho",
    date_from: "2026-01-01",
    date_to: "2026-12-31",
    rfc_limit: 5,
    bank_limit: 5,
    bank_scope: "entity",
    reason: "",
  },
  entities: [
    {
      id: "ent-eku",
      rfc: "EKU9003173C9",
      name: "Empresa Inicial EKU",
      credentials: [],
    },
    {
      id: "ent-hielo",
      rfc: "HPA100101AA1",
      name: "Hielo Polar SA de CV",
      credentials: [],
    },
  ],
};

describe("Auditoría Hielo Polar — regresiones clave", () => {
  it("SatSetupForm preselecciona la empresa activa (Hielo Polar) y no entities[0] (EKU)", () => {
    render(
      <MemoryRouter>
        <SatSetupForm
          org="org-1"
          activeLegalEntityId="ent-hielo"
          activeLegalEntityRfc="HPA100101AA1"
          activeLegalEntityName="Hielo Polar SA de CV"
          data={sampleStatus}
          role="owner"
          refresh={vi.fn().mockResolvedValue(undefined)}
          finish={vi.fn().mockResolvedValue(undefined)}
        />
      </MemoryRouter>,
    );

    const select = screen.getByLabelText("Empresa") as HTMLSelectElement;
    expect(select.value).toBe("ent-hielo");
    expect(screen.getByText("HPA100101AA1")).toBeTruthy();
  });

  it("SatSetupForm no cae silenciosamente en EKU si la empresa activa no está en la lista", () => {
    render(
      <MemoryRouter>
        <SatSetupForm
          org="org-1"
          activeLegalEntityId="ent-otra"
          activeLegalEntityRfc="OTR100101AA1"
          activeLegalEntityName="Otra Empresa"
          data={sampleStatus}
          role="owner"
          refresh={vi.fn().mockResolvedValue(undefined)}
          finish={vi.fn().mockResolvedValue(undefined)}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("alert").textContent).toContain("Otra Empresa");
    const select = screen.getByLabelText(
      "Selecciona explícitamente la empresa a conectar",
    ) as HTMLSelectElement;
    expect(select.value).toBe("");
  });

  it("parsearNomina12 asigna fiscalYear y month desde FechaPago para evitar mezclar octubre/noviembre", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4"
  xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  xmlns:nomina12="http://www.sat.gob.mx/nomina12"
  Version="4.0" Fecha="2026-11-02T10:00:00" SubTotal="10000.00" Total="8500.00" Moneda="MXN" TipoDeComprobante="N">
  <cfdi:Emisor Rfc="HPA100101AA1" Nombre="HIELO POLAR" />
  <cfdi:Receptor Rfc="PEGJ800101AA1" Nombre="JUAN PEREZ" />
  <cfdi:Complemento>
    <nomina12:Nomina Version="1.2" TipoNomina="O" FechaPago="2026-10-31" FechaInicialPago="2026-10-16" FechaFinalPago="2026-10-31" NumDiasPagados="15" TotalPercepciones="10000.00" TotalDeducciones="1500.00">
      <nomina12:Emisor />
      <nomina12:Receptor Curp="PEGJ800101HXXXXX01" NumSeguridadSocial="12345678901" FechaInicioRelLaboral="2020-01-01" TipoContrato="01" TipoRegimen="02" NumEmpleado="10" PeriodicidadPago="04" ClaveEntFed="CMX" />
      <nomina12:Percepciones TotalSueldos="10000.00" TotalGravado="10000.00" TotalExento="0.00">
        <nomina12:Percepcion TipoPercepcion="001" Clave="001" Concepto="Sueldo" ImporteGravado="10000.00" ImporteExento="0.00" />
      </nomina12:Percepciones>
      <nomina12:Deducciones TotalOtrasDeducciones="0.00" TotalImpuestosRetenidos="1500.00">
        <nomina12:Deduccion TipoDeduccion="002" Clave="002" Concepto="ISR" Importe="1500.00" />
      </nomina12:Deducciones>
    </nomina12:Nomina>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="11111111-2222-3333-4444-555555555555" />
  </cfdi:Complemento>
</cfdi:Comprobante>`;

    const doc = parsearNomina12(xml, { tenantId: "org-1" });
    expect(doc.document.fechaPago).toBe("2026-10-31");
    expect(doc.accounting.fiscalYear).toBe(2026);
    expect(doc.accounting.month).toBe(10);
  });

  it("CatalogoCuentasPage usa revenue en lugar de income y NominaPage unifica Chekador sin panel duplicado", () => {
    const catalogoSrc = readFileSync(
      resolve(process.cwd(), "src/kontia/pages/CatalogoCuentasPage.tsx"),
      "utf8",
    );
    expect(catalogoSrc).toContain("revenue: 'Ingreso'");
    expect(catalogoSrc).not.toContain("income:");

    const nominaSrc = readFileSync(
      resolve(process.cwd(), "src/kontia/pages/NominaPage.tsx"),
      "utf8",
    );
    expect((nominaSrc.match(/<NominaXmlImportPanel/g) ?? []).length).toBe(1);
    expect(nominaSrc).not.toMatch(/Chekdor/);
  });

  it("ContabilidadElectronicaPage no contiene enlace autorreferencial /polizas ni ruta rota /contabilidad/paquete-mensual", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/kontia/pages/ContabilidadElectronicaPage.tsx"),
      "utf8",
    );
    expect(src).not.toContain('to="/polizas"');
    expect(src).not.toContain('to="/contabilidad/paquete-mensual"');
    expect(src).toContain('to="/contabilidad/cierre?tab=paquete"');
  });

  it("resumenCuentas usa último balance_after cuando current_balance es 0 en vez del flujo neto", () => {
    const res = resumenCuentas(
      [
        {
          id: "b1",
          bank_name: "BBVA",
          account_number: "0123",
          clabe: "012345678901234567",
          currency: "MXN",
          current_balance: 0,
        },
      ],
      [
        {
          id: "m1",
          bank_account_id: "b1",
          transaction_date: "2026-11-01",
          transaction_type: "credit",
          amount: 1000,
          balance_after: 1108993.48,
          status: "pending",
        },
        {
          id: "m2",
          bank_account_id: "b1",
          transaction_date: "2026-11-02",
          transaction_type: "debit",
          amount: 9993.48,
          balance_after: 1100000,
          status: "pending",
        },
      ],
    );
    expect(res[0]?.saldoBanco).toBe(1100000);
    expect(res[0]?.saldoKontia).toBe(-8993.48);
    expect(res[0]?.fuenteSaldo).toBe("balance_after");
  });

  it("SQL de auditoría no referencia ba.initial_balance ni settlement_method transfer", () => {
    const rawSql = readFileSync(
      resolve(process.cwd(), "db/kontia/audit_hielo_polar_single_source.sql"),
      "utf8",
    );
    const sql = rawSql.replace(/--.*$/gm, "");
    expect(sql).not.toContain("ba.initial_balance");
    expect(sql).not.toContain("default 'transfer'");
    expect(sql).toContain("ultimo_balance_after");

    const nominaSrc = readFileSync(
      resolve(process.cwd(), "src/kontia/pages/NominaPage.tsx"),
      "utf8",
    );
    expect(nominaSrc).not.toContain("Importación masiva de recibos XML (CFDI tipo N)");

    const contabSrc = readFileSync(
      resolve(process.cwd(), "src/kontia/services/contabilidadService.ts"),
      "utf8",
    );
    expect(contabSrc).toContain("cuentasRes.error");
    expect(contabSrc).toContain("No se pudo consultar el catálogo de cuentas");
  });

  it("reconciliationBankBalance unifica el saldo con balance_after cuando current_balance=0", () => {
    const res = reconciliationBankBalance(
      {
        id: "b1",
        organization_id: "org1",
        legal_entity_id: "le1",
        bank_name: "BBVA",
        account_number: "1234",
        clabe: "012345678901234567",
        currency: "MXN",
        current_balance: 0,
        initial_balance: 0,
      },
      [
        {
          id: "m1",
          organization_id: "org1",
          legal_entity_id: "le1",
          bank_account_id: "b1",
          import_id: "imp1",
          transaction_date: "2026-11-01",
          transaction_type: "credit",
          amount: 1000,
          balance_after: 1108993.48,
          description: "Deposito",
          normalized_description: "deposito",
          content_hash: "h1",
          raw_data: {},
          status: "pending",
          created_at: "2026-11-01T10:00:00Z",
        },
        {
          id: "m2",
          organization_id: "org1",
          legal_entity_id: "le1",
          bank_account_id: "b1",
          import_id: "imp1",
          transaction_date: "2026-11-02",
          transaction_type: "debit",
          amount: 9993.48,
          balance_after: 1100000,
          description: "Pago",
          normalized_description: "pago",
          content_hash: "h2",
          raw_data: {},
          status: "pending",
          created_at: "2026-11-02T10:00:00Z",
        },
      ],
    );
    expect(res.amount).toBe(1100000);
    expect(res.source).toContain("balance_after");
  });

  it("integra el catálogo SAT Anexo 24 adjunto (1,079 cuentas) limpio en UTF-8 y elimina embeds bank_accounts!inner", () => {
    expect(SAT_CATALOGO_ANEXO24.length).toBe(1079);
    expect(SAT_CATALOGO_POSTABLES.length).toBe(928);
    expect(SAT_CATALOGO_MAP.get("102.01")?.name).toBe("Bancos nacionales");
    expect(SAT_CATALOGO_MAP.get("601.49")?.name).toBe("Viáticos y gastos de viaje");
    expect(SAT_CATALOGO_MAP.get("216.01")?.name).toBe(
      "Impuestos retenidos de ISR por sueldos y salarios",
    );
    expect(SAT_CATALOGO_MAP.get("171.03")?.name).toContain("montacargas y remolques");
    expect(SAT_CATALOGO_ANEXO24.some((c) => /[\u0600-\u06FF\uFFFD]/.test(c.name))).toBe(false);

    const carteraSrc = readFileSync(
      resolve(process.cwd(), "src/kontia/pages/CarteraPage.tsx"),
      "utf8",
    );
    expect(carteraSrc).not.toContain("bank_accounts!inner");
    expect(carteraSrc).toContain("cargarMovimientosBancariosMxn");
  });

  it("reintenta insert en journal_entries sin created_by/posted_by/sat_poliza_type y patch SQL incluye las 3 columnas", async () => {
    const vistos: string[][] = [];
    const res = await insertarJournalEntryCompat(
      {
        organization_id: "org1",
        legal_entity_id: "le1",
        entry_type: "diario",
        sat_poliza_type: "A",
        created_by: "u1",
        posted_by: "u1",
        concept: "Póliza de apertura",
      },
      async (body) => {
        vistos.push(Object.keys(body).sort());
        if ("created_by" in body) {
          return {
            error: {
              code: "42703",
              message: 'column "created_by" of relation "journal_entries" does not exist',
            },
          };
        }
        if ("sat_poliza_type" in body) {
          return {
            error: {
              code: "PGRST204",
              message:
                "Could not find the 'sat_poliza_type' column of 'journal_entries' in the schema cache",
            },
          };
        }
        if ("posted_by" in body) {
          return {
            error: {
              code: "42703",
              message: 'column "posted_by" of relation "journal_entries" does not exist',
            },
          };
        }
        return { error: null };
      },
    );
    expect(res.error).toBeNull();
    expect(vistos).toHaveLength(4);
    expect(vistos.at(-1)).not.toContain("created_by");
    expect(vistos.at(-1)).not.toContain("sat_poliza_type");
    expect(vistos.at(-1)).not.toContain("posted_by");

    const sql = readFileSync(
      resolve(process.cwd(), "db/kontia/fix_journal_entries_apertura.sql"),
      "utf8",
    );
    expect(sql).toContain("add column if not exists sat_poliza_type text");
    expect(sql).toContain("add column if not exists created_by uuid");
    expect(sql).toContain("add column if not exists posted_by uuid");
    expect(sql).toContain("create or replace function public.approve_accounting_proposal");
  });
});
