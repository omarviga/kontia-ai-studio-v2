/**
 * KONTIA — Carta Porte 3.1: validación formal/estructural (V1–V30)
 * ---------------------------------------------------------------------------
 * Funciones PURAS (sin Supabase): reciben el parseo de `cartaPorteParser.ts`
 * y devuelven hallazgos con código, severidad y mensaje.
 *
 *  · error = viola el XSD del complemento o una regla que el SAT rechaza.
 *  · advertencia = incoherencia detectable que no es por sí misma un
 *    rechazo (o que KONTIA no puede decidir, como las excepciones de
 *    traslado local / ≤ 30 km de la RMF 2.7.7.2.1 y 2.7.7.2.8).
 *
 * AVISO: esta validación es FORMAL/ESTRUCTURAL. No acredita la vigencia de
 * permisos, licencias o pólizas, ni el registro del IdCCP ante el SAT.
 * Tampoco decide si un traslado está exceptuado: un CFDI de traslado SIN
 * complemento es ADVERTENCIA, no error, porque KONTIA no sabe si el viaje
 * fue local o de ≤ 30 km en tramo federal. La lista de «7 excepciones» que
 * circula en blogs NO está verificada y NO se codifica.
 *
 * Cobertura de códigos:
 *  V1 nodo único · V2 versión 3.1 · V3 tipo I/T · V4 CFDI 4.0 · V5 IdCCP ·
 *  V6 TranspInternac · V7 condicionales de internacional · V8 orígenes y
 *  destinos · V9 datos por ubicación · V10 domicilio · V11 origen≠destino
 *  y fechas · V12 distancias · V13 totales de mercancías · V14 suma de
 *  pesos · V15 datos por mercancía · V16 BienesTransp (formato; la columna
 *  de peligrosidad del catálogo no se embebe en v1, ver V28) · V17 seguro
 *  ambiental · V18 ValorMercancia · V19 CantidadTransporta · V20 medios ·
 *  V21 autotransporte · V22 remolque · V23 marítimo/aéreo/ferroviario ·
 *  V24 operador · V25 partes de transporte · V26 reglas tipo T · V27
 *  reglas tipo I · V28 material peligroso sin datos · V29 fecha CFDI vs
 *  salida · V30 numéricos sin negativos ni cero donde el XSD exige > 0.
 */
import {
  CLAVES_SERVICIO_TRANSPORTE,
  configConocida,
  configRequiereRemolque,
  esCveTransporteValido,
  esFiguraValida,
  esPermisoFormatoValido,
  esSubTipoRemFormatoValido,
  esUnidadPesoValida,
} from '@/kontia/services/cartaPorteCatalogos';
import type {
  CartaPorteParseada,
  MedioParseado,
  ParseoCartaPorte,
} from '@/kontia/services/cartaPorteParser';

export type SeveridadHallazgo = 'error' | 'advertencia';

export interface HallazgoCartaPorte {
  codigo: string;
  severidad: SeveridadHallazgo;
  mensaje: string;
  /** Ruta del nodo implicado (p. ej. «CartaPorte/Ubicaciones/Ubicacion[2]»). */
  ruta: string | null;
}

export type EstadoCartaPorte =
  | 'valido'
  | 'advertencias'
  | 'con_errores'
  | 'sin_complemento'
  | 'no_aplica';

export interface ResultadoValidacion {
  hallazgos: HallazgoCartaPorte[];
  errores: number;
  advertencias: number;
  estado: EstadoCartaPorte;
}

/** Tolerancia para comparar sumas con decimales (evita el ruido de coma flotante). */
const TOL = 0.01;

const IDCCP_REGEX = /^CCC[0-9A-Fa-f]{5}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/;
const RFC_REGEX = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const FECHA_HORA_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const PLACA_REGEX = /^[A-Za-z0-9]+$/;
const ANIO_REGEX = /^\d{4}$/;

function fechaValida(valor: string | undefined): boolean {
  if (!valor || !FECHA_HORA_REGEX.test(valor)) return false;
  return Number.isFinite(Date.parse(valor));
}

function sumaCercana(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOL;
}

function hallazgo(
  codigo: string,
  severidad: SeveridadHallazgo,
  mensaje: string,
  ruta: string | null = null,
): HallazgoCartaPorte {
  return { codigo, severidad, mensaje, ruta };
}

/**
 * Hallazgos cuando el CFDI NO trae el complemento.
 *
 * Tipo T sin complemento = ADVERTENCIA (RMF 2.7.7.2.1 traslado local sin
 * tramo federal y 2.7.7.2.8 vehículo ≤ C2 con tramo federal ≤ 30 km): KONTIA
 * no puede saber si el viaje cae en una excepción.
 *
 * Tipo I sin complemento = sin hallazgo en general; sólo una advertencia
 * cuando algún concepto parece un servicio de transporte (claves
 * 78101801/02/06, 78102200, lista NO cerrada): ahí sí conviene revisar si
 * el traslado requería el complemento.
 */
