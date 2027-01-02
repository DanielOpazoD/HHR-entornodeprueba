export const MAX_CENSUS_EMAIL_RECIPIENTS = 25;
const CENSUS_EMAIL_ADDRESS_REGEX = /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/;

export interface GlobalEmailRecipientList {
  id: string;
  name: string;
  description: string | null;
  recipients: string[];
  scope: 'global';
  updatedAt: string;
  updatedByUid: string | null;
  updatedByEmail: string | null;
}

export const normalizeEmail = (value: string): string => value.trim().toLowerCase();

export const isValidEmail = (value: string): boolean =>
  value.length <= 254 && CENSUS_EMAIL_ADDRESS_REGEX.test(value);
