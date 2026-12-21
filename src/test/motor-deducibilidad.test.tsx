import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  evaluarDeducibilidad,
  evaluarDeducibilidadFiscalCfdi,
} from "@/kontia/services/contabilidad/motorDeducibilidad";
import {
  evaluarDeducibilidad as evaluarDeducibilidadDfn,
  construirPolizaDraft,
} from "@/kontia/services/bandejaInteligente/motores";
import type { FiscalDocument } from "@/kontia/services/bandejaInteligente/dfn";
import { evaluarEscudoFiscalPuro } from "@/kontia/services/fiscal/escudoFiscalDrawer";
import { EscudoFiscalPanel } from "@/kontia/components/facturas/EscudoFiscalPanel";
import {
  agruparSugeridosParaConfirmacionMasiva,
  type CandidatoConfirmacionMasiva,
} from "@/kontia/services/contabilidad/confirmacionMasiva";

const UUID_OK = "11111111-2222-4333-8444-555555555555";

function crearDfnBase(overrides: Partial<FiscalDocument> = {}): FiscalDocument {
  return {
    id: "dfn-1",
    uuid: UUID_OK,
    tenantId: "t1",
    documentType: "INGRESO",
    cfdiType: "I",
    source: "SAT",
    createdAt: "2026-12-01T10:00:00Z",
    issueDate: "2026-12-01",
    issuer: { rfc: "PROV010101AAA", name: "Proveedor SA de CV", taxRegime: "601" },
    receiver: { rfc: "EMP010101BBB", name: "Empresa Cliente SA", zipCode: "06600", cfdiUse: "G03" },
    amounts: {
      subtotal: 1000,
      discount: 0,
      taxesTransferred: 160,
      taxesWithheld: 0,
      total: 1160,
      currency: "MXN",
      exchangeRate: 1,
    },
    concepts: [
      {
        productServiceCode: "44121600",
        description: "Artículos de oficina",
        quantity: 1,
        unitPrice: 1000,
        amount: 1000,
      },
    ],
    taxes: {
      transferred: [{ tax: "IVA", rate: 0.16, amount: 160 }],
      withheld: [],
    },
    payment: {
      paymentMethod: "PUE",
      paymentForm: "03",
      paymentFormDescription: "Transferencia",
      bankAccount: "",
    },
    classification: {
      perConcept: [],
      summary: {
        status: "suggested",
        confidence: 0.95,
        satGroupingCode: "601.55",
        businessContext: "gasto_general",
        targetSubmodule: "gastos",
        reconciliationRoute: null,
        rulesApplied: [],
        reasons: [],
        suggestedCategory: "GASTO",
        confirmedByUser: false,
      },
    },
    deductibility: {
      status: null,
      deductibleAmount: 0,
      nonDeductibleAmount: 0,
      ivaAccreditable: 0,
      ivaNonAccreditable: 0,
      rulesApplied: [],
      observations: [],
    },
    businessOrigin: { type: null },
    policyDraft: { status: null, templateCode: null, entries: [] },
    satMetadata: {
      satStatus: "VIGENTE",
      downloadSource: "SAT",
      downloadDate: "2026-12-01T10:00:00Z",
      xmlHash: "hash",
      isCancelled: false,
      replacementUuid: null,
    },
    complements: { nomina: null, pagos: null, cartaPorte: null, comercioExterior: null },
    workflow: { currentStatus: "CLASSIFIED", history: [] },
    ...overrides,
  };
}

