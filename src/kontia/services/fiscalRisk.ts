/**
 * Riesgo fiscal de comprobantes con errores formales.
 *
 * Las cifras son las publicadas en el CFF vigente (última actualización de
 * multas 2026). No son una determinación de la autoridad: dependen de las
 * facultades de comprobación, reincidencia, corrección espontánea y defensa.
 *
 * No se afirma delito por un error de forma. El artículo 113 Bis sólo aplica
 * cuando el comprobante ampara operaciones inexistentes, falsas o simuladas.
 */
export interface RiesgoFiscal {
  impacto: string;
  multaExpedicion?: string;
  multaCancelacion?: string;
  consecuenciaLegal: string;
  fundamento: string[];
  accion: string;
}

const NO_ES_DELITO =
  'Es una infracción administrativa. No es delito por sí sola; el artículo 113 Bis del CFF sólo aplica si el comprobante ampara operaciones inexistentes, falsas o simuladas.';

export const RIESGO_PUBLICO_GENERAL: RiesgoFiscal = {
  impacto:
    'El comprobante no reúne los requisitos de una factura global. El receptor no puede deducir ni acreditar las cantidades y puede rechazarlo; el emisor queda expuesto a la revisión de la autoridad.',
  multaExpedicion:
    'Multa de $22,300.00 a $127,530.00 por expedir comprobantes sin los requisitos legales (CFF 84, fracción IV, inciso a), cifras actualizadas 2026).',
  multaCancelacion:
    'Si no se cancela dentro del plazo, multa del 5% al 10% del importe de cada comprobante (CFF 82, fracción XLII).',
  consecuenciaLegal: NO_ES_DELITO,
  fundamento: [
    'CFF 29-A, último párrafo: no deducción ni acreditamiento.',
    'CFF 83, fracción VII: expedir comprobantes sin requisitos o no expedir los del público en general.',
    'CFF 84, fracción IV, inciso a): multa por la infracción.',
    'CFF 81, fracción XLVI y 82, fracción XLII: cancelación extemporánea de CFDI de ingresos emitidos por error.',
  ],
  accion:
    'Revisar el XML, cancelar o reexpedir con los datos correctos dentro del plazo y conservar evidencia. Si el receptor ya lo usó, evaluar nota de crédito y corregir declaraciones con el contador.',
};

export const RIESGO_FORMAL: RiesgoFiscal = {
  impacto:
    'El comprobante tiene una inconsistencia formal. Las cantidades pueden quedar sin deducción o acreditamiento si la autoridad considera que no reúne los requisitos del CFF 29-A.',
  consecuenciaLegal: NO_ES_DELITO,
  fundamento: [
    'CFF 29-A: requisitos del comprobante y pérdida de deducción/acreditamiento.',
    'CFF 29-A, último párrafo: las cantidades no se deducen ni acreditan.',
  ],
  accion:
    'Confirmar el XML original y corregir la forma o el método con el contador antes de usar el comprobante fiscalmente.',
};

export const RIESGO_REVISAR: RiesgoFiscal = {
  impacto:
    'No hay datos suficientes para concluir si el comprobante es una factura global válida. No se debe asumir que cumple ni que incumple.',
  consecuenciaLegal:
    'Sin el XML no se puede determinar la infracción. La advertencia es de revisión, no una sanción.',
  fundamento: ['CFF 29-A y reglas del CFDI global: InformaciónGlobal.'],
  accion:
    'Reimportar el XML original para conservar InformaciónGlobal y volver a ejecutar la revisión.',
};
