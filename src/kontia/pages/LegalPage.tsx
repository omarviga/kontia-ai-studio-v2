/**
 * KONTIA Cloud — Páginas legales públicas (/terminos y /privacidad)
 * ---------------------------------------------------------------------------
 * Alineadas al Contrato marco de KONTIA Cloud (cláusulas 1–18), su Anexo B de
 * Tratamiento de Datos y Seguridad (PROTEUS DIGITAL MEDIA, S.A.S.) y a la Ley
 * Federal de Protección de Datos Personales en Posesión de los Particulares
 * (LFPDPPP, DOF 20 de marzo de 2025).
 */
import { Link } from "react-router-dom";
import { ArrowLeft, Printer } from "lucide-react";
import { LEGAL_CONFIG, camposLegalesPendientes } from "@/kontia/lib/legalConfig";

interface Props {
  tipo: "terminos" | "privacidad";
}

function DatoPendiente({ valor, etiqueta }: { valor: string | null; etiqueta: string }) {
  if (valor?.trim()) return <strong>{valor.trim()}</strong>;
  return <span className="italic text-on-surface-variant">[{etiqueta} por completar]</span>;
}

const SUBENCARGADOS: ReadonlyArray<{ proveedor: string; servicio: string; pais: string }> = [
  {
    proveedor: "Supabase Inc.",
    servicio: "Base de datos PostgreSQL, autenticación y almacenamiento cifrado",
    pais: "Estados Unidos",
  },
  {
    proveedor: "Vercel Inc.",
    servicio: "Alojamiento (hosting) de la aplicación web",
    pais: "Estados Unidos",
  },
  {
    proveedor: "GitHub Inc.",
    servicio: "Repositorio de código e integración continua (CI)",
    pais: "Estados Unidos",
  },
  {
    proveedor: "Railway Corp.",
    servicio: "Workers de descarga SAT / CFDI (si aplica)",
    pais: "Estados Unidos",
  },
  {
    proveedor: "Google LLC",
    servicio: "Google Identity (OAuth 2.0) y Gemini (solo si se habilitan funciones de IA)",
    pais: "Estados Unidos",
  },
  {
    proveedor: "Firecrawl",
    servicio: "Conversión de documentos (solo si se usa)",
    pais: "Estados Unidos",
  },
  {
    proveedor: "Belvo / Open Banking",
    servicio: "Conexión bancaria abierta (solo si el cliente la habilita y autoriza)",
    pais: "México / según autorización",
  },
  {
    proveedor: "Portales SAT y bancos",
    servicio: "Consulta autorizada por el cliente con sus credenciales",
    pais: "México",
  },
];

