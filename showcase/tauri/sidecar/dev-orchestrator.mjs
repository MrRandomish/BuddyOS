// BuddyOS M4.4 shared orchestration infrastructure for external dev tools
// (e.g. Antigravity, Claude Code). Zero external dependencies.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactText } from './runtime/redact.mjs';

export const DEV_STATUS = Object.freeze({
  NOT_INSTALLED: 'not_installed',
  APPROVAL_REQUIRED: 'approval_required',
  LAUNCHED_BRIEF_SAVED: 'launched_brief_saved',
  LAUNCHED_PROMPT_DELIVERED: 'launched_prompt_delivered',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNVERIFIED: 'unverified',
});

const SAFE_ENV_ALLOWLIST = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'SYSTEMDRIVE',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'HOME',
  'LOCALAPPDATA',
  'APPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERNAME',
  'USER',
  'LOGNAME',
  'COMPUTERNAME',
  'HOSTNAME',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'COLORTERM',
  'SHELL',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
]);

const SENSITIVE_ENV_PATTERN =
  /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|SESSION|CERT|SIGNING)/i;

const MAX_EXISTING_FILES = 40;
const SKIP_DIR_ENTRIES = new Set(['node_modules', '.git']);

const CLI_TASK_PATTERN =
  /\b(cli|repo|repository|refactor|tests?|unit\s+tests?|bug|debug|terminal|script|backend|api|migration|git|pull\s+request|pr|lint|compile|build\s+error|fix|ci)\b/i;

const GUI_TASK_PATTERN =
  /\b(gui|website|web\s*app|landing\s+page|ui|ux|design|frontend|browser|desktop\s+app|mobile\s+app|dashboard|visual|prototype|page|component|app)\b/i;

