/**
 * KONTIA — Páginas legales (términos y aviso de privacidad)
 * ---------------------------------------------------------------------------
 * Borrador para revisión legal. Cubre los mínimos de la LFPDPPP: responsable,
 * datos tratados, finalidad, derechos ARCO y medidas de seguridad. NO es texto
 * legal definitivo; un abogado debe validarlo antes de la venta comercial.
 */
interface Props {
  tipo: 'terminos' | 'privacidad';
}

export default function LegalPage({ tipo }: Props) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="space-y-2">
        <p className="font-label-xs uppercase text-on-surface-variant">KONTIA</p>
        <h1 className="font-headline-md font-bold">
          {tipo === 'terminos' ? 'Términos y condiciones' : 'Aviso de privacidad'}
        </h1>
        <p className="font-body-sm text-on-surface-variant">Última actualización: 9 de diciembre de 2026</p>
      </header>

      {tipo === 'terminos' ? (
        <div className="space-y-4 text-sm leading-relaxed text-on-surface-variant">
          <section>
            <h2 className="font-semibold text-on-surface">1. Objeto y rol</h2>
            <p>KONTIA es una herramienta que prepara la contabilidad y el cumplimiento fiscal de empresas y despachos contables mexicanos. KONTIA <strong>no presenta declaraciones ni timbra comprobantes ante el SAT</strong>: el contador o contribuyente es quien presenta. El despacho contable actúa como responsable del tratamiento de los datos de sus clientes.</p>
          </section>
          <section>
            <h2 className="font-semibold text-on-surface">2. Responsabilidad fiscal</h2>
            <p>Los cálculos de KONTIA son sugerencias basadas en los datos que se le proporcionan. La veracidad, la presentación oportuna y el pago de las obligaciones fiscales son responsabilidad del contribuyente y de su contador.</p>
          </section>
          <section>
            <h2 className="font-semibold text-on-surface">3. Cuenta y acceso</h2>
            <p>Eres responsable de la confidencialidad de tus credenciales de acceso. Se recomienda activar la autenticación en dos pasos (TOTP) disponible en Seguridad.</p>
          </section>
          <section>
            <h2 className="font-semibold text-on-surface">4. Uso aceptable</h2>
            <p>No usarás KONTIA para actividades ilícitas ni cargarás material que no estés autorizado a tratar. KONTIA puede suspender cuentas que incumplan estos términos.</p>
          </section>
        </div>
      ) : (
        <div className="space-y-6 text-sm leading-relaxed text-on-surface-variant">
          <section>
            <h2 className="font-semibold text-on-surface">1. Responsable del tratamiento</h2>
            <p>
              El responsable del tratamiento de los datos personales es la organización que contrata KONTIA (el despacho contable o la empresa). KONTIA actúa como <strong>encargado del tratamiento</strong> conforme a la Ley Federal de Protección de Datos Personales en Posesión de los Particulares (LFPDPPP).
            </p>
            <p>Contacto del responsable y de KONTIA: <strong>privacidad@appkontia.com</strong>.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">2. Datos personales que recopilamos</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li><strong>Identificación:</strong> nombre, correo electrónico, teléfono, RFC, CURP, NSS y número de empleado.</li>
              <li><strong>Laborales:</strong> puesto, departamento, fecha de ingreso, tipo de contrato, jornada y salario.</li>
              <li><strong>Fiscales y contables:</strong> CFDI (comprobantes fiscales digitales), movimientos bancarios, catálogo de cuentas y pólizas contables.</li>
              <li><strong>Credenciales del SAT:</strong> CIEC (contraseña) y e.firma (certificado y llave), cifradas.</li>
              <li><strong>Datos de uso:</strong> dirección IP, navegador, sistema operativo y registros de actividad.</li>
              <li><strong>Datos de Google:</strong> al iniciar sesión con Google, nombre, correo electrónico y foto de perfil de tu cuenta.</li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">3. Uso de datos de Google</h2>
            <p>Si eliges iniciar sesión con Google, KONTIA solicita únicamente los permisos <strong>openid</strong>, <strong>email</strong> y <strong>profile</strong>. Con ellos recopilamos tu nombre, correo electrónico y foto de perfil para crear o vincular tu cuenta, autenticarte y mostrar tus datos en la interfaz.</p>
            <p>KONTIA <strong>no</strong> accede a Gmail, Drive, Calendar ni a otros servicios de Google. Los datos de Google no se venden, no se usan para publicidad ni para entrenar modelos de inteligencia artificial.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">4. Finalidades del tratamiento</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li>Preparar la contabilidad, la conciliación bancaria, la DIOT, el Anexo 24 y el paquete mensual de cumplimiento fiscal.</li>
              <li>Autenticar el acceso y proteger la cuenta.</li>
              <li>Generar reportes, pólizas y cálculos fiscales solicitados por el usuario.</li>
              <li>Cumplir obligaciones legales y atender requerimientos de la autoridad fiscal.</li>
              <li>Mejorar la seguridad, estabilidad y experiencia del servicio.</li>
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">5. Transferencias y encargados</h2>
            <ul className="list-disc space-y-1 pl-5">
              <li><strong>Supabase:</strong> base de datos, autenticación y almacenamiento cifrado.</li>
              <li><strong>Google Identity:</strong> inicio de sesión con Google (OAuth 2.0).</li>
              <li><strong>Vercel:</strong> alojamiento de la aplicación web.</li>
              <li><strong>SAT:</strong> consulta de información fiscal con las credenciales que autoriza el usuario.</li>
            </ul>
            <p>No vendemos ni rentamos datos personales a terceros.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">6. Seguridad de los datos</h2>
            <p>Las credenciales del SAT se cifran con cifrado envelope <strong>AES-256-GCM</strong> y solo se descifran en memoria al consultar el SAT. El acceso se protege con autenticación y, opcionalmente, verificación en dos pasos (TOTP). Toda la comunicación viaja cifrada mediante HTTPS/TLS.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">7. Retención</h2>
            <p>Conservamos los datos mientras exista la relación con la organización responsable y durante los plazos legales fiscales y contables aplicables; después se eliminan o anonimizan de forma segura.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">8. Derechos ARCO</h2>
            <p>Puedes ejercer tus derechos de <strong>Acceso, Rectificación, Cancelación y Oposición</strong>, así como revocar tu consentimiento, escribiendo a <strong>privacidad@appkontia.com</strong> con tu nombre, el derecho que deseas ejercer y un medio de contacto. Responderemos en un plazo máximo de 20 días hábiles. Si no estás conforme, puedes acudir al INAI.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">9. Cookies y tecnologías similares</h2>
            <p>Usamos cookies y almacenamiento local estrictamente necesarios para mantener la sesión iniciada y recordar preferencias. No usamos cookies publicitarias ni de seguimiento de terceros.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">10. Cambios a este aviso</h2>
            <p>Podemos actualizar este aviso. Publicaremos cualquier cambio en esta misma página con la fecha de última actualización. El uso continuado del servicio después de un cambio implica su aceptación.</p>
          </section>

          <section>
            <h2 className="font-semibold text-on-surface">11. Contacto</h2>
            <p>Para dudas sobre este aviso o sobre el tratamiento de tus datos personales, escríbenos a <strong>privacidad@appkontia.com</strong>.</p>
          </section>
        </div>
      )}
    </main>
  );
}