export function hallazgosSinComplemento(
  tipoCfdi: string | undefined,
  clavesProdServConceptos: string[],
): HallazgoCartaPorte[] {
  if (tipoCfdi === 'T') {
    return [
      hallazgo(
        'V1',
        'advertencia',
        'CFDI de traslado sin complemento Carta Porte. Puede estar exceptuado (traslado local sin tramo federal, RMF 2.7.7.2.1, o vehículo ≤ C2 con tramo federal ≤ 30 km, RMF 2.7.7.2.8): KONTIA no puede saber si el viaje fue local o corto, por eso es advertencia y no error.',
        'cfdi:Comprobante/cfdi:Complemento',
      ),
    ];
  }
  if (tipoCfdi === 'I' && clavesProdServConceptos.some((c) => CLAVES_SERVICIO_TRANSPORTE.includes(c))) {
    return [
      hallazgo(
        'V27',
        'advertencia',
        'CFDI de ingreso con un concepto de servicio de transporte y sin complemento Carta Porte: verificar si el traslado requería el complemento.',
        'cfdi:Comprobante/cfdi:Conceptos',
      ),
    ];
  }
  return [];
}

export function derivarEstado(hallazgos: HallazgoCartaPorte[], tieneComplemento: boolean): EstadoCartaPorte {
  if (!tieneComplemento) return 'sin_complemento';
  const errores = hallazgos.filter((h) => h.severidad === 'error').length;
  const advertencias = hallazgos.filter((h) => h.severidad === 'advertencia').length;
  if (errores > 0) return 'con_errores';
  if (advertencias > 0) return 'advertencias';
  return 'valido';
}

function validarUbicaciones(cp: CartaPorteParseada, out: HallazgoCartaPorte[]): void {
  const origenes = cp.ubicaciones.filter((u) => u.tipoUbicacion === 'Origen');
  const destinos = cp.ubicaciones.filter((u) => u.tipoUbicacion === 'Destino');
  // V8
  if (origenes.length < 1 || destinos.length < 1) {
    out.push(
      hallazgo(
        'V8',
        'error',
        `Se requiere al menos 1 Origen y 1 Destino; hay ${origenes.length} origen(es) y ${destinos.length} destino(s).`,
        'CartaPorte/Ubicaciones',
      ),
    );
  }
  // V9
  cp.ubicaciones.forEach((u, i) => {
    const ruta = `CartaPorte/Ubicaciones/Ubicacion[${i + 1}]`;
    if (u.tipoUbicacion !== 'Origen' && u.tipoUbicacion !== 'Destino') {
      out.push(hallazgo('V9', 'error', `TipoUbicacion debe ser «Origen» o «Destino», no «${u.tipoUbicacion ?? ''}».`, ruta));
    }
    if (!u.rfcRemitenteDestinatario || !RFC_REGEX.test(u.rfcRemitenteDestinatario)) {
      out.push(
        hallazgo('V9', 'error', 'RFCRemitenteDestinatario ausente o con formato RFC inválido.', ruta),
      );
    }
    if (!fechaValida(u.fechaHoraSalidaLlegada)) {
      out.push(
        hallazgo('V9', 'error', 'FechaHoraSalidaLlegada ausente o con formato inválido (AAAA-MM-DDThh:mm:ss).', ruta),
      );
    }
    // V10
    if (u.domicilio) {
      const faltantes = [
        !u.domicilio.estado ? 'Estado' : null,
        !u.domicilio.pais ? 'Pais' : null,
        !u.domicilio.codigoPostal ? 'CodigoPostal' : null,
      ].filter(Boolean);
      if (faltantes.length > 0) {
        out.push(
          hallazgo('V10', 'error', `El Domicilio requiere ${faltantes.join(', ')}.`, `${ruta}/Domicilio`),
        );
      } else if (u.domicilio.pais === 'MEX' && !/^\d{5}$/.test(u.domicilio.codigoPostal ?? '')) {
        out.push(
          hallazgo('V10', 'advertencia', 'CodigoPostal mexicano debe tener 5 dígitos.', `${ruta}/Domicilio`),
        );
      }
    }
  });
  // V11: origen ≠ destino y fecha destino no anterior a origen.
  const fechasOrigen = origenes
    .map((u) => u.fechaHoraSalidaLlegada)
    .filter((f): f is string => fechaValida(f))
    .map((f) => Date.parse(f));
  const fechaOrigenMin = fechasOrigen.length > 0 ? Math.min(...fechasOrigen) : null;
  destinos.forEach((d, i) => {
    const ruta = `CartaPorte/Ubicaciones/Ubicacion[Destino ${i + 1}]`;
    if (fechaOrigenMin !== null && fechaValida(d.fechaHoraSalidaLlegada)) {
      if (Date.parse(d.fechaHoraSalidaLlegada as string) < fechaOrigenMin) {
        out.push(
          hallazgo('V11', 'advertencia', 'La fecha de llegada al destino es anterior a la fecha de salida del origen.', ruta),
        );
      }
    }
    for (const o of origenes) {
      const mismoRfc =
        o.rfcRemitenteDestinatario && o.rfcRemitenteDestinatario === d.rfcRemitenteDestinatario;
      const mismoCp =
        o.domicilio?.codigoPostal && o.domicilio.codigoPostal === d.domicilio?.codigoPostal;
      const mismoId =
        o.idUbicacion && o.idUbicacion === d.idUbicacion;
      if (mismoRfc && (mismoCp || mismoId || (!o.domicilio && !d.domicilio))) {
        out.push(
          hallazgo('V11', 'advertencia', 'El origen y el destino parecen el mismo punto (mismo RFC y mismo código postal o mismo IDUbicacion).', ruta),
        );
      }
    }
  });
}

