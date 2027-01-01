const { createSantiagoHttpFunction } = require('./http/santiagoHttpBoundary');
const { createEloisaExtensionPolicyHandler } = require('./extension/eloisaExtensionPolicyFunction');
const { createLoginAppearanceHandler } = require('./loginAppearance/publicAppearance');

// Keep the existing regional endpoint and its default response for installed
// extensions. The only other public resource is the active login appearance.
const createPublicSettingsHandler = ({ getFirestore }) => {
  const extension = createEloisaExtensionPolicyHandler({ getFirestore });
  const login = createLoginAppearanceHandler(getFirestore);
  return (req, res) => (req.query?.surface === 'login' ? login(req, res) : extension(req, res));
};

const createPublicSettingsFunction = deps =>
  createSantiagoHttpFunction(createPublicSettingsHandler(deps), {
    options: { timeoutSeconds: 15, memory: '256MiB', maxInstances: 10 },
    fallbackError: 'No se pudo consultar la configuración pública.',
  });

module.exports = { createPublicSettingsHandler, createPublicSettingsFunction };