describe("Motor automático de deducibilidad fiscal (LISR / LIVA / CFF)", () => {
  it("mantiene compatibilidad con evaluarDeducibilidad clásica para viáticos y caja chica", () => {
    const res = evaluarDeducibilidad({
      cfdiExiste: true,
      cfdiVigente: true,
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      relacionActividad: true,
      metodoPago: "03",
      montoSujetoLimiteEfectivo: false,
      fechaCfdi: "2026-12-01",
      periodoAbierto: true,
      esViatico: true,
      distanciaKm: 120,
      comisionCompleta: true,
      fechaInicioComision: "2026-12-01",
      fechaFinComision: "2026-12-03",
      categoriaViatico: "hospedaje",
      esCajaChica: false,
      ivaTrasladado: 160,
      beneficiarioValido: true,
      cfdiCanceladoSat: false,
      montoTotal: 1000,
    });
    expect(res.status).toBe("DEDUCTIBLE");
    expect(res.deductibleAmount).toBe(1000);
    expect(res.ivaAccreditable).toBe(160);
    expect(res.fundamentosLegales?.length).toBeGreaterThan(0);
  });

  it("marca NO_DEDUCTIBLE (0%) combustible pagado en efectivo aunque sea menor a $2,000 MXN (Art. 27 III LISR)", () => {
    const dictamen = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "GASA010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 500,
      ivaTrasladado: 80,
      total: 580,
      paymentMethod: "PUE",
      paymentForm: "01",
      conceptos: [{ claveProdServ: "15101514", descripcion: "Gasolina Magna", importe: 500 }],
    });
    expect(dictamen.status).toBe("NO_DEDUCTIBLE");
    expect(dictamen.deductibleAmount).toBe(0);
    expect(dictamen.nonDeductibleAmount).toBe(500);
    expect(dictamen.ivaAccreditable).toBe(0);
    expect(dictamen.ivaNonAccreditable).toBe(80);
    expect(dictamen.tipoSupuestoEspecial).toBe("combustible_efectivo");
    expect(dictamen.rulesApplied.find((r) => r.code === "R020")?.result).toBe("FAILED");
  });

  it("aplica 8.5% deducible y 91.5% no deducible en consumos en restaurantes locales (Art. 28 XX LISR)", () => {
    const dictamen = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "REST010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 1000,
      ivaTrasladado: 160,
      total: 1160,
      paymentMethod: "PUE",
      paymentForm: "04",
      conceptos: [
        { claveProdServ: "90101501", descripcion: "Consumo de alimentos", importe: 1000 },
      ],
    });
    expect(dictamen.status).toBe("PARCIALMENTE_DEDUCIBLE");
    expect(dictamen.porcentajeDeducible).toBe(8.5);
    expect(dictamen.deductibleAmount).toBe(85);
    expect(dictamen.nonDeductibleAmount).toBe(915);
    expect(dictamen.ivaAccreditable).toBe(13.6);
    expect(dictamen.ivaNonAccreditable).toBe(146.4);
    expect(dictamen.tipoSupuestoEspecial).toBe("restaurante_8_5");
  });

  it("marca NO_DEDUCTIBLE comprobantes con UsoCFDI S01 o deducción personal D01 en Persona Moral", () => {
    const s01 = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "S01",
      subtotal: 1000,
      ivaTrasladado: 160,
      total: 1160,
      paymentMethod: "PUE",
      paymentForm: "03",
    });
    expect(s01.status).toBe("NO_DEDUCTIBLE");
    expect(s01.rulesApplied.find((r) => r.code === "R022")?.result).toBe("FAILED");

    const d01EnPm = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "HOSP010101AAA",
      rfcReceptor: "EMP010101BBB",
      regimenReceptor: "601",
      usoCfdi: "D01",
      subtotal: 2000,
      ivaTrasladado: 320,
      total: 2320,
      paymentMethod: "PUE",
      paymentForm: "03",
    });
    expect(d01EnPm.status).toBe("NO_DEDUCTIBLE");
    expect(d01EnPm.tipoSupuestoEspecial).toBe("uso_cfdi_invalido");
  });

  it("aplica tope de $175,000 en adquisición de automóvil y prorratea IVA acreditable (Art. 36 II LISR)", () => {
    const auto = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "AGEN010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "I03",
      subtotal: 350000,
      ivaTrasladado: 56000,
      total: 406000,
      paymentMethod: "PUE",
      paymentForm: "03",
      conceptos: [{ claveProdServ: "25101503", descripcion: "Automóvil sedán", importe: 350000 }],
    });
    expect(auto.status).toBe("PARCIALMENTE_DEDUCIBLE");
    expect(auto.deductibleAmount).toBe(175000);
    expect(auto.nonDeductibleAmount).toBe(175000);
    expect(auto.ivaAccreditable).toBe(28000);
    expect(auto.ivaNonAccreditable).toBe(28000);
    expect(auto.porcentajeDeducible).toBe(50);
  });

  it("difiere el IVA a cuenta pendiente (119.01) en PPD sin REP sin inventar 50% de deducibilidad", () => {
    const dfn = crearDfnBase({
      payment: {
        paymentMethod: "PPD",
        paymentForm: "99",
        paymentFormDescription: "Por definir",
        bankAccount: "",
      },
    });
    evaluarDeducibilidadDfn(dfn);
    construirPolizaDraft(dfn);

    expect(dfn.deductibility.status).toBe("DEDUCTIBLE");
    expect(dfn.deductibility.deductibleAmount).toBe(1000);
    expect(dfn.deductibility.ivaAccreditable).toBe(0);
    expect(dfn.deductibility.ivaDiferidoPpd).toBe(160);
    expect(dfn.deductibility.ivaNonAccreditable).toBe(0);

    const cuenta119 = dfn.policyDraft.entries.find((e) => e.account === "119.01");
    expect(cuenta119?.debit).toBe(160);
    expect(dfn.policyDraft.entries.find((e) => e.account === "118.01")).toBeUndefined();
  });

  it("observa CFDI de servicios PF → PM sin retenciones declaradas y bloquea PUE + FormaPago 99", () => {
    const pfPmSinRet = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PEPJ850101AAA",
      regimenEmisor: "612",
      rfcReceptor: "EMP010101BBB",
      regimenReceptor: "601",
      usoCfdi: "G03",
      subtotal: 10000,
      ivaTrasladado: 1600,
      total: 11600,
      retIsr: 0,
      retIva: 0,
      paymentMethod: "PUE",
      paymentForm: "03",
      conceptos: [
        {
          claveProdServ: "80101500",
          descripcion: "Honorarios consultoría",
          importe: 10000,
          naturaleza: "servicio",
        },
      ],
    });
    expect(pfPmSinRet.status).toBe("OBSERVADO");
    expect(pfPmSinRet.rulesApplied.find((r) => r.code === "R027")?.result).toBe("WARNING");

    const pue99 = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 1000,
      ivaTrasladado: 160,
      total: 1160,
      paymentMethod: "PUE",
      paymentForm: "99",
    });
    expect(pue99.status).toBe("NO_DEDUCTIBLE");
    expect(pue99.rulesApplied.find((r) => r.code === "R025")?.result).toBe("FAILED");
  });

  it("renderiza dictamen y alertas ampliadas en EscudoFiscalPanel y bloquea confirmación masiva de riesgo", () => {
    const diag = evaluarEscudoFiscalPuro({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      paymentForm: "04",
      paymentMethod: "PUE",
      subtotal: 1000,
      ivaTrasladado: 160,
      total: 1160,
      moneda: "MXN",
      emisorRfc: "REST010101AAA",
      receptorRfc: "EMP010101BBB",
      usoCfdi: "G03",
      repCount: null,
      conceptos: [{ claveProdServ: "90101501", descripcion: "Consumo restaurante", importe: 1000 }],
    });

    expect(diag.bloqueadoParaLote).toBe(true);
    expect(diag.alertas.map((a) => a.codigo)).toContain("RESTAURANTE_PARCIAL_8_5");

    render(<EscudoFiscalPanel diagnostico={diag} cargando={false} />);
    expect(screen.getByLabelText(/Dictamen automático de deducibilidad/i)).toHaveTextContent(
      /Parcialmente deducible \(8\.5%\)/i,
    );
    expect(screen.getByText(/\$85\.00/)).toBeInTheDocument();

    const candidatoBase: CandidatoConfirmacionMasiva = {
      id: "c1",
      uuid: UUID_OK,
      direccion: "recibida",
      counterpartyRfc: "GASA010101AAA",
      counterpartyName: "Gasolinera SA",
      issueDate: "2026-12-01",
      total: 600,
      currency: "MXN",
      cfdiType: "I",
      paymentForm: "01",
      paymentMethod: "PUE",
      cancelado: false,
      yaConfirmado: false,
      clasesDistintasCount: 1,
      status: "suggested",
      confidence: 0.95,
      suggestionOrigin: "supplier_rule",
      isShadow: false,
      satGroupingCode: "601.50",
      businessContext: "gasto_general",
      targetSubmodule: "gastos",
      tieneCombustible: true,
      usoCfdi: "G03",
    };

    const lote = agruparSugeridosParaConfirmacionMasiva([
      candidatoBase,
      {
        ...candidatoBase,
        id: "c2",
        uuid: "22222222-2222-4333-8444-555555555555",
        paymentForm: "03",
        tieneCombustible: false,
        usoCfdi: "S01",
      },
      {
        ...candidatoBase,
        id: "c3",
        uuid: "33333333-2222-4333-8444-555555555555",
        paymentForm: "99",
        paymentMethod: "PUE",
        tieneCombustible: false,
      },
    ]);

    expect(lote.totalElegibles).toBe(0);
    expect(lote.totalBloqueados).toBe(3);
  });
});
