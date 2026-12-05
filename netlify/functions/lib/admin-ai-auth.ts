import { authorizeRoleRequest, extractBearerToken } from './firebase-auth';

export const authorizeAdminAIRequest = async (
  authorizationHeader: string | undefined,
  allowedRoles: ReadonlySet<string>
): Promise<void> => {
  extractBearerToken(authorizationHeader);
  await authorizeRoleRequest(authorizationHeader, allowedRoles, { bypassRoleCache: true });
};