function validarMercancias(cp: CartaPorteParseada, out: HallazgoCartaPorte[]): void {
  // V13
  if (cp.pesoBrutoTotal === null || cp.pesoBrutoTotal <= 0) {
    out.push(
      hallazgo('V13', 'error', 'PesoBrutoTotal es requerido y debe ser mayor que 0.', 'CartaPorte/Mercancias'),
    );
  }
  if (!cp.unidadPeso) {
    out.push(hallazgo('V13', 'error', 'UnidadPeso es requerida (c_ClaveUnidadPeso).', 'CartaPorte/Mercancias'));
  } else if (!esUnidadPesoValida(cp.unidadPeso)) {
    out.push(
      hallazgo('V13', 'advertencia', `UnidadPeso «${cp.unidadPeso}» no está en el catálogo c_ClaveUnidadPeso embebido (snapshot 2026-11-13): verificar contra el catálogo SAT vigente.`, 'CartaPorte/Mercancias'),
    );
  }
  if (cp.numTotalMercancias === null) {
    out.push(
      hallazgo('V13', 'error', 'NumTotalMercancias es requerido.', 'CartaPorte/Mercancias'),
    );
  } else if (cp.numTotalMercancias !== cp.mercancias.length) {
    out.push(
      hallazgo(
        'V13',
        'error',
        `NumTotalMercancias (${cp.numTotalMercancias}) no coincide con el número de nodos Mercancia (${cp.mercancias.length}).`,
        'CartaPorte/Mercancias',
      ),
    );
  }
  // V14: suma de PesoEnKg = PesoBrutoTotal.
  const sumaPesos = cp.mercancias.reduce((acc, m) => acc + (m.pesoEnKg ?? 0), 0);
  const pesosCompletos = cp.mercancias.every((m) => m.pesoEnKg !== null);
  if (cp.pesoBrutoTotal !== null && pesosCompletos && !sumaCercana(sumaPesos, cp.pesoBrutoTotal)) {
    out.push(
      hallazgo(
        'V14',
        'error',
        `La suma de PesoEnKg (${sumaPesos}) no coincide con PesoBrutoTotal (${cp.pesoBrutoTotal}).`,
        'CartaPorte/Mercancias',
      ),
    );
  }
  // V15 / V16 / V18 / V28 por mercancía.
  cp.mercancias.forEach((m, i) => {
    const ruta = `CartaPorte/Mercancias/Mercancia[${i + 1}]`;
    if (!m.bienesTransp || !/^\d{8}$/.test(m.bienesTransp)) {
      out.push(
        hallazgo('V15', 'error', 'BienesTransp es requerido y debe tener 8 dígitos (c_ClaveProdServCP, sólo formato en v1).', ruta),
      );
    }
    // V16: sin snapshot de la columna de peligrosidad del catálogo, sólo se
    // valida el formato (arriba); la peligrosidad declarada se revisa en V28.
    if (!m.descripcion) {
      out.push(hallazgo('V15', 'error', 'Descripcion es requerida.', ruta));
    }
    if (m.cantidad === null || m.cantidad <= 0) {
      out.push(hallazgo('V15', 'error', 'Cantidad es requerida y debe ser mayor que 0.', ruta));
    }
    if (!m.claveUnidad) {
      out.push(hallazgo('V15', 'error', 'ClaveUnidad es requerida.', ruta));
    }
    if (m.pesoEnKg === null || m.pesoEnKg <= 0) {
      out.push(hallazgo('V15', 'error', 'PesoEnKg es requerido y debe ser mayor que 0.', ruta));
    }
    if (m.materialPeligroso === 'Sí') {
      // V28
      if (!m.cveMaterialPeligroso || !m.embalaje) {
        out.push(
          hallazgo('V28', 'error', 'MaterialPeligroso="Sí" exige CveMaterialPeligroso y Embalaje.', ruta),
        );
      }
    } else if (m.materialPeligroso !== undefined && m.materialPeligroso !== 'No') {
      out.push(
        hallazgo('V28', 'error', 'MaterialPeligroso debe ser «Sí» o «No».', ruta),
      );
    }
    // V18 (el negativo lo cubre V30 como error; aquí sólo el cero).
    if (m.valorMercancia !== null) {
      if (m.valorMercancia === 0) {
        out.push(
          hallazgo('V18', 'advertencia', 'ValorMercancia debe ser mayor que 0 cuando existe.', ruta),
        );
      } else if (m.valorMercancia > 0 && !m.moneda) {
        out.push(
          hallazgo('V18', 'advertencia', 'ValorMercancia existe pero no trae Moneda.', ruta),
        );
      }
    }
    // V19
    const idsUbicacion = new Set(
      cp.ubicaciones.map((u) => u.idUbicacion).filter((id): id is string => !!id),
    );
    m.cantidadesTransporta.forEach((ct, j) => {
      const rutaCt = `${ruta}/CantidadTransporta[${j + 1}]`;
      if (ct.cantidad !== null && ct.cantidad <= 0) {
        out.push(hallazgo('V30', 'error', 'CantidadTransporta/Cantidad debe ser mayor que 0.', rutaCt));
      }
      for (const [campo, valor] of [
        ['IDOrigen', ct.idOrigen],
        ['IDDestino', ct.idDestino],
      ] as const) {
        if (!valor) {
          out.push(hallazgo('V19', 'error', `CantidadTransporta requiere ${campo}.`, rutaCt));
        } else if (idsUbicacion.size === 0) {
          out.push(
            hallazgo('V19', 'advertencia', 'No se puede verificar IDOrigen/IDDestino porque las ubicaciones no traen IDUbicacion.', rutaCt),
          );
        } else if (!idsUbicacion.has(valor)) {
          out.push(
            hallazgo('V19', 'error', `${campo} «${valor}» no corresponde a ningún IDUbicacion declarado.`, rutaCt),
          );
        }
      }
    });
  });
}

