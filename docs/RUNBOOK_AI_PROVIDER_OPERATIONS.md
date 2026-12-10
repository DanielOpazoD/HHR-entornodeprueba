# Runbook AI Provider Operations

## Objetivo

Operar y diagnosticar los providers AI autorizados para búsqueda CIE-10/FONASA e importación de documentos clínicos. La sugerencia de nombre de archivos adjuntos (`/clinical-attachment-name`) es **determinista en servidor** (`tipo + fecha + extensión`) y no egresa datos a proveedores externos.

## Endpoints sensibles

- `functions/lib/ai/clinicalAiSantiagoFunction.js` (`clinicalAiSantiago` en `southamerica-west1`, rutas `/cie10-search`, `/clinical-document-import`, `/clinical-attachment-name`, `/admin-status`, `/admin-test`)
- `netlify/functions/eloisa-drift-alert.ts` (alerta 0-PHI de drift estructural de la extensión hacia correo de soporte)

## Lista blanca de proveedores permitidos y requisitos contractuales

Solo se aceptan proveedores incluidos explícitamente en `SUPPORTED_PROVIDERS` (`gemini`, `openai`, `anthropic`). **DeepSeek está retirado y bloqueado en código.**

Antes de habilitar cualquier proveedor de la lista blanca en producción (`hhr-hospitalizados`), el responsable debe verificar y documentar:

1. **Plan comercial / API de pago con cláusula explícita de no entrenamiento** con prompts ni respuestas clínicas (no usar tiers gratuitos que entrenen modelos).
2. **Acuerdo de procesamiento de datos (DPA) / retención mínima vigente** con el proveedor elegido (Google Cloud / Gemini API de pago, OpenAI API comercial o Anthropic API comercial).
3. **Minimización de entrada**: nunca enviar identificadores administrativos (nombre, RUT, ficha) en prompts; mantener `sanitizeClinicalImportText` activo en el servidor.

## Variables soportadas

- `AI_PROVIDER=gemini|openai|anthropic`
- `GEMINI_API_KEY` (vinculada por defecto en `clinicalAiSantiago` vía GCP Secret Manager)
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` (opcionales: requieren declararse en `secrets` de `clinicalAiSantiagoFunction.js` si se activan en Santiago)
- `GEMINI_MODEL`
- `OPENAI_MODEL`
- `ANTHROPIC_MODEL`

## Política de resolución

1. Si ADMIN definió routing en `hospitals/{hospitalId}/settings/aiProviderRouting` con un proveedor de la lista blanca, usar ese provider para la acción solicitada (`clinical_document_import` o `cie10_search`).
2. Si no hay routing válido para la acción, usar `AI_PROVIDER` (si pertenece a la lista blanca).
3. Si `AI_PROVIDER` no está definido, usar el primer provider configurado de la lista blanca (`gemini`, `openai`, `anthropic`).
4. Si la acción selecciona un provider sin llave configurada en el entorno de `clinicalAiSantiago`, responder como `AI not configured` sin caer silenciosamente a otro provider.

## Checklist operativo

1. Confirmar provider activo en la lista blanca, contrato/plan sin entrenamiento vigente, secreto vinculado en GCP Secret Manager y routing ADMIN para la acción.
2. Verificar que el usuario tenga rol permitido para el endpoint.
3. Desde ADMIN, usar `Probar` en la acción/proveedor afectado para validar la llave sin exponer secretos.
4. Revisar si el fallo proviene de auth, contexto clínico o provider externo.
5. Si se habilita OpenAI o Anthropic en `clinicalAiSantiago`, confirmar que el secreto exista en Secret Manager y figure en `secrets` del entrypoint.
6. Si falla el empaquetado de funciones auxiliares de Netlify (`eloisa-drift-alert`), correr `npm run check:netlify-functions-bundle`.

## Fallos típicos

- `401`: falta `Authorization: Bearer`.
- `403`: rol sin acceso.
- `404`: contexto clínico/paciente no encontrado.
- `502`: prueba de provider fallida o servicio externo no disponible.
- `500`: provider AI o configuración inválida.

## Comandos

```bash
npm run test:risk:platform
npm run check:serverless-runtime-governance
```
