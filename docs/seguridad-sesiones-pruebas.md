# Sesiones por equipo en hhr-pruebas

La autorización adicional se evalúa en Firestore, Storage y las funciones HTTPS que acceden a datos. Se mantienen los permisos de rol y la vigencia de la cuenta. La política utiliza el documento administrativo `config/individualAccounts` para respetar el límite de dos lecturas de Firestore en Storage.

| Campo | Comportamiento |
| --- | --- |
| deviceMode | Ausente o `off` conserva la compatibilidad. `enforce` exige un permiso vigente. Otro valor bloquea. |
| deviceSessions | Mapa por UID. Cada valor contiene `authTime` en segundos y `expiresAt` en milisegundos UTC. |
| Revocación | Eliminar la entrada del UID corta las siguientes solicitudes. Un inicio nuevo reemplaza el anterior. |

La escritura es exclusiva del servidor. Limitar el número de entradas y retirar las vencidas. El documento tiene un límite de 1 MiB y se comparte entre los usuarios. Revisar la contención y la reevaluación de escuchas antes de ampliar el piloto.

Las funciones de inicio por RUT, activación, recuperación y configuración pública conservan su propio protocolo. Las demás funciones HTTPS y callables requieren el token de Firebase y el permiso vigente. Los procesos programados y eventos internos conservan su identidad de servicio. Con el modo activo se bloquean integraciones que usan únicamente PIN, credenciales de dispositivos de entrega de turno o cuentas sin token compatible. Validar estos flujos antes de activar.

## Activación y reversión

1. Mantener `deviceMode` desactivado hasta completar el registro de equipos y verificar el ingreso de dos administradores en pruebas. Usar el cliente compatible con la autorización de equipo.
2. Revisar los permisos de los operadores, las reglas de ambos servicios y la configuración de Netlify. Probar credenciales caducadas, cambio de usuario, revocación, acceso directo y recuperación de una sesión de trabajo offline en un dispositivo autorizado.
3. Activar mediante una actualización parcial del documento. Nunca sobrescribir la política de cuentas. Conservar un operador independiente con acceso administrativo a Firebase.
4. Para recuperar acceso desde la consola, restaurar `deviceMode: off` y vaciar `deviceSessions` en una actualización. Para revocar un equipo, retirar también su registro y revocar los tokens de la cuenta.

Un permiso acompaña al token de Firebase durante su vigencia. Las reglas no reciben la IP del cliente y no pueden comprobar el hardware por solicitud. Las descargas por URL firmadas o con token, el almacenamiento local, las pestañas abiertas y los datos ya descargados requieren controles adicionales. Tratar los equipos de uso compartido con una política de bloqueo y limpieza de datos locales.
