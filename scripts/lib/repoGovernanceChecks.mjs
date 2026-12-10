import fs from 'node:fs';
import path from 'node:path';

const parseNodeMajor = value => {
  if (typeof value !== 'string') return null;
  const match = value.match(/(\d{1,2})/);
  return match ? Number(match[1]) : null;
};

export const checkServerlessRuntimeGovernance = (root = process.cwd()) => {
  const readJson = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  const nvmrc = fs.readFileSync(path.join(root, '.nvmrc'), 'utf8').trim();
  const rootEngine = readJson('package.json')?.engines?.node || null;
  const functionsEngine = readJson('functions/package.json')?.engines?.node || null;
  const netlifyToml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  const netlifyNode = netlifyToml.match(/NODE_VERSION\s*=\s*"([^"]+)"/)?.[1]?.trim() || null;

  const issues = [];
  const nvmrcMajor = parseNodeMajor(nvmrc);
  if (
    nvmrcMajor === null ||
    nvmrcMajor !== parseNodeMajor(rootEngine) ||
    nvmrcMajor !== parseNodeMajor(netlifyNode)
  ) {
    issues.push(
      `Root runtime drift: .nvmrc=${nvmrc}, package.json=${rootEngine}, netlify=${netlifyNode}`
    );
  }
  if (!functionsEngine) {
    issues.push('functions/package.json must declare engines.node');
  }

  if (issues.length > 0) {
    return {
      status: 1,
      stdout: '',
      stderr: `[serverless-runtime-governance] Governance gaps found:\n${issues.map(i => `- ${i}`).join('\n')}\n`,
    };
  }
  return {
    status: 0,
    stdout: `[serverless-runtime-governance] OK (root=${nvmrc}, firebase-functions=${functionsEngine})\n`,
    stderr: '',
  };
};
