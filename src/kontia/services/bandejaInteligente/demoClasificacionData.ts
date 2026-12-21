/**
 * KONTIA — Datos y reglas sembradas para el modo demostración
 * ---------------------------------------------------------------------------
 * Garantiza que un despacho nuevo pueda ver CFDIs clasificados de inmediato
 * al entrar al demo o probar la Bandeja Inteligente sin depender de la BD.
 */
import type { ClassificationRule } from '@/kontia/services/classificationRules';
import type { ClassificationContext, SupplierClassificationHistory } from '@/kontia/services/motorClasificacion';
import type { SatGroup } from '@/kontia/services/satGroupingCatalog';
import type { ContextoClasificacionDfn } from './clasificacionCanonica';

export const DEMO_EMPRESA_RFC = 'EKU9003173C9';

const g = (code: string, name: string, nature: SatGroup['nature'] = 'deudora'): SatGroup => ({
  code,
  name,
  level: 2,
  parentCode: code.slice(0, 3),
  isPostable: true,
  nature,
  releaseVersion: '2026-01',
});

export const SAT_GROUPS_DEMO: SatGroup[] = [
  g('156.01', 'Equipo de cómputo'),
  g('160.01', 'Otros activos fijos'),
  g('401.02', 'Ingresos gravados a tasa 16%', 'acreedora'),
  g('502.01', 'Compras nacionales'),
  g('601.32', 'Servicios administrativos'),
  g('601.34', 'Honorarios a personas morales'),
  g('601.48', 'Combustibles y lubricantes'),
  g('601.49', 'Viáticos y gastos de viaje'),
  g('601.50', 'Teléfono, internet'),
  g('601.55', 'Papelería y artículos de oficina'),
  g('601.84', 'Otros gastos generales'),
  g('602.56', 'Fletes y acarreos'),
  g('603.03', 'Mantenimiento y conservación'),
];

export const REGLAS_DEMO_SEMBRADAS: ClassificationRule[] = [
  {
    id: 'demo-rule-papeleria',
    tenantId: 'demo',
    clientRfc: DEMO_EMPRESA_RFC,
    productServicePrefix: '141115',
    matchLevel: 'class',
    direccion: 'recibida',
    businessContext: 'gasto_general',
    satGroupingCode: '601.55',
    targetSubmodule: 'gastos',
    priority: 100,
    isActive: true,
  },
  {
    id: 'demo-rule-hospedaje',
    tenantId: 'demo',
    clientRfc: DEMO_EMPRESA_RFC,
    productServicePrefix: '781115',
    matchLevel: 'class',
    direccion: 'recibida',
    businessContext: 'gasto_general',
    satGroupingCode: '601.49',
    targetSubmodule: 'viaticos',
    priority: 100,
    isActive: true,
  },
  {
    id: 'demo-rule-soporte-ti',
    tenantId: 'demo',
    clientRfc: DEMO_EMPRESA_RFC,
    productServicePrefix: '811118',
    matchLevel: 'class',
    direccion: 'recibida',
    businessContext: 'gasto_general',
    satGroupingCode: '601.50',
    targetSubmodule: 'gastos',
    priority: 100,
    isActive: true,
  },
  {
    id: 'demo-rule-ingresos-consultoria',
    tenantId: 'demo',
    clientRfc: DEMO_EMPRESA_RFC,
    productServicePrefix: '801015',
    matchLevel: 'class',
    direccion: 'emitida',
    businessContext: 'ingreso',
    satGroupingCode: '401.02',
    targetSubmodule: 'ventas',
    priority: 100,
    isActive: true,
  },
];

export const HISTORIAL_DEMO_SEMBRADO: SupplierClassificationHistory[] = [
  {
    issuerRfc: 'INS950401KK1',
    productServiceCode: '01010101',
    satGroupingCode: '601.55',
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    direccion: 'recibida',
    confirmationsCount: 4,
  },
];

