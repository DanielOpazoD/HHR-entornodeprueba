import {
  CensusEmailRequestPayloadSchema,
  type CensusEmailSendPayload,
} from '@/shared/contracts/censusEmail';

// Explicitly allow only email fields, even when a caller passes a larger object.
export const buildCensusEmailRequestBody = (input: CensusEmailSendPayload): string =>
  JSON.stringify(
    CensusEmailRequestPayloadSchema.parse({
      date: input.date,
      recipients: input.recipients,
      nursesSignature: input.nursesSignature,
      body: input.body,
    })
  );
