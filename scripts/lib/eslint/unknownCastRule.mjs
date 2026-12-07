// `x as unknown as T` converts anything into anything, like an explicit `any`. Production source
// reached zero double casts and stays at zero.

/** @returns {import('eslint').Rule.RuleModule} */
export const createUnknownCastRule = () => ({
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      forbidden:
        '«as unknown as» convierte cualquier valor en cualquier tipo sin comprobarlo. Modela el tipo: un solo `as` si TypeScript lo acepta, una guarda de tipo, un tipo estrecho con nombre propio o el tipo que exporta la librería.',
    },
  },
  create(context) {
    const isUnknownCast = node =>
      ['TSAsExpression', 'TSTypeAssertion'].includes(node.type) &&
      node.typeAnnotation.type === 'TSUnknownKeyword';
    const check = node => {
      if (isUnknownCast(node.expression)) {
        context.report({ node, messageId: 'forbidden' });
      }
    };
    return {
      TSAsExpression: check,
      TSTypeAssertion: check,
    };
  },
});

export const unknownCastRule = createUnknownCastRule();

// `x as never` bypasses assignability checks just like `any`. Production source reached zero
// `as never` casts and stays at zero.
export const neverCastRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      forbidden:
        '«as never» evita la comprobación de tipos igual que `any`. Modela el tipo real: usa una guarda de tipo, un tipo estrecho con nombre propio o el tipo que espera el contrato.',
    },
  },
  create(context) {
    const check = node => {
      if (node.typeAnnotation?.type === 'TSNeverKeyword') {
        context.report({ node, messageId: 'forbidden' });
      }
    };
    return {
      TSAsExpression: check,
      TSTypeAssertion: check,
    };
  },
};
