const { ACCESS, POLICY, hasCurrentAccountSession, protectedRole } = require('./accountPolicy');

/**
 * @param {import('./accountPolicy').AccountAccessDoc | JsonRecord | null | undefined} account
 * @param {import('./accountPolicy').AccountCallableContext | null | undefined} context
 * @param {number} [now]
 * @returns {string}
 */
const resolveCurrentIndividualAccountRole = (account, context, now = Date.now()) =>
  hasCurrentAccountSession(account, context, now) ? account.role : 'unauthorized';

/**
 * @param {import('./accountPolicy').AccountCallableContext | null | undefined} context
 * @returns {boolean}
 */
const isIndividualAccountCaller = context =>
  Boolean(
    context?.auth?.uid &&
    (context.auth.uid.startsWith('hhrn_') ||
      context.auth.token?.hhrAccountVersion !== undefined ||
      context.auth.token?.firebase?.sign_in_provider === 'password')
  );

// null means the legacy policy applies; unauthorized is a definitive denial.
/**
 * @param {import('./accountPolicy').AccountFirestore | FirestoreDatabaseLike} firestore
 * @param {import('./accountPolicy').AccountCallableContext | null | undefined} context
 * @returns {Promise<string | null>}
 */
const resolveIndividualAccountRole = async (firestore, context) => {
  if (!context?.auth?.uid) return null;
  if (isIndividualAccountCaller(context)) {
    const account = await firestore.collection(ACCESS).doc(context.auth.uid).get();
    return account.exists
      ? resolveCurrentIndividualAccountRole(account.data(), context)
      : 'unauthorized';
  }
  const [account, policy] = await Promise.all([
    firestore.collection(ACCESS).doc(context.auth.uid).get(),
    firestore.doc(POLICY).get(),
  ]);
  if (account.exists) {
    return resolveCurrentIndividualAccountRole(account.data(), context);
  }
  return policy.data()?.enabled ? protectedRole(policy.data(), context) || 'unauthorized' : null;
};

module.exports = {
  isIndividualAccountCaller,
  resolveIndividualAccountRole,
  resolveCurrentIndividualAccountRole,
};
