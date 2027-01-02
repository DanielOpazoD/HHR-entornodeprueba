# Registro y verificación de equipos de HHR

El sistema vincula la cuenta de Firebase, una salida IP autorizada y una credencial WebAuthn ES256. La clave privada permanece en el autenticador. La autorización se obtiene al iniciar o restaurar sesión. El permiso dura hasta 30 minutos y se limita a la vigencia de ambos registros. Al vencer, volver a verificar el equipo mediante un nuevo ingreso o recarga. Se conserva un único inicio activo por UID.

## Integración con el control apagado

Dejar `VITE_HHR_DEVICE_ACCESS` sin definir o en `false`, y `deviceMode` ausente o en `off`. Sin `HHR_DEVICE_ORIGIN` el endpoint devuelve 403 y no requiere el secreto al desplegar. El acceso habitual no invoca WebAuthn. El flujo de GitHub usa la variable de repositorio `HHR_DEVICE_ORIGIN` durante el descubrimiento y despliegue de Functions. Preparar el secreto antes de definir el origen.

## Configuración previa

1. Definir `HHR_DEVICE_ORIGIN` en Netlify Functions y Firebase Functions con el origen HTTPS exacto de pruebas, sin barra final. Usar únicamente el dominio institucional seleccionado para el piloto. No habilitar orígenes de preview.
2. Crear un secreto aleatorio de al menos 32 bytes para `HHR_DEVICE_BRIDGE_SECRET`. Usar el mismo valor en Secret Manager de hhr-pruebas y en Netlify Functions. Reservar la variable a esos runtimes. El origen y la lista de IP se validan en Netlify. El servidor verifica la firma y la antigüedad de la petición, el token de Firebase, la cuenta y el rol.
3. Configurar las IP exactas en `HHR_ALLOWED_IPS` y el filtro de Netlify. Activar `VITE_HHR_DEVICE_ACCESS=true` en el build de pruebas. Hasta completar las comprobaciones mantener `deviceMode: off`. La lista de acceso de la función de equipo se aplica incluso en modo de auditoría de red.
4. Confirmar el registro de dos administradores con cuentas individuales y probar cada flujo antes de activar `deviceMode: enforce`. Revisar las [sesiones](seguridad-sesiones-pruebas.md) y la [red](seguridad-red-pruebas.md). Separar el piloto de datos reales y comprobar que el secreto existe antes de cualquier despliegue de Functions.

## Alta supervisada

El operador de Firebase crea `hhr_device_registry/<uid>` con estos campos. Los valores del ejemplo son ficticios. Las fechas son enteros Unix en milisegundos.

```json
{
  "enabled": true,
  "ips": ["192.0.2.10"],
  "expiresAt": 1810000000000,
  "enrollmentExpiresAt": 1800000000000,
  "keys": []
}
```

Abrir una ventana corta de alta y supervisar el inicio del usuario desde su equipo. El navegador solicita verificación local y presenta una huella SHA-256. El servidor guarda la clave pública como `pending` y cierra la ventana. Comparar la huella completa con la del equipo en persona, comprobar su inventario y verificar la identidad del responsable. Tras aprobar, copiar `pending` a `keys` y añadir a esa entrada `ips` y `expiresAt`. Eliminar `pending` en la misma actualización. El usuario vuelve a ingresar y firma un desafío de uso único. Máximo diez claves por cuenta.

La clave debe estar destinada al usuario y al origen configurado. El servidor exige presencia y verificación del usuario y rechaza credenciales sincronizables. El alta usa una clave pública SPKI con aprobación humana. No hay certificación de fabricante ni verificación de atestación de hardware. Para ligar el acceso a un PC concreto, verificar un autenticador integrado y administrado. Las llaves USB se pueden mover a otro equipo. Un navegador incompatible o una llave sincronizable requieren otro autenticador.

## Baja y pruebas

Para retirar una llave, eliminarla de `keys`, limpiar `pending` y `challenge` y retirar la entrada del UID en `config/individualAccounts.deviceSessions` en una única operación administrativa. Para una baja total, deshabilitar también el registro y revocar los tokens de Firebase. Retirar las IP de Netlify cuando ya no sean necesarias para otra cuenta.

Comprobar con datos sintéticos el alta, el rechazo antes de aprobación, la conexión desde otra IP, la firma de otro usuario, el reuso del desafío, la caducidad y la revocación. Verificar ambos inicios de sesión, las pestañas simultáneas y la recuperación de cambios offline. Revisar en especial el comportamiento al expirar durante una sesión larga. Los permisos de Firebase se comprueban por solicitud mediante el token vigente. La IP y la llave se comprueban al emitir el permiso. Para exigir la red en cada operación se requiere una pasarela que controle todo el tráfico de datos.

El flujo usa las API nativas de [WebAuthn](https://www.w3.org/TR/webauthn-3/) y las primitivas de firma de Node. Revisar la implementación ES256 y realizar pruebas con los autenticadores físicos antes de activar el piloto.
