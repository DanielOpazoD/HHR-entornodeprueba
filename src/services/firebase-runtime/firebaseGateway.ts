export const usesFirebaseGateway = () =>
  import.meta.env.VITE_HHR_GATEWAY === 'true' && !import.meta.env.DEV;

export function firebaseGateway(
  projectId: string | undefined,
  service: 'functions' | 'firestore' | 'storage'
) {
  if (!usesFirebaseGateway()) return undefined;
  if (projectId !== 'hhr-pruebas' || location.protocol !== 'https:') {
    throw new Error('Pasarela de pruebas no disponible');
  }
  return location.origin + '/api/hhr-firebase/' + service;
}
