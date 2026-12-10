# Acceso de clientes por WhatsApp

Ya Llega usa los servicios `POST /api/v1/otp/send` y `POST /api/v1/otp/verify`
de NeuroAPI. El pedido se envía al número internacional escrito por el cliente.
El remitente se fija a la línea seleccionada y se usa la línea oficial como respaldo. No se añadieron cambios al acceso de comercios, repartidores o Admin.

## Antes de desplegar

1. Usa una cuenta o proyecto dedicado a Ya Llega, sin otras aplicaciones
   emitiendo OTP para los mismos destinatarios. Genera una clave con alcance
   `otp`. Si debe usarse la línea oficial compartida, confirma que la cuenta
   no tenga otra línea de envío predeterminada. La consulta autenticada
   `GET /api/v1/otp/numbers` permite revisar sus remitentes sin enviar códigos.
2. En el servicio de Render configura **NEUROAPI_KEY** como variable secreta.
   No la pegues en el chat, no la subas a Git y no uses prefijo VITE_. Opcional:
   `NEUROAPI_OTP_DAILY_LIMIT` limita solicitudes de envío diarias, 20 por defecto.
   Comprueba saldo o cuota antes de levantar el límite.
3. Revisa en modo solo lectura el formato de los números históricos antes de
   activar. Se reconocen números internacionales completos con o sin signos
   y espacios. Si un registro antiguo solo tiene número local, o dos filas
   normalizan al mismo número, resuélvelo con soporte verificando titularidad:
   no se emparejan cuentas por los últimos dígitos.
4. Prueba una entrega real de código y su verificación con un teléfono de QA
   autorizado, usando el mismo proyecto NeuroAPI del despliegue. Confirma el
   remitente visible, que el acceso sin código falla y que el backend ve las
   cookies de sesión. No actives en producción sin la clave ni la prueba previa.

Al activar, las sesiones antiguas de cliente piden verificar su número una
vez. El reenvío tiene una pausa de 60 segundos; máximo tres envíos por número por
hora y tres intentos por código. El servidor no guarda el texto del código o
el teléfono en la tabla de desafíos; conserva un identificador no reversible con
clave del servidor y limpia desafíos vencidos de más de dos días durante nuevos
envíos. No se admite cambiar el teléfono desde la API genérica de perfil.

El simulador inicia un sustituto HTTP en loopback con clave efímera. Solo allí
funciona el código ficticio de pruebas; no contacta a NeuroAPI ni a WhatsApp.

## Activar el remitente de Ya Llega

En **Admin → Más → WhatsApp para códigos**, pulsa **Conectar mi WhatsApp**.
Se abre el Embedded Signup alojado por NeuroAPI, con `service_type: otp` y
una sesión temporal. El titular elige y autoriza su número en Meta. Al volver,
Ya Llega consulta la cuenta de NeuroAPI y selecciona la nueva línea si es
inequívoca. Si se detectan varias, Admin debe escoger una. El número permanece
en modo respaldo hasta que la línea esté activa y la plantilla aprobada.
**Usar solo línea Neuro** cambia el remitente sin desvincularlo de Meta.

El respaldo se pide con `from: "system"`, no omitiendo el remitente.
La documentación identifica la línea compartida como +593 98 436 9583;
la pantalla usa el número que devuelve la API de la cuenta, no uno fijo en el
código. Si NeuroAPI confirma un rechazo por remitente o plantilla, se intenta
el oficial. Un timeout o resultado ambiguo no dispara un segundo envío.
No configures un webhook de mensajes para este flujo: envío y verificación
son REST. Si el dominio público de Ya Llega cambia, ajusta
`YA_LLEGA_PUBLIC_ORIGIN` al nuevo origen HTTPS antes de conectar.

El contrato interactivo de OTP documenta `otp_id` y respuesta `data.valid`.
La verificación liga el intento al identificador del proveedor cuando este está
presente. Se conserva compatibilidad con el contrato público alternativo
`data.id` + verificación por teléfono. No se cambia de formato tras un error.

El arranque hace una comprobación de solo lectura antes de activar el OTP. Si
encuentra teléfonos antiguos sin código internacional inequívoco o duplicados,
no inicia esa versión y registra únicamente las cantidades. No corrige ni une
cuentas automáticamente. La versión anterior sigue activa en Render si la
nueva no arranca.
