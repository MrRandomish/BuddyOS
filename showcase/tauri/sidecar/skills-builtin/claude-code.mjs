// Built-in BuddyOS skill for delegating software engineering tasks to the local Claude Code CLI.
// Never silently switches to Antigravity or another coding agent when Claude Code is absent.
// Never interpolates user input into a shell string and never passes API keys as CLI arguments.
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
import { redactText } from '../runtime/redact.mjs';

export const CLAUDE_CODE_BRIEF_REL = '.buddyos/CLAUDE_CODE_BRIEF.md';
export const CLAUDE_CODE_BRIEF_NAME = 'CLAUDE_CODE_BRIEF.md';

export const CLAUDE_CODE_SKILL_META = Object.freeze({
  id: 'claude-code',
  name: 'Claude Code',
  description:
    'Delegate coding, debugging, refactoring, and test-fixing tasks to the local Claude Code CLI without switching tools silently.',
});

const NUL = String.fromCharCode(0);

function assertNoNul(value, label) {
  if (typeof value === 'string' && value.includes(NUL)) {
    throw new Error(`Invalid ${label}: contains NUL byte.`);
  }
}

function defaultCandidates({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(home, '.local', 'bin', 'claude.exe'),
      path.join(appData, 'npm', 'claude.cmd'),
      path.join(localAppData, 'Programs', 'claude', 'claude.exe'),
      path.join(localAppData, 'Anthropic', 'Claude Code', 'claude.exe'),
    ];
  }
  return [
    path.join(home, '.local', 'bin', 'claude'),
    '/usr/local/bin/claude',
    '/opt/homebrew/bin/claude',
  ];
}

/**
 * Detect a local Claude Code CLI installation without spending API tokens.
 * Probes PATH (`claude`) and standard per-platform install paths with `--version`.
 */
export async function detectClaudeCode(opts = {}) {
  const {
    candidates = defaultCandidates(opts),
    pathNames = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude'],
    versionArgs = ['--version'],
    timeoutMs = 5000,
    ...rest
  } = opts;
  return detectExecutable({
    candidates,
    pathNames,
    versionArgs,
    timeoutMs,
    ...rest,
  });
}

/**
 * Build a safe argv array for the verified Claude Code CLI flags.
 * - Uses `-p` for non-interactive print mode.
 * - Uses `--allowedTools <comma-separated>` so variadic parsing cannot swallow the prompt.
 * - Redacts secret-shaped strings from prompt/systemPrompt and never accepts API key flags.
 */
export function buildClaudeArgs({
  prompt,
  print = false,
  addDirs = [],
  allowedTools = [],
  systemPrompt = '',
} = {}) {
  const args = [];

  if (print) {
    args.push('-p');
  }

  for (const rawDir of Array.isArray(addDirs) ? addDirs : []) {
    const dir = String(rawDir ?? '').trim();
    if (!dir) continue;
    assertNoNul(dir, 'addDir');
    args.push('--add-dir', dir);
  }

  const tools = (Array.isArray(allowedTools) ? allowedTools : [])
    .map((t) => String(t ?? '').trim())
    .filter(Boolean);
  if (tools.length > 0) {
    for (const tool of tools) assertNoNul(tool, 'allowedTool');
    args.push('--allowedTools', tools.join(','));
  }

  if (systemPrompt != null && String(systemPrompt).trim()) {
    const sys = redactText(String(systemPrompt).trim());
    assertNoNul(sys, 'systemPrompt');
    args.push('--append-system-prompt', sys);
  }

  if (prompt != null && String(prompt).trim()) {
    const cleanPrompt = redactText(String(prompt).trim());
    assertNoNul(cleanPrompt, 'prompt');
    if (cleanPrompt.startsWith('-')) {
      args.push('--');
    }
    args.push(cleanPrompt);
  }

  return args;
}

/**
 * Orchestrate a Claude Code engineering task:
 * 1. Detect local Claude Code (never silently falls back to Antigravity).
 * 2. Enforce approval gate before creating dirs or launching.
 * 3. Prepare new project directory or preserve existing Git repo.
 * 4. Write redacted engineering brief to `.buddyos/CLAUDE_CODE_BRIEF.md`.
 * 5. Build safe CLI args instructing Claude Code to read the brief.
 * 6. Launch with `shell: false` and `buildSafeLauncherEnv()` unless `dryRun: true`.
 * 7. Return honest status (`launched_prompt_delivered` only on launcher success).
 */
