import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stripRedundantColorMixSupports } from '../config/stripRedundantColorMixSupportsPlugin.ts';

describe('stripRedundantColorMixSupports', () => {
  it('unwraps color-mix @supports and drops identical preceding fallback rules', () => {
    const input =
      '.bg-red-500\\/20{background-color:#ef444433}' +
      '@supports (color:color-mix(in lab,red,red)){.bg-red-500\\/20{background-color:color-mix(in oklab,var(--color-red-500) 20%,transparent)}}' +
      '.other{color:blue}';

    const output = stripRedundantColorMixSupports(input);

    assert.equal(
      output,
      '.bg-red-500\\/20{background-color:color-mix(in oklab,var(--color-red-500) 20%,transparent)}.other{color:blue}'
    );
  });

  it('preserves unrelated preceding rules when selector or property differs', () => {
    const input =
      '.foo{color:red}@supports (color:color-mix(in lab,red,red)){.bar{background-color:color-mix(in oklab,red 50%,transparent)}}';

    const output = stripRedundantColorMixSupports(input);

    assert.equal(
      output,
      '.foo{color:red}.bar{background-color:color-mix(in oklab,red 50%,transparent)}'
    );
  });

  it('handles nested @supports wrappers without breaking braces', () => {
    const input =
      '@supports (contain-intrinsic-size:1px){::placeholder{color:currentColor}' +
      '@supports (color:color-mix(in lab,red,red)){::placeholder{color:color-mix(in oklab,currentcolor 50%,transparent)}}}';

    const output = stripRedundantColorMixSupports(input);

    assert.equal(
      output,
      '@supports (contain-intrinsic-size:1px){::placeholder{color:color-mix(in oklab,currentcolor 50%,transparent)}}'
    );
  });
});
