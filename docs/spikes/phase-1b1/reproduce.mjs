// Metadata-only dependency experiments. Never installs or executes a Privy graph.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = mkdtempSync(join(tmpdir(), 'debro-privy-remediation-'));
const base = {
  name: 'debro-privy-remediation', version: '0.0.0', private: true, type: 'module',
  dependencies: { next: '16.4.6', react: '19.3.0', 'react-dom': '19.3.0',
    '@privy-io/react-auth': '3.52.1', '@privy-io/node': '0.42.0' },
  devDependencies: { typescript: '5.9.3', '@types/node': '26.6.6', '@types/react': '19.3.0', '@types/react-dom': '19.3.0' },
};
function run(cwd, label, args) {
  const result = spawnSync('npm', args, { cwd, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, npm_config_update_notifier: 'false' } });
  writeFileSync(join(cwd, `${label}.log`), (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.error) throw result.error;
  return result.status;
}
const results = [];
for (const [name, additions, preferDedupe] of [
  ['baseline', {}, false], ['latest', {}, false],
  ['kit5', { '@solana/kit': '5.5.1' }, false],
  ['kit5-programs', { '@solana/kit': '5.5.1', '@solana-program/memo': '0.10.0',
    '@solana-program/system': '0.10.0', '@solana-program/token': '0.9.0' }, false],
  ['kit5-dedupe', { '@solana/kit': '5.5.1' }, true],
  // A normal direct dependency, not an override of consumers requiring Zod 3.
  ['kit5-zod4', { '@solana/kit': '5.5.1', zod: '4.6.7' }, false],
]) {
  const dir = join(root, name);
  mkdirSync(dir);
  const manifest = structuredClone(base);
  if (name === 'baseline') manifest.dependencies['@privy-io/react-auth'] = '3.52.0';
  Object.assign(manifest.dependencies, additions);
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  const resolution = run(dir, 'resolve', ['install', '--package-lock-only', '--ignore-scripts', '--strict-peer-deps',
    ...(preferDedupe ? ['--prefer-dedupe'] : [])]);
  const result = { name, resolution };
  if (resolution === 0) {
    result.peerTree = run(dir, 'peers', ['ls', '--all', '--package-lock-only']);
    result.auditExit = run(dir, 'audit', ['audit', '--json', '--audit-level=high']);
    const audit = JSON.parse(readFileSync(join(dir, 'audit.log'), 'utf8'));
    result.vulnerabilities = audit.metadata.vulnerabilities;
    result.ciPlan = run(dir, 'ci-plan', ['ci', '--dry-run', '--strict-peer-deps', '--ignore-scripts']);
  }
  if (existsSync(join(dir, 'node_modules'))) throw new Error('Experiment unexpectedly created node_modules');
  results.push(result);
  console.log(JSON.stringify(result));
}
writeFileSync(join(root, 'results.json'), JSON.stringify(results, null, 2) + '\n');
console.log(`Evidence directory: ${root}`);
