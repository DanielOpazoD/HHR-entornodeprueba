# Runbook — Rotación de secretos y credenciales

Documento único y vivo con el **inventario, procedimiento y cadencia** de rotación de todas las credenciales del sistema HHR. Si un secreto existe en producción y no está listado aquí, **añadirlo es parte de la rotación**.

> **Propiedad:** mantenedor técnico principal.
> **Revisión:** cada vez que se agregue/retire un secreto, y auditoría completa al menos **cada 6 meses** o ante cualquier incidente de acceso.

---

## Índice de secretos

Cada fila es **la fuente de verdad de rotación** para ese secreto. No duplicar este inventario en otros docs.

| ID                     | Nombre                                                                                                                      | Ubicación                                        | Usado por                                                                                                                 | Impacto si se filtra                                                                 | Cadencia sugerida                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `FB-WEB-API-KEY`       | `VITE_FIREBASE_API_KEY`                                                                                                     | Netlify env (prod) + `.env.local` (dev)          | Cliente web (Firebase SDK vía `firebase-config`)                                                                          | Bajo por sí sola — la protección real son las reglas Firestore/Storage               | Ante incidente o cambio de proyecto                           |
| `FB-APP-CHECK`         | `FIREBASE_APP_CHECK_SITE_KEY`, `FIREBASE_APP_CHECK_PROVIDER`                                                                | Netlify env (prod)                               | Cliente web (`firebase-config` → `recaptcha-enterprise`)                                                                  | Medio — atestación cliente contra abuso de endpoints                                 | Ante rotación de clave reCAPTCHA Enterprise                   |
| `GMAIL-OAUTH`          | `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`                                                             | GCP Secret Manager (`hhr-pruebas`) + Netlify env | `sendCensusEmailSantiago`, `sendFugaNotificationSantiago` (GCP); `operational-telemetry*`, `eloisa-drift-alert` (Netlify) | Alto — permite enviar correo en nombre de la cuenta institucional                    | Anual, o ante rotación de la cuenta Google                    |
| `TELEMETRY-ALERTS`     | `OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS`, `OPERATIONAL_TELEMETRY_ALERT_SENDER`, `OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN` | Netlify env (prod)                               | `operational-telemetry`, `operational-telemetry-retry` (alertas independientes de caída Firestore)                        | Alto (refresh token del buzón de alertas)                                            | Anual o ante cambio de buzón de alertas                       |
| `ELOISA-DRIFT`         | `DRIFT_WEBHOOK_TOKEN`, `ELOISA_DRIFT_ALERT_RECIPIENT`                                                                       | Netlify env (prod)                               | `eloisa-drift-alert` (webhook 0-PHI de drift estructural de la extensión)                                                 | Medio — permite disparar correos de diagnóstico al mantenedor                        | Semestral / ante incidente                                    |
| `AI-GEMINI`            | `GEMINI_API_KEY`                                                                                                            | GCP Secret Manager (`hhr-pruebas`)               | `clinicalAiSantiago` (GCP)                                                                                                | Medio — coste y rate limits                                                          | Trimestral / ante incidente                                   |
| `AI-OPTIONAL`          | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`                                                                                       | GCP Secret Manager (si se vinculan)              | `clinicalAiSantiago` (requiere agregarlos a `secrets` en `clinicalAiSantiagoFunction.js`)                                 | Medio                                                                                | Trimestral / ante incidente                                   |
| `AI-LOCAL-*`           | `VITE_LOCAL_GEMINI_API_KEY`, `VITE_LOCAL_OPENAI_API_KEY`, `VITE_LOCAL_ANTHROPIC_API_KEY`                                    | **Sólo `.env.local` de desarrolladores**         | Fallback AI en `localhost`                                                                                                | Medio (usa cuota personal del dev)                                                   | Cada desarrollador lo gestiona; nunca subir a Netlify         |
| `MMRAD-RIS`            | `MMRAD_USERNAME`, `MMRAD_PASSWORD`                                                                                          | GCP Secret Manager (`hhr-pruebas`)               | `mmradSearchSantiago`, `mmradDicomSantiago`                                                                               | Alto — acceso al RIS radiológico                                                     | Según política del proveedor MMRAD. Ante incidente: inmediato |
| `SYSLAB-PROXY`         | `SYSLAB_PROXY_URL`, `SYSLAB_API_TOKEN`                                                                                      | GCP Secret Manager (`hhr-pruebas`)               | `syslabProxySantiago`, `exalabProxySantiago`                                                                              | Alto — acceso al puente remoto de laboratorio en red local                           | Anual o ante cambio de clave del Mac mini                     |
| `FB-FUNCTIONS-ADMIN`   | Service account implícito en Firebase Functions (`FIREBASE_SERVICE_ACCOUNT_HHR` en GitHub Actions)                          | Google Cloud + GitHub Secrets                    | `functions/index.js` (47 Gen 2 en `hhr-pruebas`) y CI de despliegue                                                       | Crítico — privilegios admin Firestore/Auth/deploy                                    | Rotar si se sospecha compromiso o al cambiar de mantenedor    |
| `GOOGLE-HANDOFF-SHEET` | `MEDICAL_HANDOFF_APPS_SCRIPT_URL`, `MEDICAL_HANDOFF_SHARED_SECRET` (Firebase) y `HHR_HANDOFF_SHARED_SECRET` (Apps Script)   | Firebase Secret Manager + Apps Script            | `openMedicalHandoffSpreadsheetSantiago`                                                                                   | Alto — permite solicitar la creación o actualización de planillas con datos clínicos | Anual, ante incidente o cambio de cuenta institucional        |

> **Nota:** el secret-leak scan (`npm run check:secret-leaks`) bloquea accidentalmente commitear archivos prohibidos. No reemplaza la rotación — la complementa.
> **Higiene de variables retiradas en Netlify (`testinghhr`):** tras la convergencia a Cloud Functions Gen 2 Santiago (`southamerica-west1`), el retiro del pasaporte offline heredado y el retiro de `netlify/functions/lib/ai-provider.ts` (`eloisa-drift-alert` ahora usa resumen determinista), se retiraron de Netlify las 8 variables sin consumidores: `MMRAD_USERNAME`, `MMRAD_PASSWORD`, `SYSLAB_API_TOKEN`, `SYSLAB_PROXY_URL`, `PASSPORT_SECRET_KEY`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PROJECT_ID` y `GEMINI_API_KEY`.

