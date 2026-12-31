// Built-in Antigravity skill for BuddyOS (M4.4).
// Opens a new or existing project folder in Antigravity IDE and writes a redacted
// engineering brief to <projectDir>/.buddyos/ANTIGRAVITY_BRIEF.md.
// Honestly reports promptDelivered: false (brief_file mode) because no verified
// CLI prompt-injection shim is available on this desktop installation.
import os from 'node:os';
import path from 'node:path';
import {
  DEV_STATUS,
  buildSafeLauncherEnv,
  detectExecutable,
  generateEngineeringBrief,
  launchToolProcess,
  prepareDevProject,
  saveProjectBrief,
  validateProjectDir,
} from '../dev-orchestrator.mjs';

export const ANTIGRAVITY_BRIEF_FILE = 'ANTIGRAVITY_BRIEF.md';

export const ANTIGRAVITY_SKILL_META = Object.freeze({
  id: 'antigravity',
  name: 'Antigravity',
  description: 'Open or start a software project in Antigravity IDE with a structured, redacted engineering brief saved to .buddyos/ANTIGRAVITY_BRIEF.md.',
  promptDeliveryMode: 'brief_file',
  briefFile: `.buddyos/${ANTIGRAVITY_BRIEF_FILE}`,
});

export const ANTIGRAVITY_PATH_NAMES = Object.freeze(['agy', 'antigravity']);

