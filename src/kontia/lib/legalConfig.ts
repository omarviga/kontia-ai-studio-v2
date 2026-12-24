/**
 * KONTIA — Datos del titular para documentos legales
 * ---------------------------------------------------------------------------
 * Datos tomados del Contrato marco de KONTIA Cloud (PROTEUS DIGITAL MEDIA,
 * S.A.S.), Anexo A (Orden de Servicio) y Anexo B (Tratamiento de Datos y
 * Seguridad).
 */
export interface LegalConfig {
  marca: string;
  version: string;
  ultimaActualizacion: string;
  correoPrivacidad: string;
  correoLegal: string;
  correoIncidentes: string;
  correoSoporte: string;
  horarioSoporte: string;
  representanteLegal: string | null;
  razonSocial: string | null;
  rfc: string | null;
  domicilioFiscal: string | null;
  ciudadJurisdiccion: string | null;
}

export const LEGAL_CONFIG: LegalConfig = {
  marca: "KONTIA Cloud",
  version: "2.2",
  ultimaActualizacion: "24 de diciembre de 2026",
  correoPrivacidad: "omarvieyra@hotmail.com",
  correoLegal: "omarvieyra@hotmail.com",
  correoIncidentes: "omarvieyra@hotmail.com",
  correoSoporte: "omarvieyra@hotmail.com",
  horarioSoporte: "lunes a viernes de 9:00 a 18:00 horas, hora de Acámbaro, Guanajuato",
  representanteLegal: "José Omar Vieyra García",
  razonSocial: "PROTEUS DIGITAL MEDIA, S.A.S.",
  rfc: "PDM200828LC2",
  domicilioFiscal: "Av. San Antonio 207, Col. San Isidro, Acámbaro, Guanajuato, C.P. 38670",
  ciudadJurisdiccion: "Acámbaro, Guanajuato",
};

export function camposLegalesPendientes(config: LegalConfig = LEGAL_CONFIG): string[] {
  const pendientes: string[] = [];
  if (!config.razonSocial?.trim()) pendientes.push("razón social o nombre del titular");
  if (!config.rfc?.trim()) pendientes.push("RFC");
  if (!config.domicilioFiscal?.trim()) pendientes.push("domicilio fiscal completo");
  if (!config.ciudadJurisdiccion?.trim()) pendientes.push("ciudad y estado de jurisdicción");
  return pendientes;
}
