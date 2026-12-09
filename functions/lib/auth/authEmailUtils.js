/**
 * @param {unknown} value
 * @returns {string}
 */
const normalizeEmail = value => {
  if (typeof value !== 'string') return '';
  return value.toLowerCase().trim();
};

/**
 * @param {CallableContextLike | undefined} context
 * @param {ResolveRoleForEmailFn} resolveRoleForEmail
 * @returns {Promise<string | null | undefined>}
 */
const resolveCallerRole = async (context, resolveRoleForEmail) => {
  const email = normalizeEmail(context?.auth?.token?.email);
  if (!email) return 'unauthorized';
  return resolveRoleForEmail(email, context);
};

module.exports = {
  normalizeEmail,
  resolveCallerRole,
};
