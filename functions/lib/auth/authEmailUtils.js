const normalizeEmail = value => {
  if (typeof value !== 'string') return '';
  return value.toLowerCase().trim();
};

const resolveCallerRole = async (context, resolveRoleForEmail) => {
  const email = normalizeEmail(context?.auth?.token?.email);
  if (!email) return 'unauthorized';
  return resolveRoleForEmail(email, context);
};

module.exports = {
  normalizeEmail,
  resolveCallerRole,
};