function validarMedios(cp: CartaPorteParseada, out: HallazgoCartaPorte[]): void {
  // V20
  if (cp.medios.length === 0) {
    out.push(
      hallazgo('V20', 'error', 'Mercancias requiere al menos un medio de transporte (Autotransporte, TransporteMaritimo, TransporteAereo o TransporteFerroviario).', 'CartaPorte/Mercancias'),
    );
    return;
  }
  const hayMaterialPeligroso = cp.mercancias.some((m) => m.materialPeligroso === 'Sí');
  for (const medio of cp.medios) {
    if (medio.tipo === 'Autotransporte') {
      const a = medio.datos;
      const ruta = 'CartaPorte/Mercancias/Autotransporte';
      // PermSCT/NumPermisoSCT: requeridos por el XSD en AutotransporteFederal
      // (la especificación del módulo los lista para marítimo/aéreo, pero el
      // XSD también los exige aquí; un CFDI real con autotransporte los trae).
      if (!a.permSCT || !a.numPermisoSCT) {
        out.push(
          hallazgo('V21', 'error', 'Autotransporte requiere PermSCT y NumPermisoSCT.', ruta),
        );
      } else if (!esPermisoFormatoValido(a.permSCT)) {
        out.push(
          hallazgo('V21', 'advertencia', `PermSCT «${a.permSCT}» no tiene el formato del catálogo c_TipoPermiso (T + 3 letras + 2 dígitos).`, ruta),
        );
      }
      // V21: IdentificacionVehicular + Seguros.
      if (!a.configVehicular && a.pesoBrutoVehicular === null && !a.placaVM && !a.anioModeloVM) {
        out.push(
          hallazgo('V21', 'error', 'Autotransporte requiere IdentificacionVehicular (ConfigVehicular, PesoBrutoVehicular, PlacaVM, AnioModeloVM).', ruta),
        );
      } else {
        if (!a.configVehicular) {
          out.push(hallazgo('V21', 'error', 'ConfigVehicular es requerida (c_ConfigAutotransporte).', `${ruta}/IdentificacionVehicular`));
        } else if (!configConocida(a.configVehicular)) {
          out.push(
            hallazgo('V21', 'advertencia', `ConfigVehicular «${a.configVehicular}» no está en la lista de referencia de c_ConfigAutotransporte (snapshot 2026-11-13): verificar contra el catálogo SAT vigente.`, `${ruta}/IdentificacionVehicular`),
          );
        }
        if (a.pesoBrutoVehicular === null || a.pesoBrutoVehicular <= 0) {
          out.push(hallazgo('V21', 'error', 'PesoBrutoVehicular es requerido y debe ser mayor que 0.', `${ruta}/IdentificacionVehicular`));
        }
        if (!a.placaVM || !PLACA_REGEX.test(a.placaVM)) {
          out.push(
            hallazgo('V21', 'error', 'PlacaVM es requerida y debe ser alfanumérica, sin guiones ni espacios.', `${ruta}/IdentificacionVehicular`),
          );
        }
        if (!a.anioModeloVM || !ANIO_REGEX.test(a.anioModeloVM)) {
          out.push(hallazgo('V21', 'error', 'AnioModeloVM es requerido y debe tener 4 dígitos.', `${ruta}/IdentificacionVehicular`));
        }
        // V22: remolque si la configuración lo exige.
        const exigeRemolque = configRequiereRemolque(a.configVehicular);
        if (exigeRemolque === true && a.remolques.length === 0) {
          out.push(
            hallazgo('V22', 'error', `La configuración ${a.configVehicular} exige el nodo Remolques y no trae ninguno.`, ruta),
          );
        } else if (exigeRemolque === null && a.configVehicular) {
          out.push(
            hallazgo('V22', 'advertencia', `No se pudo determinar si la configuración ${a.configVehicular} exige remolque (fuera de la lista de referencia): verificar contra c_ConfigAutotransporte y c_SubTipoRem.`, ruta),
          );
        }
        for (const [j, r] of a.remolques.entries()) {
          const rutaRem = `${ruta}/Remolques/Remolque[${j + 1}]`;
          if (!r.subTipoRem) {
            out.push(hallazgo('V22', 'error', 'Remolque requiere SubTipoRem (c_SubTipoRem).', rutaRem));
          } else if (!esSubTipoRemFormatoValido(r.subTipoRem)) {
            out.push(
              hallazgo('V22', 'advertencia', `SubTipoRem «${r.subTipoRem}» no tiene el formato del catálogo c_SubTipoRem (CTR + 3 dígitos).`, rutaRem),
            );
          }
          if (!r.placa) {
            out.push(hallazgo('V22', 'error', 'Remolque requiere Placa.', rutaRem));
          }
        }
      }
      if (!a.aseguraRespCivil || !a.polizaRespCivil) {
        out.push(
          hallazgo('V21', 'error', 'Autotransporte requiere Seguros con AseguraRespCivil y PolizaRespCivil.', `${ruta}/Seguros`),
        );
      }
      // V17: material peligroso exige seguro ambiental.
      if (hayMaterialPeligroso && (!a.aseguraMedAmbiente || !a.polizaMedAmbiente)) {
        out.push(
          hallazgo('V17', 'error', 'Hay material peligroso y el autotransporte no trae AseguraMedAmbiente ni PolizaMedAmbiente en Seguros.', `${ruta}/Seguros`),
        );
      }
    } else if (medio.tipo === 'Maritimo') {
      const m = medio.datos;
      const ruta = 'CartaPorte/Mercancias/TransporteMaritimo';
      const faltantes: string[] = [];
      if (!m.permSCT) faltantes.push('PermSCT');
      if (!m.numPermisoSCT) faltantes.push('NumPermisoSCT');
      if (!m.tipoEmbarcacion) faltantes.push('TipoEmbarcacion');
      if (!m.matricula) faltantes.push('Matricula');
      if (!m.numeroOMI) faltantes.push('NumeroOMI');
      if (!m.nacionalidadEmbarc) faltantes.push('NacionalidadEmbarc');
      if (!m.unidadesDeArqBruto) faltantes.push('UnidadesDeArqBruto');
      if (!m.tipoCarga) faltantes.push('TipoCarga');
      if (!m.nombreAgenteNaviero) faltantes.push('NombreAgenteNaviero');
      if (!m.numAutorizacionNaviero) faltantes.push('NumAutorizacionNaviero');
      if (faltantes.length > 0) {
        out.push(hallazgo('V23', 'error', `TransporteMaritimo requiere: ${faltantes.join(', ')}.`, ruta));
      }
      if (m.permSCT && !esPermisoFormatoValido(m.permSCT)) {
        out.push(hallazgo('V23', 'advertencia', `PermSCT «${m.permSCT}» no tiene el formato del catálogo c_TipoPermiso.`, ruta));
      }
    } else if (medio.tipo === 'Aereo') {
      const m = medio.datos;
      const ruta = 'CartaPorte/Mercancias/TransporteAereo';
      const faltantes: string[] = [];
      if (!m.permSCT) faltantes.push('PermSCT');
      if (!m.numPermisoSCT) faltantes.push('NumPermisoSCT');
      if (!m.numeroGuia) faltantes.push('NumeroGuia');
      if (!m.codigoTransportista) faltantes.push('CodigoTransportista');
      if (faltantes.length > 0) {
        out.push(hallazgo('V23', 'error', `TransporteAereo requiere: ${faltantes.join(', ')}.`, ruta));
      }
      if (m.permSCT && !esPermisoFormatoValido(m.permSCT)) {
        out.push(hallazgo('V23', 'advertencia', `PermSCT «${m.permSCT}» no tiene el formato del catálogo c_TipoPermiso.`, ruta));
      }
    } else {
      const m = medio.datos;
      const ruta = 'CartaPorte/Mercancias/TransporteFerroviario';
      const faltantes: string[] = [];
      if (!m.tipoDeServicio) faltantes.push('TipoDeServicio');
      if (!m.tipoDeTrafico) faltantes.push('TipoDeTrafico');
      if (!m.tieneDerechosDePaso) faltantes.push('DerechosDePaso');
      if (m.numCarros === 0) faltantes.push('Carro');
      if (faltantes.length > 0) {
        out.push(hallazgo('V23', 'error', `TransporteFerroviario requiere: ${faltantes.join(', ')}.`, ruta));
      }
    }
  }
}