export default function LegalPage({ tipo }: Props) {
  const pendientes = camposLegalesPendientes(LEGAL_CONFIG);
  const esTerminos = tipo === "terminos";
  const titular = LEGAL_CONFIG.razonSocial?.trim() || LEGAL_CONFIG.marca;

  return (
    <div className="min-h-screen bg-surface text-on-surface">
      <main className="mx-auto max-w-3xl space-y-6 px-5 py-8 sm:px-6 sm:py-10">
        <nav className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant pb-4 print:hidden">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-on-surface-variant hover:text-on-surface"
          >
            <ArrowLeft size={15} aria-hidden="true" />
            Volver a {LEGAL_CONFIG.marca}
          </Link>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Link
              to="/terminos"
              className={
                esTerminos
                  ? "font-semibold text-primary underline underline-offset-4"
                  : "text-on-surface-variant hover:text-on-surface"
              }
            >
              Términos y condiciones
            </Link>
            <Link
              to="/privacidad"
              className={
                !esTerminos
                  ? "font-semibold text-primary underline underline-offset-4"
                  : "text-on-surface-variant hover:text-on-surface"
              }
            >
              Aviso de privacidad
            </Link>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-container-low"
            >
              <Printer size={13} aria-hidden="true" />
              Imprimir / PDF
            </button>
          </div>
        </nav>

        <header className="space-y-2">
          <p className="font-label-xs uppercase tracking-[0.14em] text-on-surface-variant">
            {titular} · {LEGAL_CONFIG.marca} · Versión {LEGAL_CONFIG.version}
          </p>
          <h1 className="font-headline-md font-bold text-on-surface">
            {esTerminos ? "Términos y condiciones de uso" : "Aviso de privacidad integral"}
          </h1>
          <p className="font-body-sm text-on-surface-variant">
            Última actualización: {LEGAL_CONFIG.ultimaActualizacion}
          </p>
        </header>

        {pendientes.length > 0 && (
          <aside className="rounded-xl border border-amber-700/30 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-950 print:hidden">
            <strong>Borrador previo a validación legal:</strong> antes de publicar comercialmente,
            completa los datos del titular ({pendientes.join(", ")}) y solicita la revisión final de
            un abogado en México.
          </aside>
        )}

        {esTerminos ? (
          <article className="space-y-5 text-sm leading-relaxed text-on-surface-variant">
            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                1. Identificación del proveedor y documentos aplicables
              </h2>
              <p>
                Estos Términos y condiciones regulan el acceso y uso de la plataforma de software en
                la nube <strong>{LEGAL_CONFIG.marca}</strong>, operada por{" "}
                <DatoPendiente
                  valor={LEGAL_CONFIG.razonSocial}
                  etiqueta="razón social o nombre del titular"
                />
                , RFC <DatoPendiente valor={LEGAL_CONFIG.rfc} etiqueta="RFC" />, con domicilio fiscal
                en <DatoPendiente valor={LEGAL_CONFIG.domicilioFiscal} etiqueta="domicilio fiscal" />
                {LEGAL_CONFIG.representanteLegal
                  ? `, representada por ${LEGAL_CONFIG.representanteLegal}`
                  : ""}
                .
              </p>
              <p>
                En relaciones con despachos contables o empresas que celebren Contrato marco, la
                Orden de Servicio (Anexo A) define las condiciones comerciales y el Anexo B de
                Tratamiento de Datos y Seguridad prevalece en materia de datos personales y
                seguridad. Al usar la plataforma aceptas también nuestro{" "}
                <Link to="/privacidad" className="font-medium text-primary underline">
                  Aviso de privacidad integral
                </Link>
                .
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                2. Objeto y usuarios autorizados
              </h2>
              <p>
                {titular} concede un derecho de acceso y uso no exclusivo e intransferible durante la
                vigencia del plan contratado, sujeto a los módulos y capacidades de la Orden de
                Servicio. El Cliente podrá habilitar cuentas individuales para su personal y, cuando
                el plan lo permita, accesos de consulta para sus contribuyentes.
              </p>
              <p>
                Se prohíben la reventa no autorizada, las cuentas compartidas, cargar documentos sin
                autorización y cualquier intento de acceder a datos de otras organizaciones.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                3. Alcance operativo y revisión profesional
              </h2>
              <p>
                Según el plan, {LEGAL_CONFIG.marca} permite importar y clasificar CFDI, importar
                estados de cuenta, asistir en la conciliación bancaria, consultar alertas del
                listado 69-B, preparar cálculos fiscales (validados actualmente para el{" "}
                <strong>Régimen 601 · General de Ley Personas Morales</strong>; los regímenes 612 y
                626 permanecen en hoja de ruta y requieren validación por separado) y generar
                propuestas contables en borrador. El personal autorizado del Cliente revisará y
                aprobará las pólizas propuestas antes de contabilizarlas y validará los cálculos y
                archivos antes de utilizarlos.
              </p>
              <p>
                La DIOT en TXT y el Anexo 24 en XML se generan para carga manual.{" "}
                <strong>
                  {LEGAL_CONFIG.marca} no emite ni timbra CFDI, no firma ni presenta declaraciones
                  ante el SAT, no otorga certificación fiscal o aval ante autoridad alguna ni
                  sustituye al contador.
                </strong>{" "}
                La emisión del XML de REP se realiza fuera de {LEGAL_CONFIG.marca}; la plataforma
                permite importarlo, monitorearlo y validar su sello sin emitirlo ni presentarlo.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                4. Activación, precio, pago y ajuste anual
              </h2>
              <p>
                El Cliente pagará la tarifa pactada en pesos mexicanos (MXN) más IVA del 16%
                mediante transferencia electrónica SPEI a la cuenta comunicada por correo
                contractual. En modalidad mensual, el pago deberá realizarse dentro de los primeros{" "}
                <strong>cinco (5) días naturales</strong> del mes (o en el plazo de hasta diez días
                naturales o fecha anual expresamente pactada en la Orden de Servicio). {titular}{" "}
                emitirá el CFDI correspondiente a nombre del despacho por cada pago recibido.
              </p>
              <p>
                El precio podrá ajustarse al renovar con aviso previo de{" "}
                <strong>45 días naturales</strong>. El incremento anual ordinario se limita a la
                variación positiva del INPC publicado por el INEGI durante los 12 meses previos al
                aviso; cualquier incremento adicional requiere aceptación expresa del Cliente.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                5. Vigencia, renovación y piloto beta
              </h2>
              <p>
                La vigencia comercial se rige por la Orden de Servicio (Anexo A), en modalidad
                mensual o anual de 12 meses, renovable salvo aviso de no renovación con{" "}
                <strong>30 días naturales</strong> de anticipación o terminación conforme a la
                cláusula 10.
              </p>
              <p>
                El piloto beta, cuando se contrate, tiene una duración de{" "}
                <strong>30 días naturales</strong> pagados al 100% por adelantado al momento de la
                activación y concluye al vencer su plazo <strong>sin renovación automática</strong>.
                Si el Cliente convierte a suscripción comercial anual antes del día 30, se le
                acredita el 100% de lo pagado durante el piloto al primer pago anual y se congela la
                tarifa fundador durante 12 meses conforme a la Orden de Servicio. Durante la beta,
                el Cliente se compromete a una llamada mensual de retroalimentación y a reportar
                fallas por el canal de soporte.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                6. Disponibilidad, mantenimiento y soporte
              </h2>
              <p>
                Durante la beta, el servicio se presta en modalidad <em>best effort</em>, sin SLA ni
                créditos. A partir de la suscripción comercial, el objetivo de disponibilidad es de{" "}
                <strong>99.5% mensual</strong>, descontando mantenimiento previamente notificado e
                interrupciones ajenas al control razonable de {titular} (como portales del SAT,
                bancos o proveedores de conectividad).
              </p>
              <p>
                El soporte se brinda {LEGAL_CONFIG.horarioSoporte}, salvo días inhábiles pactados.
                El objetivo de primera respuesta es de <strong>un día hábil</strong> durante la beta
                y de <strong>cuatro horas hábiles</strong> en la suscripción comercial.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                7. Propiedad intelectual, datos e inteligencia artificial
              </h2>
              <p>
                {titular} y sus licenciantes conservan los derechos sobre el software, código,
                documentación, marcas y mejoras. El Cliente y los terceros conservan la titularidad
                de sus datos y documentos. {titular} no venderá los datos del Cliente, no los usará
                para publicidad ni para entrenar modelos de IA sin autorización separada y base
                jurídica aplicable.
              </p>
              <p>
                Cuando el Cliente habilite funciones asistidas por inteligencia artificial (como la
                extracción de datos desde PDF o Constancias de Situación Fiscal), los resultados
                sugeridos <strong>requieren siempre revisión humana</strong> antes de confirmarse o
                utilizarse fiscal o contablemente.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                8. Protección de datos, seguridad y confidencialidad
              </h2>
              <p>
                Las partes cumplen la LFPDPPP aplicable y las medidas del Anexo B. {titular}{" "}
                aplicará controles de acceso, cifrado, aislamiento por organización y registro de
                auditoría, y notificará al Cliente dentro de las <strong>72 horas</strong>{" "}
                siguientes a la confirmación de cualquier vulneración de seguridad que afecte sus
                datos.
              </p>
              <p>
                Las conexiones con el SAT (CIEC o e.firma) y bancos se configuran únicamente por
                medios autorizados y con consentimiento del titular, y pueden revocarse en cualquier
                momento. Las partes evitarán enviar contraseñas o llaves privadas por correo o
                mensajería. La obligación de confidencialidad subsiste{" "}
                <strong>tres (3) años</strong> tras la terminación (y por los plazos legales
                aplicables para datos personales y secretos industriales).
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                9. Responsabilidad y limitación
              </h2>
              <p>
                Cada parte responde por daños directos derivados de incumplimientos imputables.{" "}
                {titular} queda exento en la medida en que el daño derive de datos incorrectos del
                Cliente, omisión de revisión profesional o fallas externas ajenas a su control
                razonable. Una multa o recargo fiscal por sí solo no acredita incumplimiento del
                Proveedor.
              </p>
              <p>
                En la suscripción comercial, la responsabilidad agregada de {titular} se limita al
                mayor importe entre <strong>tres mensualidades ordinarias sin IVA</strong> del plan
                y las cuotas ordinarias sin IVA efectivamente pagadas durante los tres meses
                anteriores al hecho reclamado, salvo dolo o responsabilidad legalmente irrenunciable
                o ilimitable.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                10. Suspensión, terminación, exportación y eliminación
              </h2>
              <p>
                <strong>Impago:</strong> tras dos mensualidades consecutivas vencidas, {titular}{" "}
                podrá suspender el acceso operativo previo requerimiento escrito y{" "}
                <strong>cinco (5) días hábiles</strong> para regularizar, restableciendo el acceso
                al confirmar el pago y manteniendo una vía de exportación.
              </p>
              <p>
                <strong>Terminación ordinaria:</strong> cualquiera de las partes puede terminar con
                aviso de <strong>30 días naturales</strong>, sin cargo por periodos futuros; en
                pagos anticipados se devolverá proporcionalmente el periodo posterior a la fecha
                efectiva. Por incumplimiento material no subsanado en{" "}
                <strong>diez (10) días hábiles</strong> tras el aviso, la parte afectada podrá
                terminar el Contrato. El uso ilícito o riesgo grave e inmediato de seguridad permite
                suspensión o terminación inmediata mediante aviso motivado.
              </p>
              <p>
                <strong>Exportación y eliminación:</strong> durante los{" "}
                <strong>30 días naturales</strong> posteriores a la terminación, {titular}{" "}
                facilitará la exportación de datos y documentos disponibles. Vencido ese plazo,
                eliminará los datos activos salvo conservación legal; los respaldos siguen el ciclo
                de retención restringido del Anexo B.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                11. Referencias, fuerza mayor y cesión
              </h2>
              <p>
                {titular} solo podrá usar el nombre, logotipo o caso de éxito del Cliente con su
                consentimiento escrito, revocable en cualquier momento. Ninguna parte responde por
                incumplimientos derivados de fuerza mayor o caso fortuito (desastres naturales,
                fallas generalizadas de internet, actos de autoridad o ataques informáticos ajenos a
                su control razonable). Ninguna parte podrá ceder el Contrato sin consentimiento
                escrito de la otra, salvo por fusión, adquisición o venta de la unidad de negocio
                con aviso previo.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                12. Ley aplicable, notificaciones y jurisdicción
              </h2>
              <p>
                Rigen las leyes federales de los Estados Unidos Mexicanos. Las partes se someten a
                los tribunales competentes con jurisdicción en{" "}
                <DatoPendiente
                  valor={LEGAL_CONFIG.ciudadJurisdiccion}
                  etiqueta="ciudad y estado de jurisdicción"
                />
                , renunciando a cualquier otro fuero por razón de su domicilio presente o futuro.
              </p>
              <p>
                Las modificaciones a estos Términos requieren publicación en esta página y, para
                Contratos marco vigentes, aceptación documentada de ambas partes. Contacto
                contractual: <strong>{LEGAL_CONFIG.correoLegal}</strong>.
              </p>
            </section>
          </article>
        ) : (
          <article className="space-y-6 text-sm leading-relaxed text-on-surface-variant">
            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                1. Identidad del responsable y rol de {LEGAL_CONFIG.marca}
              </h2>
              <p>
                Para los datos personales de usuarios, prospectos y contactos comerciales que
                contratan directamente con la plataforma, el responsable del tratamiento es{" "}
                <DatoPendiente
                  valor={LEGAL_CONFIG.razonSocial}
                  etiqueta="razón social o nombre del titular"
                />
                , RFC <DatoPendiente valor={LEGAL_CONFIG.rfc} etiqueta="RFC" />, con domicilio fiscal
                en <DatoPendiente valor={LEGAL_CONFIG.domicilioFiscal} etiqueta="domicilio fiscal" />
                {LEGAL_CONFIG.representanteLegal
                  ? `, representada por ${LEGAL_CONFIG.representanteLegal}`
                  : ""}
                .
              </p>
              <p>
                Para los datos personales de contribuyentes, clientes, proveedores y trabajadores
                cargados dentro del espacio de trabajo de un despacho contable o empresa cliente,
                dicha organización actúa como <strong>responsable</strong> (o encargado respecto de
                sus clientes) y {titular} actúa como <strong>encargado</strong> (o{" "}
                <strong>subencargado</strong> con autorización correspondiente), conforme a la Ley
                Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP,
                DOF 20 de marzo de 2025).
              </p>
              <p>
                Contacto de privacidad: <strong>{LEGAL_CONFIG.correoPrivacidad}</strong> · Incidentes
                de seguridad: <strong>{LEGAL_CONFIG.correoIncidentes}</strong>.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                2. Datos personales que tratamos
              </h2>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  <strong>Identificación y contacto:</strong> nombre, correo electrónico, teléfono,
                  RFC, razón social, domicilio, CURP, NSS y número de empleado.
                </li>
                <li>
                  <strong>Laborales y de nómina:</strong> puesto, departamento, fechas de alta y
                  baja, tipo de contrato, jornada, salario y recibos CFDI de nómina.
                </li>
                <li>
                  <strong>Fiscales, contables y financieros:</strong> CFDI, impuestos, DIOT, estados
                  de cuenta, saldos, CLABEs interbancarias, catálogo de cuentas y pólizas contables.
                </li>
                <li>
                  <strong>Credenciales del SAT:</strong> CIEC y e.firma (certificado, llave privada
                  y contraseña), almacenadas de forma cifrada únicamente con consentimiento del
                  titular.
                </li>
                <li>
                  <strong>Ubicación declarada (viáticos):</strong> coordenadas del domicilio fiscal
                  de la empresa o lugar declarado de la erogación; <strong>no</strong> realizamos
                  rastreo GPS continuo de personas.
                </li>
                <li>
                  <strong>Datos de uso y auditoría:</strong> dirección IP, navegador, sistema
                  operativo, registros de acceso y bitácora de auditoría.
                </li>
                <li>
                  <strong>Datos de Google:</strong> al iniciar sesión con Google, nombre, correo
                  electrónico y foto de perfil de tu cuenta.
                </li>
              </ul>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                3. Uso de datos de Google (OAuth 2.0)
              </h2>
              <p>
                Al elegir iniciar sesión con Google, {LEGAL_CONFIG.marca} solicita únicamente los
                permisos <strong>openid</strong>, <strong>email</strong> y <strong>profile</strong>{" "}
                para crear o vincular tu cuenta, autenticarte y mostrar tus datos en la interfaz.
              </p>
              <p>
                {LEGAL_CONFIG.marca} <strong>no</strong> accede a Gmail, Google Drive, Calendar ni a
                otros servicios de Google. Los datos de Google no se venden, no se usan para
                publicidad ni para entrenar modelos de inteligencia artificial.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                4. Finalidades del tratamiento
              </h2>
              <ul className="list-disc space-y-1 pl-5">
                <li>Importar y clasificar CFDI e importar estados de cuenta bancarios.</li>
                <li>Asistir en la conciliación bancaria y preparar contabilidad y pólizas.</li>
                <li>Generar DIOT, Anexo 24, reportes de cierre y archivos de apoyo de nómina.</li>
                <li>Autenticar el acceso, aislar organizaciones y prestar soporte.</li>
                <li>
                  Gestionar facturación, seguimiento comercial y cumplimiento de obligaciones
                  legales.
                </li>
              </ul>
              <p>
                No utilizamos datos de clientes para publicidad ni para entrenar modelos de IA sin
                autorización separada y base jurídica aplicable.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-base font-semibold text-on-surface">
                5. Subencargados y transferencia internacional
              </h2>
              <p>
                De acuerdo con el Anexo B de Tratamiento de Datos y Seguridad, los proveedores que
                intervienen en la prestación del servicio se encuentran en{" "}
                <strong>Estados Unidos y México</strong>:
              </p>
              <div className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-outline-variant bg-surface-container-low text-on-surface">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Subencargado</th>
                      <th className="px-3 py-2 font-semibold">Servicio</th>
                      <th className="px-3 py-2 font-semibold">País</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/60">
                    {SUBENCARGADOS.map((s) => (
                      <tr key={s.proveedor}>
                        <td className="px-3 py-2 font-medium text-on-surface">{s.proveedor}</td>
                        <td className="px-3 py-2">{s.servicio}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{s.pais}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Cualquier cambio material en la lista de subencargados se comunicará con aviso
                previo de <strong>30 días</strong>. {titular} no vende ni renta datos personales.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                6. Controles de seguridad y notificación de incidentes
              </h2>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Cifrado en tránsito <strong>TLS 1.2 o superior</strong> (HTTPS).
                </li>
                <li>
                  Cifrado envelope <strong>AES-256-GCM</strong> para credenciales fiscales (CIEC y
                  e.firma).
                </li>
                <li>
                  Aislamiento por organización (<strong>RLS</strong>), principio de mínimo
                  privilegio y autenticación multifactor (<strong>MFA / TOTP</strong>) para
                  administradores.
                </li>
                <li>
                  Registro de auditoría encadenado (<strong>SHA-256</strong>) y respaldos diarios
                  cifrados.
                </li>
              </ul>
              <p>
                En caso de vulneración de seguridad confirmada que afecte datos del Cliente,{" "}
                {titular} notificará dentro de las <strong>72 horas</strong> siguientes a la
                confirmación mediante <strong>{LEGAL_CONFIG.correoIncidentes}</strong> y colaborará
                en la contención, investigación y avisos aplicables.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                7. Respaldo, conservación, devolución y eliminación
              </h2>
              <p>
                Los datos se conservan durante la vigencia del Contrato y los plazos legales
                fiscales y contables aplicables. Tras la terminación, el Cliente dispone de{" "}
                <strong>30 días naturales</strong> para exportar su información; vencido ese plazo,
                los datos activos se eliminan de forma segura y los respaldos siguen su ciclo
                restringido de retención. Tras una restauración, se reaplican las eliminaciones
                pendientes.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                8. Derechos ARCO, revocación y autoridad competente
              </h2>
              <p>
                Puedes ejercer tus derechos de{" "}
                <strong>Acceso, Rectificación, Cancelación y Oposición (ARCO)</strong>, limitar el
                uso o divulgación de tus datos o revocar tu consentimiento escribiendo a{" "}
                <strong>{LEGAL_CONFIG.correoPrivacidad}</strong> con tu nombre, acreditación de
                identidad o representación, descripción clara de la solicitud y medio de contacto.
                Cuando el responsable sea un despacho o empresa cliente, {titular} colaborará con
                él para atender la solicitud.
              </p>
              <p>
                Conforme a la LFPDPPP vigente, la respuesta se emitirá en un plazo máximo de{" "}
                <strong>20 días hábiles</strong> (prorrogable una sola vez hasta por 20 días hábiles
                cuando se justifique) y, de proceder, se hará efectiva dentro de los{" "}
                <strong>15 días hábiles</strong> siguientes. En caso de inconformidad o falta de
                respuesta, puedes acudir ante la{" "}
                <strong>Secretaría Anticorrupción y Buen Gobierno</strong> dentro de los{" "}
                <strong>15 días hábiles</strong> posteriores.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                9. Cookies y almacenamiento local del navegador
              </h2>
              <p>
                Usamos cookies y almacenamiento local (<code>localStorage</code>) estrictamente
                necesarios para mantener tu sesión iniciada y recordar preferencias. Los catálogos
                locales en el navegador (como el catálogo local de CLABEs para exportación de
                nómina) permanecen únicamente en ese dispositivo y pueden borrarse en cualquier
                momento desde la interfaz o la configuración del navegador. No usamos cookies
                publicitarias ni de rastreo de terceros.
              </p>
            </section>

            <section className="space-y-1.5">
              <h2 className="text-base font-semibold text-on-surface">
                10. Cambios a este aviso y contacto
              </h2>
              <p>
                Cualquier actualización a este aviso se publicará en esta misma página con su
                versión y fecha de última actualización. Para dudas o solicitudes de privacidad,
                escribe a <strong>{LEGAL_CONFIG.correoPrivacidad}</strong>; para avisos
                contractuales o incidentes de seguridad, a{" "}
                <strong>{LEGAL_CONFIG.correoIncidentes}</strong>.
              </p>
            </section>
          </article>
        )}

        <aside className="rounded-xl border border-outline-variant bg-surface-container-low p-4 text-xs leading-relaxed text-on-surface-variant">
          Para contrataciones con despachos contables, el{" "}
          <strong className="text-on-surface">
            Contrato marco de prestación de servicios SaaS, el Anexo A (Orden de Servicio) y el
            Anexo B (Tratamiento de Datos y Seguridad)
          </strong>{" "}
          prevalecen en lo específico y deben formalizarse por escrito o firma electrónica previa
          revisión legal aplicable.
        </aside>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-4 text-xs text-on-surface-variant">
          <span>
            © {new Date().getFullYear()} {titular} · {LEGAL_CONFIG.marca}
          </span>
          <div className="flex items-center gap-3 print:hidden">
            <Link to="/terminos" className="hover:text-on-surface hover:underline">
              Términos
            </Link>
            <Link to="/privacidad" className="hover:text-on-surface hover:underline">
              Privacidad
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
