# Runbook Netlify Serverless Deploy

## Objetivo

Diagnosticar rápido fallos de build, bundling y runtime en `netlify/functions`.

## Fuente canónica

- `package.json`
- `.nvmrc`
- `netlify.toml`
- `scripts/config/serverless-sensitive-coverage.json` y `src/shared/contracts/serverless.ts`

## Checklist de pre-deploy

1. Confirmar que `.nvmrc`, `package.json > engines.node` y `netlify.toml > NODE_VERSION` estén alineados.
2. Ejecutar `npm run check:serverless-runtime-governance`.
3. Ejecutar `npm run check:netlify-functions-bundle`.
4. Ejecutar `npm run build`.
5. Confirmar variables de entorno obligatorias del endpoint afectado.

## Fallos típicos

### 1. Build local funciona y Netlify falla

1. Ejecutar `npm run check:serverless-runtime-governance`.
2. Confirmar versión de Node usada por Netlify.
3. Revisar warnings `EBADENGINE` en el log de instalación.
4. Repetir `npm run check:netlify-functions-bundle` localmente.

### 2. Netlify no puede resolver una dependencia

1. Identificar el archivo exacto reportado por Netlify.
2. Verificar si importa runtime de Firebase Functions desde `netlify/functions`.
3. Si el helper es puro, moverlo fuera del adapter de runtime.
4. Si el módulo debe quedar externo, agregarlo explícitamente en `netlify.toml > external_node_modules`.

### 3. Build del frontend pasa, pero falla el empaquetado de Functions

1. Ejecutar `npm run check:netlify-functions-bundle`.
2. Revisar imports cruzados desde `functions/lib/**` hacia `netlify/functions/**`.
3. Confirmar que los helpers compartidos no dependan de `firebase-functions/v1`.

### 4. Falla instalación de dependencias en `/.netlify/plugins` (`ENOTFOUND`)

Síntoma típico en log:

- `Error while installing dependencies in /opt/build/repo/.netlify/plugins/`
- `npm error code ENOTFOUND`
- `request to https://<host>.netlify.app/packages/<plugin>.tgz failed`

Diagnóstico:

1. Este error ocurre **antes** del build de la app y normalmente no está causado por cambios en `src/**`.
2. Netlify está intentando instalar un Build Plugin remoto (generalmente configurado a nivel de sitio/UI), y el host del paquete no resuelve DNS.
3. Si `netlify.toml` no tiene `[[plugins]]`, el origen probable es la configuración del sitio en Netlify (no del repositorio).

Acciones:

1. Ir a **Site configuration → Build & deploy → Build plugins** y quitar/desactivar el plugin que apunta a `https://<host>.netlify.app/packages/*.tgz`.
2. Si ese plugin es requerido, publicar su paquete en un host estable (npm registry o URL interna válida) y actualizar la referencia.
3. Reintentar deploy con **Clear cache and deploy site**.
4. Si persiste, validar resolución DNS del host del plugin desde un entorno externo y revisar estado de Netlify.

## Artefactos de empaquetado Netlify

`npm run check:netlify-functions-bundle` compila con esbuild cada función restante en
`netlify/functions/` (`firebase-config`, `operational-telemetry`, `operational-telemetry-retry`,
`eloisa-drift-alert`, `exalab-proxy`) para verificar que el bundle resuelve todas sus
dependencias y que el entrypoint ESM carga limpiamente.

Los flujos clínicos autenticados de correo, IA, MMRAD, Syslab/Exalab y proxy de imágenes
(`sendCensusEmailSantiago`, `sendFugaNotificationSantiago`, `clinicalAiSantiago`,
`mmradSearchSantiago`, `mmradDicomSantiago`, `syslabProxySantiago`, `exalabProxySantiago`,
`prescriptionImageProxySantiago`) se ejecutan en **Cloud Functions Gen 2 (`southamerica-west1`)**.

## Variables y contratos

- El cliente de correo restante en Netlify (`netlify/functions/lib/gmailClient.ts`, usado por
  `operational-telemetry*` y `eloisa-drift-alert`) invoca directamente la API REST de Gmail +
  OAuth2 sin depender de `googleapis`.
- Variables de runtime serverless: revisar `scripts/config/serverless-sensitive-coverage.json` y `.env.example`.
- Providers AI: revisar `docs/RUNBOOK_AI_PROVIDER_OPERATIONS.md`.
- Dependencias externas del bundler Netlify (`netlify.toml`): `xlsx-populate` y `exceljs` ya no se
  empaquetan en Netlify (la exportación protegida del correo de censo vive en Cloud Functions Gen 2
  `sendCensusEmailSantiago`).

## Comandos

```bash
npm run check:serverless-runtime-governance
npm run check:netlify-functions-bundle
npm run build
```
