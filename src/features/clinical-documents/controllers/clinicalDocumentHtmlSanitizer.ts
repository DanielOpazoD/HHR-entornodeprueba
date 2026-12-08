/**
 * Clinical Document HTML Sanitizer
 *
 * Centralized HTML tag and style whitelists used across all sanitization
 * functions (storage normalization, paste handling, PDF export).
 *
 * Single source of truth for allowed tags — eliminates duplication
 * between RICH_TEXT_TAGS and PASTE_ALLOWED_TAGS.
 */

// ---------------------------------------------------------------------------
// Allowed HTML tags
// ---------------------------------------------------------------------------

/** Tags preserved during HTML sanitization (both storage and paste). */
export const ALLOWED_TAGS = new Set([
  // Inline formatting
  'B',
  'STRONG',
  'I',
  'EM',
  'U',
  'SPAN',
  // Block structure
  'P',
  'DIV',
  'BR',
  'BLOCKQUOTE',
  // Lists
  'UL',
  'OL',
  'LI',
  // Tables
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TD',
  'TH',
  'CAPTION',
  // Media
  'IMG',
  // Links
  'A',
]);

/**
 * Tags whose entire subtree must be discarded (never unwrapped as text) so
 * pasted `<style>`, `<script>`, or embedded markup never leaks into clinical prose.
 */
export const DROP_CONTENT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'MATH',
  'TITLE',
  'TEXTAREA',
]);

const CONTROL_AND_SPACE_RE = /[\u0000-\u0020\u007f]+/g;
const SAFE_HREF_PROTOCOL_RE = /^(?:https?|mailto|tel):/i;
const SAFE_RELATIVE_URL_RE = /^(?:\/(?!\/)|\.\/|\.\.\/|#)/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i;
const UNSAFE_CSS_VALUE_RE = /(?:url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:)/i;

/** Allows only safe navigation schemes or relative paths; blocks `javascript:`, `data:`, etc. */
export const sanitizeClinicalDocumentHref = (rawHref: string | null): string | null => {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(CONTROL_AND_SPACE_RE, '');
  if (!compact) return null;
  if (SAFE_RELATIVE_URL_RE.test(trimmed)) return trimmed;
  if (SAFE_HREF_PROTOCOL_RE.test(compact)) return trimmed;
  return null;
};

/** Allows safe raster data URLs, blob URLs, root-relative paths, or HTTPS image URLs (blocks SVG/JS). */
export const sanitizeClinicalDocumentImageSrc = (rawSrc: string | null): string | null => {
  if (!rawSrc) return null;
  const trimmed = rawSrc.trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(CONTROL_AND_SPACE_RE, '');
  if (!compact) return null;
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  if (/^blob:https?:/i.test(compact) || /^https:/i.test(compact)) return trimmed;
  if (/^\/(?!\/)/.test(trimmed)) return trimmed;
  return null;
};

// ---------------------------------------------------------------------------
// Allowed CSS style properties
// ---------------------------------------------------------------------------

/** Style properties allowed on all elements. */
export const ALLOWED_STYLE_KEYS = new Set(['color', 'background-color']);

/** Block-level indentation styles preserved for rich-text paragraphs. */
export const BLOCK_ALLOWED_STYLE_KEYS = new Set([...ALLOWED_STYLE_KEYS, 'margin-left']);

/**
 * Extended style properties allowed specifically on IMG elements.
 * Supports inline resize and alignment applied by the image editor.
 */
export const IMAGE_ALLOWED_STYLE_KEYS = new Set([
  ...ALLOWED_STYLE_KEYS,
  'width',
  'height',
  'max-width',
  'display',
  'margin-left',
  'margin-right',
  'float',
  'object-fit',
]);

/**
 * Extended style properties allowed on A (anchor) elements.
 * Supports inline link styling (color, underline).
 */
export const LINK_ALLOWED_STYLE_KEYS = new Set([...ALLOWED_STYLE_KEYS, 'text-decoration']);

// ---------------------------------------------------------------------------
// Style sanitization
// ---------------------------------------------------------------------------

/**
 * Filters an element's inline style to only allowed properties.
 * IMG elements get an extended set that supports resize/alignment.
 *
 * @param element - The HTML element to read styles from
 * @param tagName - Uppercase tag name (used to select the style whitelist)
 * @param options - Optional flags. `forPaste` strips highlight-style background
 *   colors so external sources (e.g. Word, web pages) cannot inject coloured
 *   highlights into the document.
 * @returns Sanitized style string, or empty string if none allowed
 */
export const sanitizeElementStyle = (
  element: HTMLElement,
  tagName?: string,
  options: { forPaste?: boolean } = {}
): string => {
  const rawStyle = element.getAttribute('style');
  if (!rawStyle) {
    return '';
  }

  const baseAllowedKeys =
    tagName === 'IMG'
      ? IMAGE_ALLOWED_STYLE_KEYS
      : tagName === 'A'
        ? LINK_ALLOWED_STYLE_KEYS
        : tagName === 'DIV' || tagName === 'P' || tagName === 'BLOCKQUOTE'
          ? BLOCK_ALLOWED_STYLE_KEYS
          : ALLOWED_STYLE_KEYS;

  const allowedKeys = options.forPaste
    ? new Set([...baseAllowedKeys].filter(key => key !== 'background-color'))
    : baseAllowedKeys;

  return rawStyle
    .split(';')
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => {
      const separatorIndex = entry.indexOf(':');
      if (separatorIndex === -1) return null;
      const property = entry.slice(0, separatorIndex).trim().toLowerCase();
      const value = entry.slice(separatorIndex + 1).trim();
      if (!allowedKeys.has(property) || !value || UNSAFE_CSS_VALUE_RE.test(value)) return null;
      return `${property}: ${value}`;
    })
    .filter(Boolean)
    .join('; ');
};

// ---------------------------------------------------------------------------
// Element attribute preservation
// ---------------------------------------------------------------------------

/**
 * Copies essential attributes from a source element to a sanitized clone.
 * Preserves src/alt for images and colspan/rowspan for table cells.
 */
export const preserveElementAttributes = (
  source: HTMLElement,
  clone: HTMLElement,
  tagName: string
): void => {
  if (tagName === 'IMG') {
    const safeSrc = sanitizeClinicalDocumentImageSrc(source.getAttribute('src'));
    const alt = source.getAttribute('alt');
    const attachmentId = source.getAttribute('data-clinical-attachment-id');
    const storagePath = source.getAttribute('data-clinical-document-storage-path');
    // Ephemeral `blob:` URLs backing a Storage-persisted attachment are rehydrated on load via getBlob.
    if (safeSrc && !(storagePath && /^blob:/i.test(safeSrc))) {
      clone.setAttribute('src', safeSrc);
    }
    if (alt) clone.setAttribute('alt', alt);
    if (attachmentId) clone.setAttribute('data-clinical-attachment-id', attachmentId);
    if (storagePath) clone.setAttribute('data-clinical-document-storage-path', storagePath);
  }
  if (tagName === 'TD' || tagName === 'TH') {
    const colspan = source.getAttribute('colspan');
    const rowspan = source.getAttribute('rowspan');
    if (colspan) clone.setAttribute('colspan', colspan);
    if (rowspan) clone.setAttribute('rowspan', rowspan);
  }
  if (tagName === 'A') {
    const safeHref = sanitizeClinicalDocumentHref(source.getAttribute('href'));
    const target = source.getAttribute('target')?.trim().toLowerCase();
    if (safeHref) {
      clone.setAttribute('href', safeHref);
      if (target === '_blank') {
        clone.setAttribute('target', '_blank');
        clone.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }
};
