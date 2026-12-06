# Reminders Feature

## Proposito

Modulo de avisos internos publicado por jefatura/admin para usuarios clinicos.

## Estructura

- `src/features/reminders/domain`
  - validacion, visibilidad, labels y formatters (`reminderPresentation.ts`, `reminderUiOptions.ts`, `reminderVisibility.ts`, `reminderValidation.ts`)
- `src/features/reminders/application`
  - casos de uso del centro y administracion de avisos
- `src/features/reminders/services`
  - Firestore, receipts, imagenes y politicas de error
- `src/features/reminders/context`
  - `ReminderCenterContext` (cargado de forma diferida desde `AuthenticatedAppShell` via `provider.ts`)
- `src/features/reminders/components`
  - centro de avisos transversal (`ReminderBadge`, `ReminderCard`, `ReminderModal`) y UI admin (`admin/`)
- Entrypoints publicos: `public.ts` (`ReminderAdminView`), `badge.ts`, `modal.ts`, `provider.ts`

## Firestore

- Recordatorio:
  - `hospitals/{hospitalId}/reminders/{reminderId}`
- Lecturas:
  - `hospitals/{hospitalId}/reminders/{reminderId}/readReceipts/{receiptId}`

## Contrato de lectura

- Un receipt representa lectura por:
  - usuario
  - fecha
  - turno
- `receiptId`:
  - `userId__dateKey__shift`
- `Visto` en `day` no oculta el aviso en `night`.
- `Visto` hoy no oculta el aviso manana.
- Si falla persistir el receipt, el aviso debe seguir visible.

## Permisos

- reminders:
  - `read`: usuarios clinicos con acceso valido
  - `create/update/delete`: admin
- readReceipts:
  - `create/update`: usuario dueno
  - `read` propio: usuario dueno
  - `read` agregado: admin
- imagenes:
  - admin con custom claim vigente

## Conexion y sincronizacion

- El punto del menu de usuario indica conectividad Firebase.
- `SyncStatusIndicator` solo debe mostrar actividad real de guardado o error.
- No reintroducir pills persistentes de "Conectado" en navbar.

## UI actual

- Acceso unico desde navbar:
  - campana + contador
- Modal:
  - chips pequenos en header
  - foco principal en la nota
  - accion `Visto` discreta por tarjeta

## Lenguaje visual

- `Bell + contador`: entrypoint del centro de avisos
- chip `Informativo`: tipo del aviso destacado
- chip `Prioridad X`: severidad legible, nunca solo `Alta/Baja`
- el cuerpo de la tarjeta debe priorizar titulo, mensaje y vigencia sobre estados auxiliares

## Politica de crecimiento

- Si se agregan destinatarios por unidad, recurrencias o confirmaciones clinicas, crear casos de uso en `src/features/reminders/application` antes de seguir cargando hooks/UI.
- No duplicar queries de Firestore fuera de `src/features/reminders/services`.
- Cualquier cambio de permisos debe reflejarse en `firestore.rules`, `storage.rules` y en este README.

## Legacy

- Los receipts sin `dateKey` se consideran `Legacy` solo para lectura administrativa.
- No crear nuevos receipts sin `dateKey`.
- Si en el futuro se migra historico, retirar ese fallback de presentacion y de rules tests.

## Reglas a no romper

- No volver a modelar lectura solo por `userId`.
- No mezclar conexion con sincronizacion.
- No duplicar formateo de fechas/prioridad fuera de `src/features/reminders/domain/reminderPresentation.ts`.