---

## Procedimiento genérico de rotación

Aplicar para cualquier secreto del inventario. Pasos específicos por secreto en la siguiente sección.

1. **Generar nuevo secreto** en el sistema de origen (Google Cloud, proveedor AI, etc.).
2. **Publicar en GCP Secret Manager o Netlify** (según destino) **sin borrar el anterior todavía**. Netlify soporta convivencia temporal sólo si el código tolera ambas claves; si no, planificar ventana.
3. **Deploy y smoke test**:
   - Producción: verificar endpoint afectado (p. ej. envío de correo, búsqueda CIE-10).
   - Correr `npm run test:risk:platform` antes de promover.
4. **Revocar el secreto antiguo** en el proveedor.
5. **Registrar la rotación**: fecha, secreto, operador y motivo como entrada en `docs/RUNBOOK_SECRET_ROTATION_LOG.md` (crear si no existe — ver plantilla abajo).
6. **Si el secreto estuvo en `.env.example`** o docs: asegurarse de que ahí sólo haya placeholders.

### Plantilla de entrada en el log

```
## YYYY-MM-DD — <ID del secreto>
- Motivo: <rotación programada | sospecha de compromiso | cambio de mantenedor | …>
- Operador: <nombre>
- Sistemas afectados: <netlify, firebase/gcp>
- Smoke test: <ok | detalles>
- Revocación del anterior: <timestamp>
```

---

## Procedimientos específicos

### Firebase Web API Key (`FB-WEB-API-KEY`)

1. Google Cloud → APIs & Services → Credentials → regenerar la API key del proyecto.
2. Actualizar `VITE_FIREBASE_API_KEY` en Netlify (prod) y `.env.local` del mantenedor.
3. Redeploy. Smoke: login, lectura de censo.
4. La exposición de esta clave en el bundle es **esperable**: la protección real vive en `firestore.rules` y `storage.rules`.

### Gmail OAuth (`GMAIL-OAUTH`)