function validarFiguras(cp: CartaPorteParseada, out: HallazgoCartaPorte[]): void {
  // V24: al menos un Operador (01) con RFC, licencia y nombre.
  const operadores = cp.figuras.filter((f) => f.tipoFigura === '01');
  if (operadores.length === 0) {
    out.push(
      hallazgo('V24', 'error', 'FiguraTransporte requiere al menos un TiposFigura con TipoFigura="01" (Operador).', 'CartaPorte/FiguraTransporte'),
    );
  }
  cp.figuras.forEach((f, i) => {
    const ruta = `CartaPorte/FiguraTransporte/TiposFigura[${i + 1}]`;
    if (!f.tipoFigura || !esFiguraValida(f.tipoFigura)) {
      out.push(
        hallazgo('V24', 'error', `TipoFigura debe ser 01, 02, 03 o 04 (c_FiguraTransporte), no «${f.tipoFigura ?? ''}».`, ruta),
      );
    }
    if (f.tipoFigura === '01') {
      if (!f.rfcFigura || !RFC_REGEX.test(f.rfcFigura)) {
        out.push(hallazgo('V24', 'error', 'El Operador requiere RFCFigura con formato RFC.', ruta));
      }
      if (!f.numLicencia || f.numLicencia.length < 6 || f.numLicencia.length > 16) {
        out.push(hallazgo('V24', 'error', 'El Operador requiere NumLicencia de 6 a 16 caracteres.', ruta));
      }
      if (!f.nombreFigura) {
        out.push(hallazgo('V24', 'error', 'El Operador requiere NombreFigura.', ruta));
      }
    }
    // V25: 02/03 llevan PartesTransporte.
    if ((f.tipoFigura === '02' || f.tipoFigura === '03') && f.partesTransporte.length === 0) {
      out.push(
        hallazgo('V25', 'error', `TipoFigura "${f.tipoFigura}" requiere PartesTransporte/ParteTransporte.`, ruta),
      );
    }
  });
}