export const XMLS_DEMO_INICIALES: string[] = [
  // 1. Gasto con regla sembrada (Papelería → 601.55)
  `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Fecha="2026-12-03T11:20:00" SubTotal="1500" Total="1740" Moneda="MXN" TipoDeComprobante="I" MetodoPago="PUE" FormaPago="03"><cfdi:Emisor Rfc="PAP920310AB1" Nombre="Papelera del Centro SA de CV" RegimenFiscal="601"/><cfdi:Receptor Rfc="${DEMO_EMPRESA_RFC}" Nombre="Empresa Demo SA de CV" DomicilioFiscalReceptor="06600" UsoCFDI="G03"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="14111507" Descripcion="Hojas blancas carta y toner oficina" Cantidad="3" ClaveUnidad="XBX" ValorUnitario="500" Importe="1500"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="240"><cfdi:Traslados><cfdi:Traslado Impuesto="002" TasaOCuota="0.160000" Importe="240"/></cfdi:Traslados></cfdi:Impuestos><cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="demo-1111-1111-1111-000000000001"/></cfdi:Complemento></cfdi:Comprobante>`,

  // 2. Viático hospedaje con regla sembrada (78111500 → 601.49 / viaticos)
  `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Fecha="2026-12-02T10:00:00" SubTotal="2800" Total="3248" Moneda="MXN" TipoDeComprobante="I" MetodoPago="PUE" FormaPago="04"><cfdi:Emisor Rfc="HOT010101AAA" Nombre="Hotel Ejecutivo Bajío SA" RegimenFiscal="601"/><cfdi:Receptor Rfc="${DEMO_EMPRESA_RFC}" Nombre="Empresa Demo SA de CV" DomicilioFiscalReceptor="06600" UsoCFDI="G03"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="78111500" Descripcion="Hospedaje viaje auditoría cliente" Cantidad="2" ClaveUnidad="E48" ValorUnitario="1400" Importe="2800"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="448"><cfdi:Traslados><cfdi:Traslado Impuesto="002" TasaOCuota="0.160000" Importe="448"/></cfdi:Traslados></cfdi:Impuestos><cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="demo-2222-2222-2222-000000000002"/></cfdi:Complemento></cfdi:Comprobante>`,

  // 3. Factura mixta (cómputo catálogo semilla + soporte con regla sembrada)
  `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Fecha="2026-12-04T14:10:00" SubTotal="14500" Total="16820" Moneda="MXN" TipoDeComprobante="I" MetodoPago="PPD" FormaPago="99"><cfdi:Emisor Rfc="TEC880512KL9" Nombre="Soluciones Tecnológicas del Norte SA" RegimenFiscal="601"/><cfdi:Receptor Rfc="${DEMO_EMPRESA_RFC}" Nombre="Empresa Demo SA de CV" DomicilioFiscalReceptor="06600" UsoCFDI="I04"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="43211503" Descripcion="Laptop estación contable" Cantidad="1" ClaveUnidad="H87" ValorUnitario="12000" Importe="12000"/><cfdi:Concepto ClaveProdServ="81111805" Descripcion="Configuración inicial y respaldo" Cantidad="1" ClaveUnidad="E48" ValorUnitario="2500" Importe="2500"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="2320"><cfdi:Traslados><cfdi:Traslado Impuesto="002" TasaOCuota="0.160000" Importe="2320"/></cfdi:Traslados></cfdi:Impuestos><cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="demo-3333-3333-3333-000000000003"/></cfdi:Complemento></cfdi:Comprobante>`,

  // 4. Proveedor recurrente con clave genérica 01010101 resuelto por memoria del proveedor
  `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Fecha="2026-12-05T09:15:00" SubTotal="850" Total="986" Moneda="MXN" TipoDeComprobante="I" MetodoPago="PUE" FormaPago="03"><cfdi:Emisor Rfc="INS950401KK1" Nombre="Insumos Generales del Bajío SA" RegimenFiscal="601"/><cfdi:Receptor Rfc="${DEMO_EMPRESA_RFC}" Nombre="Empresa Demo SA de CV" DomicilioFiscalReceptor="06600" UsoCFDI="G03"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="01010101" Descripcion="Suministros mensuales de oficina" Cantidad="1" ClaveUnidad="ACT" ValorUnitario="850" Importe="850"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="136"><cfdi:Traslados><cfdi:Traslado Impuesto="002" TasaOCuota="0.160000" Importe="136"/></cfdi:Traslados></cfdi:Impuestos><cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="demo-4444-4444-4444-000000000004"/></cfdi:Complemento></cfdi:Comprobante>`,

  // 5. CFDI Emitido de ingresos (regla sembrada 801015 → 401.02)
  `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Fecha="2026-12-06T16:40:00" SubTotal="15000" Total="17400" Moneda="MXN" TipoDeComprobante="I" MetodoPago="PUE" FormaPago="03"><cfdi:Emisor Rfc="${DEMO_EMPRESA_RFC}" Nombre="Empresa Demo SA de CV" RegimenFiscal="601"/><cfdi:Receptor Rfc="CLI040809MN2" Nombre="Comercializadora Cliente SA de CV" DomicilioFiscalReceptor="11560" UsoCFDI="G03"/><cfdi:Conceptos><cfdi:Concepto ClaveProdServ="80101501" Descripcion="Igualas mensuales de asesoría contable" Cantidad="1" ClaveUnidad="E48" ValorUnitario="15000" Importe="15000"/></cfdi:Conceptos><cfdi:Impuestos TotalImpuestosTrasladados="2400"><cfdi:Traslados><cfdi:Traslado Impuesto="002" TasaOCuota="0.160000" Importe="2400"/></cfdi:Traslados></cfdi:Impuestos><cfdi:Complemento><tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="demo-5555-5555-5555-000000000005"/></cfdi:Complemento></cfdi:Comprobante>`,
];

export function crearContextoDemoClasificacion(satGroups: SatGroup[] = SAT_GROUPS_DEMO): ContextoClasificacionDfn {
  const motor: ClassificationContext = {
    tenantId: 'demo',
    clientRfc: DEMO_EMPRESA_RFC,
    rules: REGLAS_DEMO_SEMBRADAS,
    satGroups,
    supplierHistory: HISTORIAL_DEMO_SEMBRADO,
    enableSeedFallback: true,
    defaultBusinessContext: 'gasto_general',
    activoFijoThreshold: 5000,
  };
  return {
    empresaRfc: DEMO_EMPRESA_RFC,
    motor,
  };
}