/** Candidate install paths for the Antigravity desktop executable. */
export function getAntigravityCandidates({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const list = [];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || '';
    const programFilesX86 = env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'] || '';
    if (localAppData) {
      list.push(path.win32.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'));
      list.push(path.win32.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'));
    }
    if (programFiles) {
      list.push(path.win32.join(programFiles, 'Antigravity', 'Antigravity.exe'));
    }
    if (programFilesX86) {
      list.push(path.win32.join(programFilesX86, 'Antigravity', 'Antigravity.exe'));
    }
  } else if (platform === 'darwin') {
    list.push('/Applications/Antigravity.app/Contents/MacOS/Antigravity');
    if (home) list.push(path.posix.join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Antigravity'));
  } else {
    list.push('/usr/local/bin/antigravity', '/usr/bin/antigravity');
    if (home) list.push(path.posix.join(home, '.local', 'bin', 'antigravity'));
  }
  return [...new Set(list.filter(Boolean))];
}

/** Detect Antigravity via PATH shims (`agy`, `antigravity`) and standard install paths. */
export async function detectAntigravity(opts = {}) {
  const {
    candidates = getAntigravityCandidates(opts),
    pathNames = [...ANTIGRAVITY_PATH_NAMES],
    readVersionFile = true,
    timeoutMs = 3000,
    ...rest
  } = opts;
  return detectExecutable({
    candidates,
    pathNames,
    readVersionFile,
    timeoutMs,
    ...rest,
  });
}

function isDetected(info) {
  return Boolean(info && (info.installed === true || info.found === true) && (info.executable || info.path));
}

function resolveExecutable(info) {
  return info?.executable || info?.path || null;
}

/**
 * Orchestrate an Antigravity engineering session.
 * Never silently switches to another coding tool if Antigravity is missing.
 * Always reports `promptDelivered: false` and `promptDeliveryMode: 'brief_file'`.
 */
export async function orchestrateAntigravity(opts = {}) {
  const {
    objective,
    projectName,
    projectDir,
    baseDir,
    requirements = [],
    constraints = [],
    requireApproval = false,
    approved = false,
    allowRoots,
    dryRun = false,
    launchFn,
    detectFn,
    spawnFn,
    sourceEnv = process.env,
  } = opts;

  const detection = detectFn ? await detectFn() : await detectAntigravity();
  if (!isDetected(detection)) {
    return {
      ok: false,
      tool: ANTIGRAVITY_SKILL_META.id,
      status: DEV_STATUS?.not_installed ?? DEV_STATUS?.NOT_INSTALLED ?? 'not_installed',
      installed: false,
      launched: false,
      promptDelivered: false,
      promptDeliveryMode: 'brief_file',
      fallbackUsed: false,
      executable: null,
      version: null,
      message: 'Antigravity is not installed or could not be found. BuddyOS will not silently switch to another tool.',
    };
  }

  const executable = resolveExecutable(detection);
  const version = detection.version ?? null;

  if (projectDir && Array.isArray(allowRoots) && allowRoots.length > 0) {
    const dirCheck = validateProjectDir(projectDir, { allowRoots });
    if (!dirCheck.ok) {
      return {
        ok: false,
        tool: ANTIGRAVITY_SKILL_META.id,
        status: DEV_STATUS.FAILED,
        installed: true,
        launched: false,
        promptDelivered: false,
        promptDeliveryMode: 'brief_file',
        executable,
        version,
        error: dirCheck.error || 'Project directory is outside allowed roots.',
      };
    }
  }

  const prepared = prepareDevProject({
    name: projectName,
    projectDir,
    baseDir,
    requireApproval,
    approved,
  });

  if (prepared?.code === 'APPROVAL_REQUIRED') {
    return {
      ok: false,
      tool: ANTIGRAVITY_SKILL_META.id,
      status: DEV_STATUS.APPROVAL_REQUIRED,
      installed: true,
      launched: false,
      promptDelivered: false,
      promptDeliveryMode: 'brief_file',
      executable,
      version,
      projectDir: projectDir ?? null,
      message: prepared.error || 'User approval is required before preparing or launching this project in Antigravity.',
    };
  }

  if (prepared?.ok === false) {
    return {
      ok: false,
      tool: ANTIGRAVITY_SKILL_META.id,
      status: DEV_STATUS.FAILED,
      installed: true,
      launched: false,
      promptDelivered: false,
      promptDeliveryMode: 'brief_file',
      executable,
      version,
      error: prepared.error || 'Could not prepare project directory.',
    };
  }

  const targetDir = prepared.projectDir;
  const resolvedName = prepared.projectName || prepared.name || projectName || path.basename(targetDir);
  const isGitRepo = Boolean(prepared.isGitRepo);
  const existingFiles = Array.isArray(prepared.existingFiles) ? prepared.existingFiles : [];

  const briefContent = generateEngineeringBrief({
    tool: ANTIGRAVITY_SKILL_META.id,
    projectName: resolvedName,
    objective: String(objective ?? '').trim(),
    requirements,
    constraints,
    isGitRepo,
    existingFiles,
  });

  const savedBrief = saveProjectBrief(targetDir, ANTIGRAVITY_BRIEF_FILE, briefContent);
  const briefPath = typeof savedBrief === 'string' ? savedBrief : (savedBrief?.path || path.join(targetDir, '.buddyos', ANTIGRAVITY_BRIEF_FILE));

  const statusBriefSaved = DEV_STATUS.LAUNCHED_BRIEF_SAVED;

  if (dryRun) {
    return {
      ok: true,
      tool: ANTIGRAVITY_SKILL_META.id,
      status: statusBriefSaved,
      installed: true,
      dryRun: true,
      launched: false,
      promptDelivered: false,
      promptDeliveryMode: 'brief_file',
      executable,
      version,
      projectDir: targetDir,
      projectName: resolvedName,
      isGitRepo,
      createdProject: Boolean(prepared.created),
      briefPath,
      pid: null,
      message: `Dry run: saved redacted engineering brief to ${briefPath} without launching Antigravity. Open the project in Antigravity and reference .buddyos/${ANTIGRAVITY_BRIEF_FILE} (IDE chat prompt was not injected).`,
    };
  }

  const safeEnv = buildSafeLauncherEnv(sourceEnv);
  const launchOpts = {
    executable,
    args: [targetDir],
    cwd: targetDir,
    env: safeEnv,
    detached: true,
    shell: false,
    spawnFn,
  };

  const launchResult = launchFn ? await launchFn(launchOpts) : await launchToolProcess(launchOpts);

  if (launchResult?.ok === false) {
    return {
      ok: false,
      tool: ANTIGRAVITY_SKILL_META.id,
      status: DEV_STATUS?.failed ?? DEV_STATUS?.FAILED ?? 'failed',
      installed: true,
      launched: false,
      promptDelivered: false,
      promptDeliveryMode: 'brief_file',
      executable,
      version,
      projectDir: targetDir,
      projectName: resolvedName,
      isGitRepo,
      briefPath,
      error: launchResult.error || launchResult.message || 'Failed to launch Antigravity.',
    };
  }

  return {
    ok: true,
    tool: ANTIGRAVITY_SKILL_META.id,
    status: statusBriefSaved,
    installed: true,
    dryRun: false,
    launched: true,
    promptDelivered: false,
    promptDeliveryMode: 'brief_file',
    executable,
    version,
    projectDir: targetDir,
    projectName: resolvedName,
    isGitRepo,
    createdProject: Boolean(prepared.created),
    briefPath,
    pid: launchResult?.pid ?? null,
    message: `Opened ${targetDir} in Antigravity and saved the redacted engineering brief to .buddyos/${ANTIGRAVITY_BRIEF_FILE}. The prompt was NOT injected directly into Antigravity chat (delivery mode: brief_file).`,
  };
}
