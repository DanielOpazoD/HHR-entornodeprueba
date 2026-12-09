# Runbook Recetas: respaldo mensual y eliminación manual

## Política vigente

Las recetas del módulo de visualización no se eliminan automáticamente por edad.
El campo histórico `expiresAt` se conserva como fecha sugerida de revisión para
el respaldo mensual, no como TTL operativo.

## Cierre mensual

1. Entrar al visor de recetas con una cuenta autorizada.
2. Exportar el respaldo mensual en PDF y guardarlo en el repositorio operativo definido por el hospital.
3. Revisar que el respaldo incluya las recetas esperadas del período.
4. Recién después del respaldo, eliminar manualmente las recetas que el administrador decida retirar.
5. Si hay duda sobre un respaldo, no eliminar la receta y escalar a administración.

## Verificación técnica

Después de desplegar Functions, confirmar que no exista una función o scheduler
activo llamado `cleanExpiredPrescriptions`. La eliminación esperada debe generar
eventos `PRESCRIPTION_MANUAL_DELETED`; los eventos `PRESCRIPTION_RETENTION_DELETED`
solo pueden aparecer como historial de versiones antiguas.

## Seguridad del acceso QR + PIN

- **Política de PIN (`pinPolicyVersion = 2`)**: todo PIN de acceso QR debe tener
  entre 6 y 12 dígitos y almacenarse con `scrypt`. Si un entorno tenía un PIN
  legado de 4 dígitos o SHA-256, el backend exige rotación desde la vista
  administrativa (`setPrescriptionAccessPinSantiago`) antes de aceptar accesos QR.
- **Protección contra fuerza bruta en dos capas**:
  - Bloqueo por origen (`prescriptionPinLockouts/{sha256}` derivado del salto
    confiable más a la derecha de `X-Forwarded-For`): 5 fallos bloquean ese origen
    por 15 minutos sin bloquear al resto del hospital.
  - Cortacircuito global en `config/prescriptionsAccess`: 25 fallos acumulados en
    una ventana de 15 minutos pausan el acceso QR por 15 minutos y emiten alerta
    estructurada (`PRESCRIPTION_PIN_GLOBAL_CIRCUIT_BREAKER_TRIPPED`, sin PII ni PIN)
    en Cloud Logging y `hospitals/{hospitalId}/functionsTelemetry`. El personal
    autenticado sigue operando normalmente.
- **Limpieza TTL de lockouts**: cada documento en `prescriptionPinLockouts` incluye
  `expireAt` a 24 h. Aplicar la política TTL con:
  `node scripts/apply-firestore-storage-policy.mjs --project=<hhr-pruebas|hhr-serviciohospitalizados> --apply`.
- **Minimización en modo QR + PIN**: tanto el selector de camas como el visor
  de solo lectura (`listPrescriptionUploadReadonlyRecordsSantiago`) omiten `patientRut`,
  correo/UID del cargador, notas y URLs de imágenes cuando la llamada entra por PIN;
  la foto completa y el RUT requieren sesión clínica autenticada.
