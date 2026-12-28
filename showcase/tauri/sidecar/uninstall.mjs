// BuddyOS safe uninstallation planner (zero destructive actions without explicit confirmation).
import path from 'node:path';

function isBuddyOsOwnedPath(target, homeDir) {
  if (!target || !homeDir) return false;
  const normT = path.resolve(target).toLowerCase();
  const normH = path.resolve(homeDir).toLowerCase();
  if (!normT.startsWith(normH + path.sep)) return false;
  const base = path.basename(normT);
  const rel = path.relative(normH, normT).toLowerCase();
  return rel.startsWith('buddyos') || rel.includes(`${path.sep}buddyos`) || base.includes('buddyos');
}

/**
 * Generates an auditable, idempotent uninstall plan.
 * NEVER touches paths outside BuddyOS-owned directories.
 */
export function planUninstall({
  mode = 'keep-data',
  confirmed = false,
  homeDir,
  installDir,
  dataDir,
  shortcuts = [],
  registryKeys = [],
} = {}) {
  if (mode !== 'keep-data' && mode !== 'purge-data') {
    throw new Error(`Invalid uninstall mode '${mode}'. Expected 'keep-data' or 'purge-data'.`);
  }
  const appTargets = [];
  const dataTargets = [];
  const rejected = [];

  if (installDir) {
    if (isBuddyOsOwnedPath(installDir, homeDir)) appTargets.push(path.resolve(installDir));
    else rejected.push({ path: installDir, reason: 'not_buddyos_owned' });
  }
  if (dataDir) {
    if (isBuddyOsOwnedPath(dataDir, homeDir)) dataTargets.push(path.resolve(dataDir));
    else rejected.push({ path: dataDir, reason: 'not_buddyos_owned' });
  }

  const removePaths = mode === 'purge-data' ? [...appTargets, ...dataTargets] : [...appTargets];
  const preservedPaths = mode === 'keep-data' ? [...dataTargets] : [];
  const blocked = mode === 'purge-data' && !confirmed;

  return {
    mode,
    blocked,
    reason: blocked ? 'Explicit confirmation (--yes) is required before purging BuddyOS user data.' : null,
    stopProcesses: ['buddyos.exe', 'buddyos-voice.exe', 'buddyos-hands.exe', 'buddyos-node.exe'],
    removePaths,
    preservedPaths,
    shortcuts: shortcuts.filter((s) => /buddyos/i.test(s)),
    registryKeys: registryKeys.filter((k) => /buddyos|com\.buddyos\.desktop/i.test(k)),
    rejected,
    idempotent: true,
  };
}