function validarReglasCfdi(parseo: ParseoCartaPorte, out: HallazgoCartaPorte[]): void {
  const c = parseo.comprobante;
  // V3 / V4
  if (c.tipoDeComprobante !== 'I' && c.tipoDeComprobante !== 'T') {
    out.push(
      hallazgo('V3', 'error', `TipoDeComprobante debe ser I (ingreso) o T (traslado), no «${c.tipoDeComprobante ?? ''}».`, 'cfdi:Comprobante'),
    );
  }
  if (c.version !== '4.0') {
    out.push(hallazgo('V4', 'error', `El Comprobante debe ser versión 4.0, no «${c.version ?? ''}».`, 'cfdi:Comprobante'));
  }
  if (c.tipoDeComprobante === 'T') {
    // V26
    if (c.subtotal !== 0) {
      out.push(hallazgo('V26', 'error', `En tipo T el SubTotal debe ser 0, no ${c.subtotal ?? 'ausente'}.`, 'cfdi:Comprobante'));
    }
    if (c.total !== 0) {
      out.push(hallazgo('V26', 'error', `En tipo T el Total debe ser 0, no ${c.total ?? 'ausente'}.`, 'cfdi:Comprobante'));
    }
    if (c.moneda !== 'XXX') {
      out.push(hallazgo('V26', 'error', `En tipo T la Moneda debe ser «XXX», no «${c.moneda ?? ''}».`, 'cfdi:Comprobante'));
    }
    if (c.formaPago || c.metodoPago) {
      out.push(hallazgo('V26', 'error', 'En tipo T no debe haber FormaPago ni MetodoPago.', 'cfdi:Comprobante'));
    }
    if (c.emisorRfc && c.receptorRfc && c.emisorRfc !== c.receptorRfc) {
      out.push(hallazgo('V26', 'error', 'En tipo T el RFC del emisor y del receptor deben ser el mismo.', 'cfdi:Comprobante'));
    }
    if (c.receptorUsoCfdi !== 'S01') {
      out.push(hallazgo('V26', 'error', `En tipo T el UsoCFDI debe ser «S01», no «${c.receptorUsoCfdi ?? ''}».`, 'cfdi:Comprobante'));
    }
    if (c.tieneImpuestos) {
      out.push(hallazgo('V26', 'error', 'En tipo T no debe haber impuestos.', 'cfdi:Comprobante'));
    }
  }
  if (c.tipoDeComprobante === 'I') {
    // V27
    if (c.total === null || c.total <= 0) {
      out.push(hallazgo('V27', 'error', `En tipo I el Total debe ser mayor que 0, no ${c.total ?? 'ausente'}.`, 'cfdi:Comprobante'));
    }
    if (c.moneda === 'XXX') {
      out.push(hallazgo('V27', 'error', 'En tipo I la Moneda no puede ser «XXX».', 'cfdi:Comprobante'));
    }
    if (!c.formaPago || !c.metodoPago) {
      out.push(hallazgo('V27', 'error', 'En tipo I se requieren FormaPago y MetodoPago.', 'cfdi:Comprobante'));
    }
    const fueraDeLista = c.clavesProdServConceptos.filter((k) => !CLAVES_SERVICIO_TRANSPORTE.includes(k));
    if (c.clavesProdServConceptos.length > 0 && fueraDeLista.length > 0) {
      out.push(
        hallazgo(
          'V27',
          'advertencia',
          `Concepto(s) con clave de servicio fuera de la lista de referencia de transporte (${fueraDeLista.join(', ')}): la lista no es cerrada, verificar contra el instructivo de llenado.`,
          'cfdi:Comprobante/cfdi:Conceptos',
        ),
      );
    }
  }
}

