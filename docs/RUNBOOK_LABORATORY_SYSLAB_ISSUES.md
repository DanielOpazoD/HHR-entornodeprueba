# Runbook: Laboratorio / Syslab Issues

## Modos de transporte (`VITE_SYSLAB_TRANSPORT`)

| Modo        | Ruta                                                                                                                  | Uso                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `extension` | `HHR → content-hhr-syslab → extensión Eloísa → Syslab LAN (10.4.69.90)`                                               | Flujo principal en red del hospital; entrega localizadores opacos con caducidad (30 min), sin exponer credenciales ni rutas internas. |
| `remote`    | `HHR → syslabProxySantiago / exalabProxySantiago (southamerica-west1) → Mac mini`                                     | Equipos fuera de la LAN; emite referencias cifradas `hhr-syslab-remote://report/...` (30 min), máximo 3 informes por lote.            |
| `auto`      | Sondea extensión (`parbusqueRut.php`, timeout 2 s / espera máx. 4,5 s); sin confirmación fresca cae al puente remoto. | Producción híbrida (requiere extensión `>= 0.48.75`).                                                                                 |

- **Límite de confianza:** producción solo acepta `https://testinghhr.netlify.app`; desarrollo local solo `http://localhost:3000`.
- **Fallback Express heredado:** solo activo si se define explícitamente `VITE_SYSLAB_API_URL` o `SYSLAB_PROXY_URL` (HHR nunca asume `localhost:3000` como proxy).

## Síntomas y acciones rápidas

| Síntoma                                   | Causa probable                                           | Acción                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"Failed to fetch"`                       | Extensión inactiva o sesión Syslab caída                 | Confirmar extensión activa, recargar HHR y reconectar Syslab en Eloísa (en modo Express heredado verificar `curl "${VITE_SYSLAB_API_URL}/api/exams?rut=12345678"`).                                                                                                                   |
| `"Error interno al procesar el scraping"` | Sin alcance a `10.4.69.90`                               | Verificar red hospitalaria y `ping 10.4.69.90`.                                                                                                                                                                                                                                       |
| `Unexpected token '<'`                    | Proxy devolvió HTML/login en vez de JSON                 | Verificar sesión Syslab y `VITE_SYSLAB_API_URL`; no restaurar fallback implícito a `localhost:3000`.                                                                                                                                                                                  |
| 0 exámenes                                | Sin exámenes o RUT mal formateado                        | Syslab espera RUT solo dígitos sin DV (`12345678`); validar en `http://10.4.69.90/syslab/`.                                                                                                                                                                                           |
| Lote detenido por identidad               | RUN del PDF distinto al solicitado o encabezado ilegible | Abrir la orden en Syslab y contrastar el encabezado original; nunca sustituir identidad ni publicar lotes parciales. Las órdenes con aviso HTML «No hay exámenes validados» se omiten sin bloquear el resto.                                                                          |
| PDF no visible                            | Lote caducado (30 min) o sesión expirada                 | Renovar sesión Syslab y repetir búsqueda (no mezclar enlaces de búsquedas distintas).                                                                                                                                                                                                 |
| Parser no reconoce variable               | Diferencia de formato en tabla/unidad                    | Reproducir con fixture sintético y correr `npx vitest run src/tests/features/laboratory/labParserParity.test.ts src/tests/features/laboratory/labClinicalParsingRegression.test.ts`. No convertir comparadores (`<`, `>`) en números exactos ni mezclar unidades (`mg/L` vs `mg/dL`). |

- **Límites de selección:** análisis en lotes secuenciales de hasta `3` informes (`24` máximo por solicitud/descarga PDF combinada). Cambiar de paciente o cerrar el panel detiene los lotes restantes.
- **Polling de login:** consulta cada 2 s solo con la pestaña visible; se pausa en segundo plano y se limpia al cerrar.

## Configuración y rollback del puente remoto (Mac mini)

1. Configurar `SYSLAB_PROXY_URL` y `SYSLAB_API_TOKEN` en GCP Secret Manager (`hhr-pruebas`) y desplegar `syslabProxySantiago` y `exalabProxySantiago` (`southamerica-west1`). La cuenta de CI solo requiere `roles/secretmanager.viewer`.
2. Verificar `OPTIONS` desde origen HHR y rechazo sin sesión Firebase.
3. Instalación/arranque del Mac mini: [API-laboratorioHHR](https://github.com/DanielOpazoD/API-laboratorioHHR#instalación-mañana-en-el-mac-mini). Un proceso vivo sin sesión Syslab activa falla el health check (presupuesto 50 s).
4. **Rollback a solo extensión:** fijar `VITE_SYSLAB_TRANSPORT=extension` y redesplegar.
