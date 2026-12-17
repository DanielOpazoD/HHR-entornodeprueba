import { createHash } from 'node:crypto';
import path from 'node:path';
import { extensionDirectory, packageRayenExtension } from '@hhr/eloisa-extension/package';
import type { Plugin } from 'vite';

// SHA-256 of the approved GitHub release ZIP. Verify locally, even on offline builds.
const approvedSha256 = '7c1e1e103ccdf3d2da5e9de6b3ca3b519db346dbffb44d8d2f248ea94b6a5f2e';

export function verifyExtensionZip(zip: Uint8Array) {
  if (createHash('sha256').update(zip).digest('hex') !== approvedSha256)
    throw new Error('El ZIP de Eloísa no coincide con la publicación aprobada.');
}

export function extensionDownloadPlugin(): Plugin {
  let artifact: ReturnType<typeof packageRayenExtension> | undefined;
  const getArtifact = () => {
    if (!artifact) {
      const built = packageRayenExtension(path.dirname(extensionDirectory));
      verifyExtensionZip(built.zip);
      artifact = built;
    }
    return artifact;
  };
  return {
    name: 'rayen-extension-download',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith(server.config.base + 'downloads/')) return next();
        const { zip, fileName } = getArtifact();
        if (req.url?.split('?')[0] !== `${server.config.base}${fileName}`) return next();
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(fileName)}"`);
        res.setHeader('Content-Length', zip.length);
        res.end(req.method === 'HEAD' ? undefined : zip);
      });
    },
    generateBundle() {
      const { zip, fileName } = getArtifact();
      this.emitFile({ type: 'asset', fileName, source: zip });
    },
  };
}