function normalizeForCompare(p) {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(candidatePath, rootPath) {
  const cand = normalizeForCompare(candidatePath);
  const root = normalizeForCompare(rootPath);
  if (cand === root) return true;
  const sep = path.sep;
  return cand.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function getBlockedSystemRoots() {
  const roots = [
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ];
  if (process.env.WINDIR) roots.push(process.env.WINDIR);
  if (process.env.SystemRoot) roots.push(process.env.SystemRoot);
  const userProfile = process.env.USERPROFILE || os.homedir();
  if (userProfile) {
    roots.push(path.join(userProfile, 'BuddyOS', 'Data'));
  }
  return [...new Set(roots.filter(Boolean))];
}

function isDriveRoot(resolvedPath) {
  const parsed = path.parse(resolvedPath);
  return normalizeForCompare(resolvedPath) === normalizeForCompare(parsed.root);
}

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(pathNames) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  if (!pathEnv || !Array.isArray(pathNames) || pathNames.length === 0) return null;

  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const pathext =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [''];

  for (const rawName of pathNames) {
    if (typeof rawName !== 'string' || !rawName.trim()) continue;
    const name = rawName.trim();
    const hasExt = path.extname(name) !== '';
    const suffixes = process.platform === 'win32' && !hasExt ? ['', ...pathext] : [''];
    for (const dir of dirs) {
      for (const suffix of suffixes) {
        const candidate = path.join(dir, `${name}${suffix}`);
        if (isRegularFile(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

function readSiblingVersionFile(executable) {
  try {
    const versionFile = path.join(path.dirname(executable), 'version');
    if (!isRegularFile(versionFile)) return null;
    const content = fs.readFileSync(versionFile, 'utf8').trim();
    return content || null;
  } catch {
    return null;
  }
}

function probeVersion(executable, versionArgs, timeoutMs, readVersionFile) {
  if (readVersionFile) {
    const fromFile = readSiblingVersionFile(executable);
    if (fromFile) return fromFile;
  }
  try {
    const result = spawnSync(executable, Array.isArray(versionArgs) ? versionArgs : ['--version'], {
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      encoding: 'utf8',
      env: buildSafeLauncherEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error || result.status !== 0) return null;
    const out = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
    if (!out) return null;
    const firstLine = out.split(/\r?\n/)[0].trim();
    return firstLine || null;
  } catch {
    return null;
  }
}

/**
 * Build a sanitized child-process environment using a strict OS/execution allowlist
 * and stripping any key matching sensitive credential patterns.
 */
export function buildSafeLauncherEnv(sourceEnv = process.env) {
  const safe = {};
  if (!sourceEnv || typeof sourceEnv !== 'object') return safe;
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof key !== 'string' || !key) continue;
    if (typeof value !== 'string') continue;
    if (!SAFE_ENV_ALLOWLIST.has(key.toUpperCase())) continue;
    if (SENSITIVE_ENV_PATTERN.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Safely detect an external tool executable from explicit candidates or PATH.
 * Never throws and never invokes a shell.
 */
export function detectExecutable({
  candidates = [],
  pathNames = [],
  versionArgs = ['--version'],
  timeoutMs = 4000,
  readVersionFile = false,
} = {}) {
  try {
    let executable = null;
    let source = null;

    if (Array.isArray(candidates)) {
      for (const cand of candidates) {
        if (typeof cand !== 'string' || !cand.trim()) continue;
        if (isRegularFile(cand)) {
          executable = path.resolve(cand);
          source = 'candidate';
          break;
        }
      }
    }

    if (!executable) {
      const found = findInPath(pathNames);
      if (found) {
        executable = path.resolve(found);
        source = 'path';
      }
    }

    if (!executable) {
      return { installed: false, executable: null, version: null, source: null };
    }

    const version = probeVersion(executable, versionArgs, timeoutMs, readVersionFile);
    return { installed: true, executable, version, source };
  } catch {
    return { installed: false, executable: null, version: null, source: null };
  }
}

/**
 * Validate a candidate project directory against traversal, null bytes,
 * Windows system roots, BuddyOS Data, and optional allowRoots.
 */
export function validateProjectDir(projectDir, { allowRoots = null } = {}) {
  if (typeof projectDir !== 'string' || !projectDir.trim()) {
    return { ok: false, resolved: null, isGitRepo: false, error: 'Project directory must be a non-empty string.' };
  }
  if (projectDir.includes('\0')) {
    return { ok: false, resolved: null, isGitRepo: false, error: 'Project directory contains a null byte.' };
  }

  const rawSegments = projectDir.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    return { ok: false, resolved: null, isGitRepo: false, error: 'Project directory must not contain path traversal (..).' };
  }

  const resolved = path.resolve(projectDir.trim());

  if (isDriveRoot(resolved)) {
    return { ok: false, resolved, isGitRepo: false, error: 'Project directory cannot be a filesystem root.' };
  }

  for (const blocked of getBlockedSystemRoots()) {
    if (isSameOrInside(resolved, blocked)) {
      return { ok: false, resolved, isGitRepo: false, error: `Project directory is inside a protected location: ${blocked}` };
    }
  }

  if (Array.isArray(allowRoots) && allowRoots.length > 0) {
    const allowed = allowRoots.some((root) => typeof root === 'string' && root.trim() && isSameOrInside(resolved, root));
    if (!allowed) {
      return { ok: false, resolved, isGitRepo: false, error: 'Project directory is outside the allowed roots.' };
    }
  }

  let isGitRepo = false;
  try {
    isGitRepo = fs.existsSync(path.join(resolved, '.git'));
  } catch {
    isGitRepo = false;
  }

  return { ok: true, resolved, isGitRepo };
}

function sanitizeProjectName(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const trimmed = name.trim();
  if (trimmed.includes('\0') || /[\\/]/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    return null;
  }
  return trimmed;
}

/**
 * Safely prepare (or create) a dev project directory without deleting or overwriting existing files.
 */
export function prepareDevProject({
  name,
  projectDir,
  baseDir,
  requireApproval = false,
  approved = false,
} = {}) {
  if (requireApproval && !approved) {
    return {
      ok: false,
      projectDir: null,
      created: false,
      isGitRepo: false,
      existingFiles: [],
      code: 'APPROVAL_REQUIRED',
      error: 'User approval is required before preparing or creating the project directory.',
    };
  }

  let targetPath = null;
  let allowRoots = null;

  if (typeof projectDir === 'string' && projectDir.trim()) {
    targetPath = projectDir;
  } else if (typeof baseDir === 'string' && baseDir.trim() && name !== undefined) {
    const safeName = sanitizeProjectName(name);
    if (!safeName) {
      return {
        ok: false,
        projectDir: null,
        created: false,
        isGitRepo: false,
        existingFiles: [],
        error: 'Project name must be a valid single directory name without separators or traversal.',
      };
    }
    targetPath = path.join(baseDir, safeName);
    allowRoots = [baseDir];
  } else {
    return {
      ok: false,
      projectDir: null,
      created: false,
      isGitRepo: false,
      existingFiles: [],
      error: 'Either projectDir or both baseDir and name must be provided.',
    };
  }

  const check = validateProjectDir(targetPath, { allowRoots });
  if (!check.ok) {
    return {
      ok: false,
      projectDir: null,
      created: false,
      isGitRepo: false,
      existingFiles: [],
      error: check.error,
    };
  }

  const resolved = check.resolved;
  let created = false;

  try {
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
      created = true;
    } else if (!fs.statSync(resolved).isDirectory()) {
      return {
        ok: false,
        projectDir: null,
        created: false,
        isGitRepo: false,
        existingFiles: [],
        error: 'Target path exists and is not a directory.',
      };
    }
  } catch (err) {
    return {
      ok: false,
      projectDir: null,
      created: false,
      isGitRepo: false,
      existingFiles: [],
      error: err?.message || 'Failed to prepare project directory.',
    };
  }

  let existingFiles = [];
  try {
    const entries = fs.readdirSync(resolved);
    existingFiles = entries
      .filter((entry) => !SKIP_DIR_ENTRIES.has(entry))
      .sort()
      .slice(0, MAX_EXISTING_FILES);
  } catch {
    existingFiles = [];
  }

  let isGitRepo = false;
  try {
    isGitRepo = fs.existsSync(path.join(resolved, '.git'));
  } catch {
    isGitRepo = false;
  }

  return {
    ok: true,
    projectDir: resolved,
    created,
    isGitRepo,
    existingFiles,
  };
}

function formatBulletList(items, fallback) {
  const list = Array.isArray(items)
    ? items.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
  if (list.length === 0) return `- ${fallback}`;
  return list.map((item) => `- ${item}`).join('\n');
}

/**
 * Generate a structured, secret-redacted Markdown engineering brief for an external dev tool.
 */
export function generateEngineeringBrief({
  tool = 'unspecified',
  projectName = 'project',
  objective = '',
  requirements = [],
  constraints = [],
  isGitRepo = false,
  existingFiles = [],
} = {}) {
  const filesList = Array.isArray(existingFiles)
    ? existingFiles.map((f) => String(f ?? '').trim()).filter(Boolean).slice(0, MAX_EXISTING_FILES)
    : [];

  const contextLines = [
    `- Git repository: ${isGitRepo ? 'Yes (.git detected)' : 'No'}`,
    filesList.length > 0
      ? `- Existing top-level entries (${filesList.length}): ${filesList.join(', ')}`
      : '- Existing top-level entries: none (empty or newly created workspace)',
  ];

  const markdown = [
    `# Engineering Brief: ${String(projectName || 'project').trim()}`,
    '',
    `- **Target Tool:** ${String(tool || 'unspecified').trim()}`,
    `- **Generated:** ${new Date().toISOString()}`,
    '',
    '## Objectives',
    String(objective || 'No objective specified.').trim(),
    '',
    '## Requirements',
    formatBulletList(requirements, 'Confirm detailed requirements with the user before making broad changes.'),
    '',
    '## Constraints',
    formatBulletList(constraints, 'Follow existing repository conventions and avoid unnecessary dependencies.'),
    '',
    '## Existing Context',
    ...contextLines,
    '',
    '## Deliverables',
    '- Working implementation scoped strictly to the objectives and requirements above.',
    '- Clear summary of files created or modified and any follow-up actions.',
    '',
    '## Verification',
    '- Run relevant automated tests and checks before reporting completion.',
    '- Verify no unrelated files were modified or deleted.',
    '',
    '## Security',
    '- Do not hardcode, log, or commit secrets, API keys, tokens, or credentials.',
    '- Validate external inputs and file paths against traversal.',
    '',
    '## Approval Boundaries',
    '- Ask for explicit user approval before destructive file operations, force-pushes, deployments, or installing global packages.',
    '',
  ].join('\n');

  return redactText(markdown);
}

function validateBriefName(briefName) {
  if (typeof briefName !== 'string' || !briefName.trim()) {
    throw new Error('Brief filename must be a non-empty string.');
  }
  const trimmed = briefName.trim();
  if (trimmed.includes('\0') || /[\\/]/.test(trimmed) || trimmed === '.' || trimmed === '..' || path.isAbsolute(trimmed)) {
    throw new Error(`Invalid brief filename: ${briefName}`);
  }
  return trimmed;
}

/**
 * Safely save a redacted engineering brief under <projectDir>/.buddyos/<briefName>.
 */
export function saveProjectBrief(projectDir, briefName = 'BRIEF.md', content = '') {
  const check = validateProjectDir(projectDir);
  if (!check.ok) {
    throw new Error(check.error || 'Invalid project directory.');
  }

  const safeName = validateBriefName(briefName);
  const buddyDir = path.join(check.resolved, '.buddyos');
  const targetPath = path.resolve(path.join(buddyDir, safeName));

  if (!isSameOrInside(targetPath, buddyDir)) {
    throw new Error('Brief path escapes the .buddyos directory.');
  }

  fs.mkdirSync(buddyDir, { recursive: true });
  const created = !fs.existsSync(targetPath);
  const safeContent = redactText(String(content ?? ''));
  fs.writeFileSync(targetPath, safeContent, 'utf8');

  return {
    path: targetPath,
    bytes: Buffer.byteLength(safeContent, 'utf8'),
    created,
  };
}

function normalizeAvailable(availability, key) {
  if (!availability || typeof availability !== 'object') return false;
  const val = availability[key] ?? (key === 'claude-code' ? availability.claudeCode : undefined);
  if (typeof val === 'boolean') return val;
  if (val && typeof val === 'object') return Boolean(val.installed);
  return false;
}

/**
 * Recommend an external dev tool based on explicit user preference, task keywords, and availability.
 * Explicit requests never silently switch to another tool.
 */
export function recommendDevTool(request, availability = {}) {
  const text = String(request ?? '').toLowerCase();
  const hasAntigravity = normalizeAvailable(availability, 'antigravity');
  const hasClaudeCode = normalizeAvailable(availability, 'claude-code');

  const mentionsBoth = /\bboth\b|\bseparate parts\b/.test(text);
  const mentionsAntigravity = /\bantigravity\b/.test(text);
  const mentionsClaudeCode = /\bclaude[\s-]+code\b/.test(text);

  if (mentionsBoth || (mentionsAntigravity && mentionsClaudeCode && !/\bor\b/.test(text) && !/\bwhich\s+tool\b/.test(text))) {
    const missing = [];
    if (!hasAntigravity) missing.push('antigravity');
    if (!hasClaudeCode) missing.push('claude-code');
    return {
      tool: 'both',
      explicit: true,
      available: missing.length === 0,
      missing,
      alternative: null,
      reason:
        missing.length === 0
          ? 'User explicitly requested both Antigravity and Claude Code.'
          : `User requested both tools, but missing: ${missing.join(', ')}.`,
    };
  }

  if (mentionsAntigravity && !mentionsClaudeCode) {
    return {
      tool: 'antigravity',
      explicit: true,
      available: hasAntigravity,
      alternative: !hasAntigravity && hasClaudeCode ? 'claude-code' : null,
      reason: hasAntigravity
        ? 'User explicitly requested Antigravity.'
        : 'User explicitly requested Antigravity, which is not installed.',
    };
  }

  if (mentionsClaudeCode && !mentionsAntigravity) {
    return {
      tool: 'claude-code',
      explicit: true,
      available: hasClaudeCode,
      alternative: !hasClaudeCode && hasAntigravity ? 'antigravity' : null,
      reason: hasClaudeCode
        ? 'User explicitly requested Claude Code.'
        : 'User explicitly requested Claude Code, which is not installed.',
    };
  }

  // Unspecified or "which tool" — inspect task keywords and availability
  const isCliTask = CLI_TASK_PATTERN.test(text);
  const isGuiTask = GUI_TASK_PATTERN.test(text);

  if (isCliTask && !isGuiTask) {
    if (hasClaudeCode) {
      return {
        tool: 'claude-code',
        explicit: false,
        available: true,
        alternative: hasAntigravity ? 'antigravity' : null,
        reason: 'Task involves CLI, repository work, backend, or tests; Claude Code is well suited and installed.',
      };
    }
    if (hasAntigravity) {
      return {
        tool: 'antigravity',
        explicit: false,
        available: true,
        alternative: null,
        reason: 'Task fits Claude Code best, but only Antigravity is currently installed.',
      };
    }
    return {
      tool: 'ask',
      explicit: false,
      available: false,
      alternative: null,
      reason: 'Task fits CLI/repo tooling, but neither Claude Code nor Antigravity is installed.',
    };
  }

  if (isGuiTask && !isCliTask) {
    if (hasAntigravity) {
      return {
        tool: 'antigravity',
        explicit: false,
        available: true,
        alternative: hasClaudeCode ? 'claude-code' : null,
        reason: 'Task involves GUI, website, or app work; Antigravity is well suited and installed.',
      };
    }
    if (hasClaudeCode) {
      return {
        tool: 'claude-code',
        explicit: false,
        available: true,
        alternative: null,
        reason: 'Task fits Antigravity best, but only Claude Code is currently installed.',
      };
    }
    return {
      tool: 'ask',
      explicit: false,
      available: false,
      alternative: null,
      reason: 'Task fits GUI/app tooling, but neither Antigravity nor Claude Code is installed.',
    };
  }

  return {
    tool: 'ask',
    explicit: false,
    available: hasAntigravity || hasClaudeCode,
    alternative: null,
    reason: 'Task does not clearly favor a single tool; ask the user which tool to use.',
  };
}

/**
 * Launch an external tool process safely with shell: false, AbortSignal cancellation,
 * and clean error handling.
 */
export async function launchToolProcess({
  executable,
  args = [],
  cwd,
  env,
  detached = false,
  signal,
  spawnFn = spawn,
} = {}) {
  if (signal?.aborted) {
    return {
      ok: false,
      status: DEV_STATUS.CANCELLED,
      pid: null,
      error: 'Launch cancelled before start.',
    };
  }

  if (typeof executable !== 'string' || !executable.trim()) {
    return {
      ok: false,
      status: DEV_STATUS.FAILED,
      pid: null,
      error: 'Executable path must be a non-empty string.',
    };
  }

  let child;
  try {
    child = spawnFn(executable, Array.isArray(args) ? args : [], {
      cwd,
      env: env ?? buildSafeLauncherEnv(),
      detached: Boolean(detached),
      shell: false,
      windowsHide: true,
      stdio: detached ? 'ignore' : 'pipe',
    });
  } catch (err) {
    return {
      ok: false,
      status: DEV_STATUS.FAILED,
      pid: null,
      error: err?.message || 'Failed to spawn process.',
    };
  }

  if (!child || typeof child.on !== 'function') {
    return {
      ok: false,
      status: DEV_STATUS.FAILED,
      pid: null,
      error: 'Spawn did not return a valid child process handle.',
    };
  }

  return await new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      child.removeListener?.('spawn', onSpawn);
      child.removeListener?.('error', onError);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      try {
        if (typeof child.kill === 'function') child.kill();
      } catch {
        // Ignore kill failures during cancellation cleanup.
      }
      finish({
        ok: false,
        status: DEV_STATUS.CANCELLED,
        pid: child.pid ?? null,
        error: 'Launch cancelled.',
      });
    };

    const onSpawn = () => {
      if (detached && typeof child.unref === 'function') {
        try {
          child.unref();
        } catch {
          // Ignore unref failures.
        }
      }
      finish({
        ok: true,
        status: DEV_STATUS.RUNNING,
        pid: child.pid ?? null,
      });
    };

    const onError = (err) => {
      finish({
        ok: false,
        status: DEV_STATUS.FAILED,
        pid: child.pid ?? null,
        error: err?.message || 'Process failed to start.',
      });
    };

    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('spawn', onSpawn);
    child.on('error', onError);
  });
}

/**
 * Simple tool registry for registering and discovering dev-tool orchestration skills.
 */
export function createToolRegistry() {
  const registry = new Map();
  return {
    register(id, skill) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new Error('Tool id must be a non-empty string.');
      }
      if (!skill || (typeof skill !== 'object' && typeof skill !== 'function')) {
        throw new Error('Tool skill must be an object or function.');
      }
      const key = id.trim();
      registry.set(key, skill);
      return skill;
    },
    get(id) {
      if (typeof id !== 'string') return null;
      return registry.get(id.trim()) ?? null;
    },
    list() {
      return Array.from(registry.entries()).map(([id, skill]) => ({ id, skill }));
    },
  };
}
