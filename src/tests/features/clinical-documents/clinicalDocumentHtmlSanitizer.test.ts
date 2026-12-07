// @vitest-environment jsdom
/**
 * Tests for the centralized HTML sanitizer.
 *
 * Validates tag whitelist, style filtering, and attribute preservation.
 */

import { describe, it, expect } from 'vitest';
import {
  ALLOWED_TAGS,
  ALLOWED_STYLE_KEYS,
  IMAGE_ALLOWED_STYLE_KEYS,
  sanitizeClinicalDocumentHref,
  sanitizeClinicalDocumentImageSrc,
  sanitizeElementStyle,
  preserveElementAttributes,
} from '@/features/clinical-documents/controllers/clinicalDocumentHtmlSanitizer';
import {
  sanitizeClinicalDocumentHtml,
  sanitizePastedHtml,
} from '@/features/clinical-documents/controllers/clinicalDocumentRichTextController';

describe('ALLOWED_TAGS', () => {
  it('includes formatting tags', () => {
    expect(ALLOWED_TAGS.has('B')).toBe(true);
    expect(ALLOWED_TAGS.has('I')).toBe(true);
    expect(ALLOWED_TAGS.has('U')).toBe(true);
  });

  it('includes structural tags', () => {
    expect(ALLOWED_TAGS.has('P')).toBe(true);
    expect(ALLOWED_TAGS.has('DIV')).toBe(true);
    expect(ALLOWED_TAGS.has('BR')).toBe(true);
  });

  it('includes table tags', () => {
    expect(ALLOWED_TAGS.has('TABLE')).toBe(true);
    expect(ALLOWED_TAGS.has('TR')).toBe(true);
    expect(ALLOWED_TAGS.has('TD')).toBe(true);
    expect(ALLOWED_TAGS.has('TH')).toBe(true);
  });

  it('includes IMG', () => {
    expect(ALLOWED_TAGS.has('IMG')).toBe(true);
  });

  it('excludes script and iframe', () => {
    expect(ALLOWED_TAGS.has('SCRIPT')).toBe(false);
    expect(ALLOWED_TAGS.has('IFRAME')).toBe(false);
  });
});

describe('IMAGE_ALLOWED_STYLE_KEYS', () => {
  it('includes all base style keys', () => {
    for (const key of ALLOWED_STYLE_KEYS) {
      expect(IMAGE_ALLOWED_STYLE_KEYS.has(key)).toBe(true);
    }
  });

  it('includes sizing and alignment styles', () => {
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('width')).toBe(true);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('height')).toBe(true);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('max-width')).toBe(true);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('display')).toBe(true);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('margin-left')).toBe(true);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('margin-right')).toBe(true);
  });

  it('excludes dangerous properties', () => {
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('position')).toBe(false);
    expect(IMAGE_ALLOWED_STYLE_KEYS.has('z-index')).toBe(false);
  });
});

describe('sanitizeElementStyle', () => {
  const createElement = (style: string): HTMLElement => {
    const el = document.createElement('div');
    el.setAttribute('style', style);
    return el;
  };

  it('preserves allowed styles for regular elements', () => {
    const el = createElement('color: red; font-size: 14px; background-color: blue');
    const result = sanitizeElementStyle(el);
    expect(result).toContain('color: red');
    expect(result).toContain('background-color: blue');
    expect(result).not.toContain('font-size');
  });

  it('preserves width/height for IMG elements', () => {
    const el = createElement('width: 300px; height: auto; font-family: Arial');
    const result = sanitizeElementStyle(el, 'IMG');
    expect(result).toContain('width: 300px');
    expect(result).toContain('height: auto');
    expect(result).not.toContain('font-family');
  });

  it('strips width/height for non-IMG elements', () => {
    const el = createElement('width: 300px; color: red');
    const result = sanitizeElementStyle(el, 'DIV');
    expect(result).not.toContain('width');
    expect(result).toContain('color: red');
  });

  it('returns empty string for elements without style', () => {
    const el = document.createElement('div');
    expect(sanitizeElementStyle(el)).toBe('');
  });
});

describe('preserveElementAttributes', () => {
  it('copies src and alt for IMG elements', () => {
    const source = document.createElement('img');
    source.setAttribute('src', 'data:image/png;base64,abc');
    source.setAttribute('alt', 'test');
    const clone = document.createElement('img');

    preserveElementAttributes(source, clone, 'IMG');

    expect(clone.getAttribute('src')).toBe('data:image/png;base64,abc');
    expect(clone.getAttribute('alt')).toBe('test');
  });

  it('copies colspan and rowspan for TD elements', () => {
    const source = document.createElement('td');
    source.setAttribute('colspan', '2');
    source.setAttribute('rowspan', '3');
    const clone = document.createElement('td');

    preserveElementAttributes(source, clone, 'TD');

    expect(clone.getAttribute('colspan')).toBe('2');
    expect(clone.getAttribute('rowspan')).toBe('3');
  });

  it('does nothing for other element types', () => {
    const source = document.createElement('div');
    source.setAttribute('data-custom', 'value');
    const clone = document.createElement('div');

    preserveElementAttributes(source, clone, 'DIV');

    expect(clone.getAttribute('data-custom')).toBeNull();
  });

  it('strips dangerous URI schemes from links and images and enforces rel on _blank links', () => {
    expect(sanitizeClinicalDocumentHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeClinicalDocumentHref('  JaVaScRiPt:\talert(1)')).toBeNull();
    expect(sanitizeClinicalDocumentHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeClinicalDocumentHref('https://hospitalhangaroa.cl/guia')).toBe(
      'https://hospitalhangaroa.cl/guia'
    );
    expect(sanitizeClinicalDocumentImageSrc('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(sanitizeClinicalDocumentImageSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeClinicalDocumentImageSrc('data:image/png;base64,abc')).toBe(
      'data:image/png;base64,abc'
    );

    const xssLink = document.createElement('a');
    xssLink.setAttribute('href', 'javascript:alert(1)');
    xssLink.setAttribute('target', '_blank');
    const xssClone = document.createElement('a');
    preserveElementAttributes(xssLink, xssClone, 'A');
    expect(xssClone.getAttribute('href')).toBeNull();
    expect(xssClone.getAttribute('target')).toBeNull();

    const safeLink = document.createElement('a');
    safeLink.setAttribute('href', 'https://hospitalhangaroa.cl');
    safeLink.setAttribute('target', '_blank');
    const safeClone = document.createElement('a');
    preserveElementAttributes(safeLink, safeClone, 'A');
    expect(safeClone.getAttribute('href')).toBe('https://hospitalhangaroa.cl');
    expect(safeClone.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('drops script and style subtrees completely instead of unwrapping text into clinical prose', () => {
    const raw =
      '<p>Paciente estable</p><style>body{display:none}</style><script>alert(1)</script><a href="javascript:evil()">Enlace</a>';
    const sanitized = sanitizeClinicalDocumentHtml(raw);
    expect(sanitized).toContain('Paciente estable');
    expect(sanitized).not.toContain('display:none');
    expect(sanitized).not.toContain('alert(1)');
    expect(sanitized).not.toContain('javascript:');

    const pasted = sanitizePastedHtml(raw);
    expect(pasted).not.toContain('display:none');
    expect(pasted).not.toContain('alert(1)');
    expect(pasted).not.toContain('javascript:');
  });
});