export async function orchestrateClaudeCode({
  objective,
  projectName,
  projectDir,
  baseDir,
  allowRoots,
  requirements = [],
  constraints = [],
  addDirs = [],
  allowedTools = [],
  systemPrompt = '',
  print = false,
  requireApproval = true,
  approved = false,
  dryRun = false,
  detached = true,
  signal,
  env = process.env,
  spawnFn,
  launchFn,
  detectFn = detectClaudeCode,
} = {}) {
  const detection = await detectFn();
  if (!detection?.installed || !detection?.executable) {
    return {
      ok: false,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: DEV_STATUS.NOT_INSTALLED,
      promptDelivered: false,
      executable: null,
      version: null,
      message: 'Claude Code CLI is not installed on this machine. BuddyOS will not silently switch to another coding tool.',
    };
  }

  if (requireApproval && !approved) {
    return {
      ok: false,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: DEV_STATUS.APPROVAL_REQUIRED,
      promptDelivered: false,
      executable: detection.executable,
      version: detection.version ?? null,
      message: 'Explicit user approval is required before preparing the project and launching Claude Code.',
    };
  }

  if (projectDir && Array.isArray(allowRoots) && allowRoots.length > 0) {
    const dirCheck = validateProjectDir(projectDir, { allowRoots });
    if (!dirCheck.ok) {
      return {
        ok: false,
        tool: CLAUDE_CODE_SKILL_META.id,
        status: DEV_STATUS.FAILED,
        promptDelivered: false,
        executable: detection.executable,
        version: detection.version ?? null,
        error: dirCheck.error || 'Project directory is outside the allowed roots.',
        message: dirCheck.error || 'Project directory is outside the allowed roots.',
      };
    }
  }

  const project = prepareDevProject({
    name: projectName,
    projectDir,
    baseDir,
    requireApproval,
    approved,
  });

  if (!project?.ok) {
    const isApproval = project?.code === 'APPROVAL_REQUIRED';
    return {
      ok: false,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: isApproval ? DEV_STATUS.APPROVAL_REQUIRED : DEV_STATUS.FAILED,
      promptDelivered: false,
      executable: detection.executable,
      version: detection.version ?? null,
      error: project?.error || 'Failed to prepare project directory.',
      message: project?.error || 'Failed to prepare project directory.',
    };
  }

  const briefContent = generateEngineeringBrief({
    tool: CLAUDE_CODE_SKILL_META.name,
    projectName: projectName || path.basename(project.projectDir),
    objective: redactText(String(objective ?? '')),
    requirements: (Array.isArray(requirements) ? requirements : []).map((r) => redactText(String(r))),
    constraints: (Array.isArray(constraints) ? constraints : []).map((c) => redactText(String(c))),
    isGitRepo: Boolean(project.isGitRepo),
    existingFiles: project.existingFiles ?? [],
  });

  const savedBrief = saveProjectBrief(
    project.projectDir,
    CLAUDE_CODE_BRIEF_NAME,
    redactText(briefContent),
  );

  const briefPath = savedBrief?.path || path.join(project.projectDir, CLAUDE_CODE_BRIEF_REL);
  const prompt = `Read ${CLAUDE_CODE_BRIEF_REL} and follow the engineering brief carefully. Work inside this project directory.`;
  const args = buildClaudeArgs({
    prompt,
    print,
    addDirs,
    allowedTools,
    systemPrompt,
  });

  const safeEnv = buildSafeLauncherEnv(env);

  if (dryRun) {
    return {
      ok: true,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: DEV_STATUS.LAUNCHED_BRIEF_SAVED,
      dryRun: true,
      promptDelivered: false,
      executable: detection.executable,
      version: detection.version ?? null,
      projectDir: project.projectDir,
      isGitRepo: Boolean(project.isGitRepo),
      created: Boolean(project.created),
      briefPath,
      args,
      cwd: project.projectDir,
      shell: false,
      message: `Dry run complete: brief saved to ${CLAUDE_CODE_BRIEF_REL}. Claude Code was not launched.`,
    };
  }

  const launchOpts = {
    executable: detection.executable,
    args,
    cwd: project.projectDir,
    env: safeEnv,
    detached,
    signal,
    shell: false,
    ...(spawnFn ? { spawnFn } : {}),
  };

  let launchResult;
  try {
    launchResult = launchFn
      ? await launchFn(launchOpts)
      : await launchToolProcess(launchOpts);
  } catch (err) {
    return {
      ok: false,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: DEV_STATUS.FAILED,
      promptDelivered: false,
      executable: detection.executable,
      version: detection.version ?? null,
      projectDir: project.projectDir,
      isGitRepo: Boolean(project.isGitRepo),
      briefPath,
      args,
      error: redactText(err?.message || String(err)),
      message: `Brief saved to ${CLAUDE_CODE_BRIEF_REL}, but launching Claude Code failed.`,
    };
  }

  if (launchResult?.ok === false) {
    return {
      ok: false,
      tool: CLAUDE_CODE_SKILL_META.id,
      status: launchResult.status || DEV_STATUS.FAILED,
      promptDelivered: false,
      executable: detection.executable,
      version: detection.version ?? null,
      projectDir: project.projectDir,
      isGitRepo: Boolean(project.isGitRepo),
      briefPath,
      args,
      pid: launchResult.pid ?? null,
      error: launchResult.error ? redactText(String(launchResult.error)) : undefined,
      message: `Brief saved to ${CLAUDE_CODE_BRIEF_REL}, but Claude Code did not start cleanly.`,
    };
  }

  return {
    ok: true,
    tool: CLAUDE_CODE_SKILL_META.id,
    status: DEV_STATUS.LAUNCHED_PROMPT_DELIVERED,
    promptDelivered: true,
    executable: detection.executable,
    version: detection.version ?? null,
    projectDir: project.projectDir,
    isGitRepo: Boolean(project.isGitRepo),
    created: Boolean(project.created),
    briefPath,
    args,
    pid: launchResult?.pid ?? null,
    shell: false,
    message: `Claude Code launched with brief ${CLAUDE_CODE_BRIEF_REL}. Task completion is not yet verified.`,
  };
}
