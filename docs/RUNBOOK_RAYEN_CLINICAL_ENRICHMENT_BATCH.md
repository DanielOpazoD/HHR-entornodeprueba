# Runbook: Enriquecimiento Clínico Transaccional Rayen

Operación y diagnóstico de `applyRayenClinicalEnrichmentBatchSantiago` (`southamerica-west1`) y días divididos (`clinicalDerived`, fase 1a).

## Contrato operativo

- El cliente ejecuta únicamente modo `enforced` (`preview/enforced` en política global v2 confirmada por servidor, revisión monotónica congelada en `rayenSyncHistory`). Una política ausente, inválida o solo en caché bloquea nuevas corridas; el cliente nunca hace fallback al escritor individual.
- Campos exclusivos del lote: dispositivos, escalas, signos vitales + historiales, `clinicalAlerts`, `clinicalSyncCheckpoint` y `clinicalCarryover`.
- Límites duros por lote: máximo `32` pacientes/cunas, `500 KB` por payload y `900 KB` por documento Firestore (`dailyRecord`, snapshot o `clinicalDerived`). Si excede, falla antes de la primera mutación (atomicidad).
- Autoridad y anti-rollback:
  - Cada lote valida transaccionalmente `authorityDate === sourceDate`, `runId`, `mutationId` (idempotente), `clinicalEpisodeId` en cama/cuna, política global y `lastUpdated`/`meta.revision`.
  - Lotes históricos (`D-1` u otro destino distinto de origen) exigen rol `admin`.
  - Un guardado estructural completo preserva desde Firestore los campos clínicos del backend por `clinicalEpisodeId` (tolerando traslados).

## Secuencia de despliegue segura

1. Desplegar **primero** Firebase Functions (`Deploy Firebase Functions`, secreto `FIREBASE_SERVICE_ACCOUNT_HHR`, Node 22) y confirmar existencia de `applyRayenClinicalEnrichmentBatchSantiago` en `hhr-pruebas`.
2. Desplegar **después** la aplicación web (el backend v3 tolera ventana de despliegue ordenada; nunca publicar web nueva antes que Functions).
3. Verificar en el panel **Lote clínico transaccional** cero rechazos inesperados de `permission-denied`, `failed-precondition` o `aborted` y paridad `matched`.

## Días divididos (`HHR_CLINICAL_DERIVED_SPLIT_FROM`)

Activado solo cuando la variable de Functions `HHR_CLINICAL_DERIVED_SPLIT_FROM=AAAA-MM-DD` contiene una fecha válida (no modificar sin aprobación explícita del responsable). Al escribir un día `>=` esa fecha, el servidor fija `clinicalDerivedLayout` y guarda `clinicalSyncCheckpoint` y `vitalSignsHistory` en `dailyRecords/{fecha}/clinicalDerived/{clinicalEpisodeId}`. Días anteriores nunca se migran; documentos desplazados se respaldan en `history/clinical-derived-{episode}-{digest}` (`clinical_derived_displaced`).

Códigos de rechazo `failed-precondition` (todos bloqueantes en telemetría como `clinicalDerivedRejection`, sin PHI):

- `clinical_derived_layout_unsupported`: marcador desconocido para la versión actual del servidor.
- `clinical_derived_client_outdated`: falta `clientRuntimeContractVersion >= 3` (recargar/actualizar clientes antiguos).
- `clinical_derived_field_contract_unsupported`: `fieldContractVersion` incompatible con campos movidos.

## Recuperación ante fallo

- **Fallo solo en información clínica:** usar **Reintentar información clínica** desde la barra o historial (reutiliza el token de pendientes de la misma corrida sin recapturar Ficha Médico/Gestión de Camas).
- **Revisión estructural pendiente:** resolver primero el censo; los episodios ya confirmados se conservan.
- **Conflicto CAS / cambio concurrente:** el lote queda pendiente sin invocar escritura ciega; replantear contra la revisión confirmada de Firestore.
- **Telemetría:** estrictamente sin PHI ni nombres internos; revisar solo conteos agregados (`clinicalDerivedSplitEpisodes`, `clinicalDerivedEmbeddedEpisodes`, `clinicalDerivedDisplacedDocs`, `cacheHits`).