1. Google Cloud Console → OAuth 2.0 Client IDs → generar nuevo client secret.
2. Re-autorizar para obtener nuevo `GMAIL_REFRESH_TOKEN` (scope `gmail.send`).
3. Actualizar las tres variables en **GCP Secret Manager (`hhr-pruebas`)** (y redesplegar `sendCensusEmailSantiago` / `sendFugaNotificationSantiago`) y en **Netlify** (`operational-telemetry*`, `eloisa-drift-alert`).
4. Smoke: un envío controlado de prueba (modo prueba del correo de censo).
5. Revocar el client secret antiguo en Google Cloud.

### AI providers (`AI-GEMINI`, `AI-OPTIONAL`)

1. Provider console → crear nueva key.
2. Actualizar `GEMINI_API_KEY` en **GCP Secret Manager (`hhr-pruebas`)** y redesplegar `clinicalAiSantiago`.
3. Smoke: probar `clinicalAiSantiago` desde Administración → Proveedores IA (`Probar`).
4. Revocar key antigua.

### MMRAD RIS (`MMRAD-RIS`)

1. Coordinar con el administrador de MMRAD para reset de contraseña.
2. Actualizar `MMRAD_USERNAME` / `MMRAD_PASSWORD` en **GCP Secret Manager (`hhr-pruebas`)** y redesplegar `mmradSearchSantiago` / `mmradDicomSantiago`.
3. Smoke: búsqueda de un examen conocido.

### Firebase Functions admin (`FB-FUNCTIONS-ADMIN`)

1. Google Cloud → IAM → service accounts del proyecto.
2. Rotar credenciales del service account usado por Firebase Functions y el secreto `FIREBASE_SERVICE_ACCOUNT_HHR` de GitHub Actions.
3. Redeploy de functions.
4. Smoke: `setUserRoleSantiago` con una cuenta de pruebas (ver `RUNBOOK_AUTH_ACCESS_INCIDENTS`).

### Entrega médica Google Sheets (`GOOGLE-HANDOFF-SHEET`)

1. Generar un secreto nuevo con un CSPRNG y de al menos 24 caracteres. No registrarlo,
   commitearlo ni incluirlo como argumento de shell.
2. Introducir el valor mediante un canal seguro en `HHR_HANDOFF_SHARED_SECRET`, dentro de las
   propiedades del Apps Script institucional.
3. Introducir el mismo valor mediante la entrada segura de Firebase CLI con
   `firebase functions:secrets:set MEDICAL_HANDOFF_SHARED_SECRET`.
4. Si cambia el despliegue, actualizar también `MEDICAL_HANDOFF_APPS_SCRIPT_URL` con la URL `/exec`.
5. Desplegar `openMedicalHandoffSpreadsheetSantiago` y ejecutar un smoke test controlado de apertura/actualización de planilla médica (ver `functions/lib/handoff/` y pruebas asociadas).
6. Si el smoke test falla, restaurar el valor anterior compatible tanto en
   `HHR_HANDOFF_SHARED_SECRET` como en `MEDICAL_HANDOFF_SHARED_SECRET`, volver a desplegar la
   función y repetir el smoke test. No eliminar ningún despliegue durante este rollback.
7. Eliminar despliegues antiguos de Apps Script sólo después de que el smoke test confirme la
   integración nueva.

---

## Ante sospecha de compromiso

1. **Revocar inmediato** el secreto sospechoso antes de generar el nuevo.
2. Revisar logs relevantes:
   - Netlify function logs.
   - Google Cloud audit logs (Firebase, Gmail).
   - Firestore security rule denials.
3. Consultar `RUNBOOK_AUTH_ACCESS_INCIDENTS.md` si el compromiso involucra acceso de usuario.
4. Completar la rotación según el procedimiento estándar.
5. Documentar el incidente en el log con prefijo `INCIDENT:`.

---

## Qué **NO** hace este runbook

- No reemplaza `RUNBOOK_AUTH_ACCESS_INCIDENTS.md` para incidentes de acceso de usuario.
- No reemplaza `RUNBOOK_AI_PROVIDER_OPERATIONS.md` para troubleshooting de providers AI (sólo cubre rotación).
- No cubre rotación de dependencias npm — eso vive en el workflow `.github/workflows/security-audit.yml`.
