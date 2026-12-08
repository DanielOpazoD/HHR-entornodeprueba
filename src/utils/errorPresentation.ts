const TECHNICAL_ERROR_PATTERN =
  /^(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|AbortError|NetworkError|DOMException|FirebaseError)\b|^Error:|\b(?:Failed to fetch|Load failed|NetworkError when attempting|Network request failed|Missing or insufficient permissions|client is offline|exceeds the maximum allowed size|ERR_[A-Z0-9_]+|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|storage\/|auth\/|firestore\/|functions\/|permission-denied|unauthenticated|Cannot read properties of|is not a function|is not defined|Unexpected token|JSON\.parse|\[object Object\])/i;

const GRPC_STATUS_CODE_PATTERN = /\b(?:PERMISSION_DENIED|UNAVAILABLE|DEADLINE_EXCEEDED)\b/;

/**
 * Returns a clinician-safe Spanish error message for UI alerts and toasts.
 * Preserves intentional domain messages while replacing raw browser, network
 * or SDK error strings with the provided contextual fallback.
 */
export const resolveClinicalErrorMessage = (error: unknown, fallback: string): string => {
  const raw =
    error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : '';
  if (
    !raw ||
    raw.includes('\n    at ') ||
    TECHNICAL_ERROR_PATTERN.test(raw) ||
    GRPC_STATUS_CODE_PATTERN.test(raw)
  ) {
    return fallback;
  }
  return raw;
};
