import type { Plugin } from 'vite';

const COLOR_MIX_SUPPORTS_MARKER = '@supports (color:color-mix(in lab,red,red)){';
const SIMPLE_SINGLE_DECL_RULE = /^([^{}]+)\{([a-z-]+):[^{}]+\}$/;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tailwind CSS v4 emits a solid-color fallback followed by
 * `@supports (color:color-mix(in lab,red,red)){...}` unconditionally, even when
 * `build.cssTarget` already requires native `color-mix(in oklab, ...)` support
 * (Chrome 114+, Edge 114+, Firefox 115+, Safari 16.4+).
 *
 * Unwrapping those blocks and dropping the immediately preceding identical
 * selector+property fallback rule cuts ~25 KiB raw from render-blocking CSS
 * with zero visual change across all supported browsers.
 */
export const stripRedundantColorMixSupports = (css: string): string => {
  if (!css.includes(COLOR_MIX_SUPPORTS_MARKER)) {
    return css;
  }

  let output = '';
  let cursor = 0;

  while (cursor < css.length) {
    const markerIndex = css.indexOf(COLOR_MIX_SUPPORTS_MARKER, cursor);
    if (markerIndex === -1) {
      output += css.slice(cursor);
      break;
    }

    output += css.slice(cursor, markerIndex);
    const bodyStart = markerIndex + COLOR_MIX_SUPPORTS_MARKER.length;
    let depth = 1;
    let bodyEnd = bodyStart;

    while (bodyEnd < css.length && depth > 0) {
      const ch = css[bodyEnd];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      bodyEnd += 1;
    }

    if (depth !== 0) {
      output += css.slice(markerIndex);
      break;
    }

    const inner = css.slice(bodyStart, bodyEnd - 1);
    const singleRuleMatch = SIMPLE_SINGLE_DECL_RULE.exec(inner);
    if (singleRuleMatch) {
      const [, selector, property] = singleRuleMatch;
      const precedingFallbackPattern = new RegExp(
        `${escapeRegExp(selector)}\\{${property}:[^{}]+\\}$`
      );
      if (precedingFallbackPattern.test(output)) {
        output = output.replace(precedingFallbackPattern, '');
      }
    }

    output += inner;
    cursor = bodyEnd;
  }

  return output;
};

export function stripRedundantColorMixSupportsPlugin(): Plugin {
  return {
    name: 'strip-redundant-color-mix-supports',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (
          item.type === 'asset' &&
          item.fileName.endsWith('.css') &&
          typeof item.source === 'string'
        ) {
          item.source = stripRedundantColorMixSupports(item.source);
        }
      }
    },
  };
}
