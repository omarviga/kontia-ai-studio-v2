import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { proyectarDfnDesdeCfdi } from "@/kontia/services/xml/proyectarDfn";
import { crearRepositorioMemoria } from "@/kontia/services/bandejaInteligente/dfnRepository";
import {
  CLAVES_TRAS_IMPORTAR_CFDI,
  EVENTO_CFDI_ACTUALIZADO,
  invalidarTrasImportarCfdi,
} from "@/kontia/lib/invalidarCfdi";
import type { CanonicalCfdi } from "@/kontia/types/importer";

function cfdiBase(): CanonicalCfdi {
  return {
    uuid: "12345678-1234-4123-8123-1234567890ab",
    cfdi_type: "I",
    version: "4.0",
    issuer_rfc: "AAA010101AAA",
    issuer_name: "Empresa Emisora SA de CV",
    issuer_tax_regime: "601",
    receiver_rfc: "BBB020202BBB",
    receiver_name: "Empresa Receptora SA de CV",
    receiver_tax_regime: "601",
    receiver_uso_cfdi: "G03",
    receiver_domicilio_cp: "06600",
    issue_date: "2026-12-10T10:00:00",
    subtotal_amount: 1000,
    discount_amount: 0,
    iva_amount: 160,
    iva_base: 1000,
    ieps_amount: 0,
    ret_isr: 0,
    ret_iva: 0,
    total_amount: 1160,
    payment_method: "PPD",
    payment_form: "99",
    currency: "MXN",
    exchange_rate: 1,
    exportacion: "01",
    conceptos: [
      {
        clave_prodserv: "84111506",
        descripcion: "Servicios contables",
        importe: 1000,
        iva_importe: 160,
        clave_unidad: "E48",
        cantidad: 1,
        valor_unitario: 1000,
      },
    ],
    raw_xml: "<cfdi:Comprobante />",
    xml_hash: "abc123",
  };
}

describe("Unificación CFDI -> DFN y cancelación lógica por empresa", () => {
  it("proyecta un CFDI parseado a DFN sin re-parsear XML y distingue ingreso vs gasto", () => {
    const cfdi = cfdiBase();
    const ingreso = proyectarDfnDesdeCfdi(cfdi, {
      tenantId: "org-1",
      legalEntityId: "entity-a",
      cfdiDocumentId: "doc-a",
      direction: "issued",
    });
    const gasto = proyectarDfnDesdeCfdi(cfdi, {
      tenantId: "org-1",
      legalEntityId: "entity-b",
      cfdiDocumentId: "doc-b",
      direction: "received",
    });

    expect(ingreso.uuid).toBe(cfdi.uuid.toUpperCase());
    expect(ingreso.amounts.total).toBe(1160);
    expect(ingreso.taxes.transferred[0]).toEqual({ tax: "IVA", rate: 0.16, amount: 160 });
    expect(ingreso.concepts).toHaveLength(1);
    expect(ingreso.classification.summary.businessContext).toBe("ingreso");
    expect(ingreso.classification.summary.targetSubmodule).toBe("ventas");
    expect(ingreso.deductibility.status).toBe("NOT_APPLICABLE");

    expect(gasto.uuid).toBe(cfdi.uuid.toUpperCase());
    expect(gasto.legalEntityId).toBe("entity-b");
    expect(gasto.classification.summary.businessContext).toBeNull();
    expect(gasto.classification.summary.targetSubmodule).toBeNull();
    expect(gasto.id).not.toBe(ingreso.id);
  });

  it("mantiene una proyección independiente por empresa y soft-cancel solo afecta a la empresa activa", async () => {
    const repo = crearRepositorioMemoria();
    const cfdi = cfdiBase();
    const ingreso = proyectarDfnDesdeCfdi(cfdi, {
      tenantId: "org-1",
      legalEntityId: "entity-a",
      direction: "issued",
    });
    const gasto = proyectarDfnDesdeCfdi(cfdi, {
      tenantId: "org-1",
      legalEntityId: "entity-b",
      direction: "received",
    });

    expect(await repo.guardarDfn(ingreso, { legalEntityId: "entity-a" })).toBe("insertado");
    expect(await repo.guardarDfn(gasto, { legalEntityId: "entity-b" })).toBe("insertado");
    expect(await repo.guardarDfn(ingreso, { legalEntityId: "entity-a" })).toBe("actualizado");
    expect(repo.documentos.size).toBe(2);

    const cancelRes = await repo.cancelarPorEmpresa!({
      tenantId: "org-1",
      legalEntityId: "entity-a",
      uuid: cfdi.uuid,
      actorId: "user-1",
      reason: "Error en póliza de la emisora",
    });

    expect(cancelRes.cancelled).toBe(true);

    const docA = await repo.buscarPorUuid("org-1", cfdi.uuid, "entity-a");
    const docB = await repo.buscarPorUuid("org-1", cfdi.uuid, "entity-b");

    expect(docA?.workflow.currentStatus).toBe("REJECTED");
    expect(docA?.satMetadata.isCancelled).toBe(true);
    expect(docA?.satMetadata.satStatus).toBe("CANCELADO");
    expect(docA?.workflow.history.at(-1)?.comments).toBe("Error en póliza de la emisora");

    expect(docB?.workflow.currentStatus).toBe("NEW");
    expect(docB?.satMetadata.isCancelled).toBe(false);
    expect(docB?.satMetadata.satStatus).toBe("VIGENTE");
  });

  it("invalida caché de Buzón Inteligente, REP y conciliación y emite evento global", async () => {
    expect(CLAVES_TRAS_IMPORTAR_CFDI).toContain("dfn-resumen");
    expect(CLAVES_TRAS_IMPORTAR_CFDI).toContain("rep-followup");
    expect(CLAVES_TRAS_IMPORTAR_CFDI).toContain("reconciliation-ppd");

    const client = new QueryClient();
    const spyInvalidate = vi.spyOn(client, "invalidateQueries");
    const listener = vi.fn();
    window.addEventListener(EVENTO_CFDI_ACTUALIZADO, listener);
    try {
      await invalidarTrasImportarCfdi(client);
      expect(spyInvalidate).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(EVENTO_CFDI_ACTUALIZADO, listener);
    }
  });
});
