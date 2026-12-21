# Privacidad y protección de datos — KONTIA AI Studio v2

Documento base para cumplir la LFPDPPP (México) antes de comercializar.
Debe ser revisado y completado por el responsable del tratamiento.

## 1. Inventario de datos personales tratados

| Categoría | Ejemplos | Origen | Almacenamiento |
| --- | --- | --- | --- |
| Identificación fiscal | RFC, razón social, régimen, CSF (constancia) | Usuario / SAT | Postgres (Supabase) |
| Credenciales SAT | Contraseña CIEC (y en su caso e.firma) | Usuario | Cifrada AES-256-GCM por entidad (nunca en claro) |
| Comprobantes | CFDI emitidos/recibidos, XML, UUID, montos | SAT / carga del usuario | Postgres + Storage |
| Nómina e IMSS | Sueldos, CURP, NSS, días laborados | Usuario | Postgres |
| Datos financieros | Extractos bancarios, cuentas CLABE, cartera | Usuario / banco | Postgres |
| Datos de contacto | Correo, teléfono de usuarios y clientes | Alta de usuario | Supabase Auth / Postgres |
| Datos de sesión | IPs (rate limiting), logs de jobs | Automático | Memoria / bitácora |

## 2. Medidas de seguridad vigentes

- Cifrado en tránsito (HTTPS) y en reposo (Supabase).
- Cifrado adicional de credenciales SAT por entidad con master key rotatable.
- RLS multi-tenant por organización.
- Rate limiting y fail-closed en la API pública del SAT.

## 3. Pendientes para cumplimiento comercial (requisito previo a venta)

1. **Aviso de privacidad** publicado en la app (hoy no existe): identificación
   del responsable, finalidades (incluida la asistida por IA), transferencias
   (SAT, Supabase/EE. UU., pasarelas bancarias si aplica), derechos ARCO y
   mecanismo para ejercerlos.
2. **Base habilitante del tratamiento**: contrato/consentimiento con cada
   cliente (empresa) y cláusula con empleados si se tratan datos de nómina.
3. **Transferencias**: verificar el DPA de Supabase (y del gateway de IA) y
   mencionarlas en el aviso.
4. **Retención**: definir plazos (sugerencia: contable/fiscal ≥ 5 años por
   Código Fiscal; credenciales CIEC borradas al cancelar la cuenta) y un
   procedimiento de eliminación de cuenta de cliente.
5. **Minimización en IA**: revisar qué campos viajan al asistente
   (`/api/agent`) y excluir datos sensibles innecesarios; documentarlo.

## 4. Derechos ARCO (operación)

- Acceso/rectificación: exportación desde la propia cuenta o soporte.
- Cancelación: procedimiento de borrado de organización (pendiente de
  implementar como flujo automático; hoy es un script SQL manual).
- Oposición: contacto directo con el responsable.

> Nota legal: este archivo no sustituye asesoría jurídica. El responsable
> debe validarlo con su abogado antes de operar con clientes de pago.
