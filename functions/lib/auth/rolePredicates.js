const ADMIN_ONLY_ROLES = new Set(['admin']);
const ADMIN_OR_HOSPITAL_NURSE_ROLES = new Set(['admin', 'nurse_hospital']);

const CLINICAL_STAFF_ROLES = new Set([
  'admin',
  'nurse_hospital',
  'doctor_urgency',
  'doctor_specialist',
]);

const DAILY_RECORD_WRITE_ROLES = new Set([
  'admin',
  'nurse_hospital',
  'doctor_urgency',
  'doctor_specialist',
  'editor',
]);

const CLINICAL_DOCUMENT_PDF_RENDER_ROLES = new Set([
  'admin',
  'nurse_hospital',
  'doctor_urgency',
  'doctor_specialist',
  'editor',
]);

// Aligned with roleAccessMatrix MMRAD read roles; the parity test keeps them equal.
const MMRAD_ALLOWED_ROLES = new Set([
  'admin',
  'nurse_hospital',
  'doctor_urgency',
  'doctor_specialist',
  'editor',
  'viewer',
]);

// Aligned with storage.rules canReadPrescriptions() for /prescriptions/* objects.
const PRESCRIPTION_STORAGE_READ_ROLES = new Set([
  'admin',
  'nurse_hospital',
  'doctor_urgency',
  'doctor_specialist',
  'editor',
  'viewer',
]);

/**
 * @param {unknown} role
 * @returns {role is 'admin'}
 */
const isAdminRole = role => role === 'admin';

/**
 * @param {unknown} role
 * @returns {role is 'nurse_hospital'}
 */
const isHospitalNurseRole = role => role === 'nurse_hospital';

/**
 * @param {unknown} role
 * @returns {role is 'admin' | 'nurse_hospital'}
 */
const isAdminOrHospitalNurseRole = role =>
  typeof role === 'string' && ADMIN_OR_HOSPITAL_NURSE_ROLES.has(role);

/**
 * @param {unknown} role
 * @returns {role is 'admin' | 'nurse_hospital' | 'doctor_urgency' | 'doctor_specialist'}
 */
const isClinicalStaffRole = role => typeof role === 'string' && CLINICAL_STAFF_ROLES.has(role);

/**
 * @param {unknown} role
 * @returns {role is 'admin' | 'nurse_hospital' | 'doctor_urgency' | 'doctor_specialist' | 'editor'}
 */
const canWriteDailyRecordRole = role =>
  typeof role === 'string' && DAILY_RECORD_WRITE_ROLES.has(role);

/**
 * @param {unknown} role
 * @returns {role is 'admin' | 'nurse_hospital' | 'doctor_urgency' | 'doctor_specialist' | 'editor'}
 */
const canRenderClinicalDocumentPdfRole = role =>
  typeof role === 'string' && CLINICAL_DOCUMENT_PDF_RENDER_ROLES.has(role);

/**
 * @param {unknown} role
 * @returns {role is 'admin' | 'nurse_hospital' | 'doctor_urgency' | 'doctor_specialist' | 'editor' | 'viewer'}
 */
const canAccessMmradRole = role => typeof role === 'string' && MMRAD_ALLOWED_ROLES.has(role);

module.exports = {
  ADMIN_ONLY_ROLES,
  ADMIN_OR_HOSPITAL_NURSE_ROLES,
  CLINICAL_DOCUMENT_PDF_RENDER_ROLES,
  MMRAD_ALLOWED_ROLES,
  PRESCRIPTION_STORAGE_READ_ROLES,
  canAccessMmradRole,
  canRenderClinicalDocumentPdfRole,
  canWriteDailyRecordRole,
  isAdminOrHospitalNurseRole,
  isAdminRole,
  isClinicalStaffRole,
  isHospitalNurseRole,
};