/**
 * Valida un CFDI ya parseado. Si no trae el complemento, devuelve los
 * hallazgos de `hallazgosSinComplemento` (el servicio decide el estado
 * sin_complemento antes de persistir).
 */
export function validarCartaPorte(parseo: ParseoCartaPorte): ResultadoValidacion {
  const cp = parseo.cartaPorte;
  if (!cp) {
    const hallazgos = hallazgosSinComplemento(
      parseo.comprobante.tipoDeComprobante,
      parseo.comprobante.clavesProdServConceptos,
    );
    return {
      hallazgos,
      errores: hallazgos.filter((h) => h.severidad === 'error').length,
      advertencias: hallazgos.filter((h) => h.severidad === 'advertencia').length,
      estado: 'sin_complemento',
    };
  }
  const out: HallazgoCartaPorte[] = [];
  // V1: sólo una sección por CFDI.
  if (parseo.nodosCartaPorte > 1) {
    out.push(
      hallazgo('V1', 'error', `Sólo puede haber una sección CartaPorte por CFDI; hay ${parseo.nodosCartaPorte}.`, 'cfdi:Comprobante/cfdi:Complemento'),
    );
  }
  // V2
  if (cp.version !== '3.1') {
    out.push(hallazgo('V2', 'error', `La versión del complemento debe ser «3.1», no «${cp.version ?? ''}».`, 'CartaPorte'));
  }
  // V5
  if (!cp.idccp || !IDCCP_REGEX.test(cp.idccp)) {
    out.push(
      hallazgo('V5', 'error', 'IdCCP es requerido y debe cumplir el formato CCC + 33 caracteres hexadecimales con guiones.', 'CartaPorte'),
    );
  }
  // V6 / V7
  if (cp.transpInternac !== 'Sí' && cp.transpInternac !== 'No') {
    out.push(hallazgo('V6', 'error', 'TranspInternac es requerido y debe ser «Sí» o «No».', 'CartaPorte'));
  } else if (cp.transpInternac === 'Sí') {
    const faltantes: string[] = [];
    if (!cp.entradaSalidaMerc) faltantes.push('EntradaSalidaMerc');
    if (!cp.paisOrigenDestino || !/^[A-Z]{3}$/.test(cp.paisOrigenDestino)) faltantes.push('PaisOrigenDestino (3 letras)');
    if (!cp.viaEntradaSalida) faltantes.push('ViaEntradaSalida');
    else if (!esCveTransporteValido(cp.viaEntradaSalida)) {
      out.push(
        hallazgo('V7', 'error', `ViaEntradaSalida «${cp.viaEntradaSalida}» no está en c_CveTransporte (01–05).`, 'CartaPorte'),
      );
    }
    if (cp.regimenesAduaneros.length === 0) faltantes.push('RegimenesAduaneros/RegimenAduaneroCCP');
    if (faltantes.length > 0) {
      out.push(
        hallazgo('V7', 'error', `Con TranspInternac="Sí" se requieren: ${faltantes.join(', ')}.`, 'CartaPorte'),
      );
    }
  } else {
    const presentes: string[] = [];
    if (cp.entradaSalidaMerc) presentes.push('EntradaSalidaMerc');
    if (cp.paisOrigenDestino) presentes.push('PaisOrigenDestino');
    if (cp.viaEntradaSalida) presentes.push('ViaEntradaSalida');
    if (cp.regimenesAduaneros.length > 0) presentes.push('RegimenesAduaneros');
    if (presentes.length > 0) {
      out.push(
        hallazgo('V7', 'error', `Con TranspInternac="No" no deben existir: ${presentes.join(', ')}.`, 'CartaPorte'),
      );
    }
  }
  // V12: TotalDistRec = suma de DistanciaRecorrida (destinos).
  const destinos = cp.ubicaciones.filter((u) => u.tipoUbicacion === 'Destino');
  destinos.forEach((d, i) => {
    if (d.distanciaRecorrida === null || d.distanciaRecorrida <= 0) {
      out.push(
        hallazgo('V12', 'error', 'Cada Destino requiere DistanciaRecorrida mayor que 0.', `CartaPorte/Ubicaciones/Ubicacion[Destino ${i + 1}]`),
      );
    }
  });
  const sumaDistancias = destinos.reduce((acc, d) => acc + (d.distanciaRecorrida ?? 0), 0);
  const distanciasCompletas = destinos.length > 0 && destinos.every((d) => d.distanciaRecorrida !== null);
  const requiereTotalDist = cp.medios.some((m) => m.tipo === 'Autotransporte' || m.tipo === 'Ferroviario');
  if (cp.totalDistRec === null) {
    if (requiereTotalDist) {
      out.push(
        hallazgo('V12', 'error', 'TotalDistRec es requerido con Autotransporte o Ferroviario.', 'CartaPorte'),
      );
    } else {
      out.push(
        hallazgo('V12', 'advertencia', 'TotalDistRec ausente: con este medio no es requerido, pero conviene registrarlo.', 'CartaPorte'),
      );
    }
  } else if (distanciasCompletas && !sumaCercana(sumaDistancias, cp.totalDistRec)) {
    out.push(
      hallazgo('V12', 'error', `TotalDistRec (${cp.totalDistRec}) no coincide con la suma de DistanciaRecorrida de los destinos (${sumaDistancias}).`, 'CartaPorte'),
    );
  }

  validarUbicaciones(cp, out);
  validarMercancias(cp, out);
  validarMedios(cp, out);
  validarFiguras(cp, out);
  validarReglasCfdi(parseo, out);

  // V29: la fecha del CFDI no debe ser posterior a la salida.
  const fechasSalida = cp.ubicaciones
    .filter((u) => u.tipoUbicacion === 'Origen')
    .map((u) => u.fechaHoraSalidaLlegada)
    .filter((f): f is string => fechaValida(f))
    .map((f) => Date.parse(f));
  if (parseo.comprobante.fecha && fechaValida(parseo.comprobante.fecha) && fechasSalida.length > 0) {
    if (Date.parse(parseo.comprobante.fecha) > Math.min(...fechasSalida)) {
      out.push(
        hallazgo('V29', 'advertencia', 'La fecha del CFDI es posterior a la fecha de salida del origen: el comprobante debe emitirse antes o al inicio del traslado.', 'cfdi:Comprobante'),
      );
    }
  }
  // V30: barrido de negativos en los numéricos del complemento.
  const numericosNegativos: string[] = [];
  if ((cp.pesoBrutoTotal ?? 0) < 0) numericosNegativos.push('PesoBrutoTotal');
  if ((cp.totalDistRec ?? 0) < 0) numericosNegativos.push('TotalDistRec');
  cp.mercancias.forEach((m, i) => {
    if ((m.pesoEnKg ?? 0) < 0) numericosNegativos.push(`Mercancia[${i + 1}]/PesoEnKg`);
    if ((m.cantidad ?? 0) < 0) numericosNegativos.push(`Mercancia[${i + 1}]/Cantidad`);
    if ((m.valorMercancia ?? 0) < 0) numericosNegativos.push(`Mercancia[${i + 1}]/ValorMercancia`);
  });
  if (numericosNegativos.length > 0) {
    out.push(
      hallazgo('V30', 'error', `Valores numéricos negativos no admitidos: ${numericosNegativos.join(', ')}.`, 'CartaPorte'),
    );
  }

  return {
    hallazgos: out,
    errores: out.filter((h) => h.severidad === 'error').length,
    advertencias: out.filter((h) => h.severidad === 'advertencia').length,
    estado: derivarEstado(out, true),
  };
}
