# Documentos Clínicos

## Arquitectura

- `components/`: shell visual del workspace, hoja clínica y renderers especializados por sección.
- `hooks/`: bootstrap remoto, draft/autosave, exportación y estado UI efímero de la hoja.
- `controllers/`: reglas puras de compatibilidad, validación, secciones, rich text y permisos.
- `domain/`: templates del editor, fábricas de borradores, contexto del episodio y membrete. Las
  entidades, las definiciones por tipo documental y la versión de esquema viven en
  `src/domain/clinical-documents`.
- `services/`: impresión, exportación PDF y sincronización con infraestructura.
- `contracts/`: contratos propios del feature (adjuntos, importación con IA, paciente, sidebar). La
  validación runtime de documentos y templates vive en
  `src/domain/clinical-documents/runtimeContracts.ts`.

## Decision Guide

- Contrato del workspace y extensibilidad: [docs/adr/ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT.md](../../../docs/adr/ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT.md)
- Nota de arquitectura del feature: [ARCHITECTURE.md](./ARCHITECTURE.md)

## Flujo principal

1. `useClinicalDocumentWorkspaceBootstrap` carga templates y subscribe documentos por episodio.
2. `useClinicalDocumentWorkspaceDraft` hidrata documentos legacy al esquema actual, mantiene draft local y resuelve conflictos remotos.
3. `ClinicalDocumentSheet` compone subcomponentes puros y usa `useClinicalDocumentSheetState` para estado UI no persistente.
4. `useClinicalDocumentWorkspaceDocumentActions` crea y elimina borradores.
5. `useClinicalDocumentWorkspaceExportActions` imprime y exporta JSON.
6. Repositorio y templates validan contratos runtime antes de devolver o persistir datos.

## Draft, autosave y compatibilidad

- Todo documento nuevo se crea con `schemaVersion` actual.
- Documentos antiguos se hidratan por `hydrateClinicalDocumentRecord` (`src/domain/clinical-documents/compatibility.ts`).
- Todo documento/template leído o persistido pasa por contratos runtime.
- El reducer del draft separa:
  - edición local
  - base persistida
  - actualización remota pendiente como estado interno no visible
  - estado de autosave
- `lastPersistedSnapshotRef` sigue siendo el punto de comparación para detectar cambios locales.
- La resolución de carga remota y la persistencia del editor pasan por use cases de aplicación.
- UX no deseada: el módulo no debe volver a mostrar avisos o acciones manuales de conflicto remoto
  como "Actualización remota pendiente", "Recargar remoto" o "Descartar local". La hoja debe mantener
  el borrador local visible y resolver la sincronización por el flujo interno/autosave.

## Tipos documentales y secciones especiales

- `src/domain/clinical-documents/definitions.ts` define el comportamiento por `documentType`.
- Cada definición puede declarar:
  - `sectionRenderers`
  - `sectionNormalizers`
  - `sectionValidators`
  - `printOptions`
- Las secciones especiales no deben agregarse con `if` en la hoja; deben registrarse en la definición del documento.
- La integridad del registry debe validarse con tests dedicados.

## Integraciones rápidas del sidebar

- El sidebar del workspace puede exponer atajos clínicos contextuales junto al nombre del paciente.
- `LAB` mantiene el flujo de inserción resumida hacia el documento activo y debe insertar en la
  sección editora activa; si no hay sección activa válida, cae a la primera sección visible.
- El atajo con icono de rayo (`MMRAD`) abre un mini-dialog para estudios `CT` de los últimos 30 días.
- Ese mini-dialog solo aparece cuando existe documento activo editable y usa el mismo backend MMRAD del modal principal.
- El texto copiado de MMRAD debe seguir este formato:
  - `TAC de <zona anatómica> (DD-MM-YYYY).`
  - `Hallazgos: ...`
  - `Impresión: ...`
- El parser de MMRAD debe limpiar firma, footer y scripts antes de exponer `Hallazgos` / `Impresión`.

## Impresión y exportación

- `clinicalDocumentPrintDomSanitizer`: limpia la hoja para impresión.
- `clinicalDocumentPrintHtmlBuilder`: construye el HTML imprimible.
- `clinicalDocumentBrowserPrintService`: abre impresión desde la misma página.
- Imprimir abre la vista previa sin generar ni subir un PDF.
- La búsqueda global conserva la descarga/vista previa PDF. Los metadatos PDF antiguos siguen
  siendo compatibles al leer documentos, sin nuevas exportaciones a Drive.
- `clinicalDocumentPdfRenderService`: orquesta render backend y fallback snapshot, y decodifica el
  PDF base64 que devuelve el backend.
- `clinicalDocumentPdfRenderService`: renderizado remoto print-styled vía Santiago Gen 2 (con fallback estructurado en `clinicalDocumentPdfService`).
- Los resultados esperados de exportación/impresión deben resolverse con outcomes tipados y
  notices compartidos.
- `useClinicalDocumentWorkspaceDocumentActions` debe tratar outcomes fallidos como estado esperado:
  crear y eliminar no deben depender de `throw` para informar bloqueos o
  degradaciones recuperables al usuario.

## Invariantes

- `sections` siempre se ordenan por `order`.
- Estados legacy firmados deben hidratarse como borradores editables antes de salir del repositorio.
- `footerMedicoLabel`, `footerEspecialidadLabel` y `patientInfoTitle` nunca deben quedar vacíos tras hidratar/persistir.
- Nuevas migraciones deben pasar por el controlador de compatibilidad, no por parches ad hoc en componentes.

## Checks del feature

- `npm run test:clinical-documents`
- `npm run typecheck`
- Nota de arquitectura en [ARCHITECTURE.md](./ARCHITECTURE.md)

## Runtime boundaries

- El consumo externo UI debe entrar por `@/features/clinical-documents` o `@/features/clinical-documents/public`.
- Los contratos y entidades compartidos con `application` y `services` viven directamente en
  `src/domain/clinical-documents/*` (capa 0), sin puente `internal.ts`.
- Los deep imports hacia `components/`, `services/`, `hooks/` o `controllers/` desde fuera de la
  feature están prohibidos y quedan cubiertos por tests de gobernanza estática.
- La hoja principal no debe recuperar `if` especiales por `documentType`; la extensibilidad entra por definiciones/section renderers.
- Todo documento/template leído o persistido debe pasar por contratos runtime antes de salir del repositorio.
- La impresión/exportación debe reportar fallos por telemetría operativa y no depender de logs sueltos.
- Fechas visibles del workspace, sidebar y nombres de PDF deben reutilizar presentation helpers
  compartidos; no deben reaparecer variantes locales de fecha u origen documental en controllers.
- Los servicios del feature que lean/escriban settings remotos deben consumir puertos/runtime adapters
  inyectables; `defaultFirestoreRuntime` no debe reaparecer como dependencia directa del feature.
- `check:repo-hygiene` bloquea imports profundos nuevos desde fuera de la feature para que
  `application` y `shared` dependan solo del entrypoint público.

## Test entrypoints recomendados

- `npm run test:clinical-documents`
- `npx vitest run src/tests/features/clinical-documents src/tests/services/repositories/ClinicalDocumentRepository.test.ts`

## Safe change links

- [docs/CI_GATES_AND_FAILURE_RUNBOOKS.md](../../../docs/CI_GATES_AND_FAILURE_RUNBOOKS.md)
- [docs/adr/ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT.md](../../../docs/adr/ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT.md)
