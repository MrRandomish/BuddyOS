// Built-in Claude Code skill tests.
// Includes one [REAL WINDOWS CHECK] (detects claude.exe --version, zero API tokens spent).
// All orchestration launches are [MOCKED LAUNCH] — zero paid Claude API calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_STATUS } from '../dev-orchestrator.mjs';
import {
  CLAUDE_CODE_BRIEF_REL,
  CLAUDE_CODE_SKILL_META,
  buildClaudeArgs,
  detectClaudeCode,
  orchestrateClaudeCode,
} from '../skills-builtin/claude-code.mjs';
import { checkSkill, SAFE } from '../safety.mjs';
import { parseSkillFile } from '../skills.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_MD_PATH = path.resolve(__dirname, '../skills-builtin/claude-code/SKILL.md');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'buddyos-claude-skill-test-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// 1. Metadata sanity
assert.equal(CLAUDE_CODE_SKILL_META.id, 'claude-code');
assert.equal(CLAUDE_CODE_SKILL_META.name, 'Claude Code');
assert.ok(CLAUDE_CODE_SKILL_META.description.length > 10);

// 2. [REAL WINDOWS CHECK] Local detection without spending any API tokens
if (process.platform === 'win32') {
  const real = await detectClaudeCode();
  console.log('[REAL WINDOWS CHECK] detectClaudeCode():', JSON.stringify(real));
  assert.equal(real.installed, true, 'expected local claude.exe to be installed on this Windows machine');
  assert.ok(real.executable && real.executable.toLowerCase().includes('claude'), 'expected claude executable path');
  assert.ok(real.version && /\d+\.\d+\.\d+/.test(real.version), `expected semver version string, got: ${real.version}`);
} else {
  const probe = await detectClaudeCode();
  console.log('[NON-WINDOWS CHECK] detectClaudeCode():', JSON.stringify(probe));
  assert.equal(typeof probe.installed, 'boolean');
}

// 3. Safe arg construction
{
  const args = buildClaudeArgs({
    prompt: 'Fix tests & report; $(whoami)',
    print: true,
    addDirs: ['C:\\repo\\sub', 'C:\\shared'],
    allowedTools: ['Read', 'Edit', 'Bash(git *)'],
    systemPrompt: 'Follow repo conventions strictly.',
  });

  assert.equal(args[0], '-p');
  assert.deepEqual(args.slice(1, 5), ['--add-dir', 'C:\\repo\\sub', '--add-dir', 'C:\\shared']);
  assert.deepEqual(args.slice(5, 7), ['--allowedTools', 'Read,Edit,Bash(git *)']);
  assert.deepEqual(args.slice(7, 9), ['--append-system-prompt', 'Follow repo conventions strictly.']);
  assert.equal(args[9], 'Fix tests & report; $(whoami)', 'shell metacharacters remain literal argv element');

  // Guard against prompt starting with '-' being parsed as a CLI flag
  const dashArgs = buildClaudeArgs({ prompt: '-check status' });
  assert.deepEqual(dashArgs, ['--', '-check status']);

  // Secrets redacted in prompt and systemPrompt
  const fakeKey = 'sk-ant-api03-1234567890abcdefghijklmnop';
  const redactedArgs = buildClaudeArgs({
    prompt: `Use ${fakeKey}`,
    systemPrompt: `Token=${fakeKey}`,
  });
  assert.ok(!redactedArgs.join(' ').includes(fakeKey), 'API key must never appear in CLI args');

  // NUL byte rejected
  assert.throws(() => buildClaudeArgs({ prompt: 'ok\0bad' }), /NUL/);
  assert.throws(() => buildClaudeArgs({ addDirs: ['a\0b'] }), /NUL/);
}

// 4. [MOCKED LAUNCH] New project + brief saved + secret redacted + sanitized env
{
  const baseDir = path.join(TMP, 'new-projects');
  fs.mkdirSync(baseDir, { recursive: true });
  const fakeSecret = 'sk-ant-api03-SECRETVALUE1234567890abcdef';
  let capturedLaunch = null;

  const result = await orchestrateClaudeCode({
    objective: `Build a CLI calculator using ANTHROPIC_API_KEY=${fakeSecret}`,
    projectName: 'calc-app',
    baseDir,
    requirements: ['Add unit tests', `Never commit ${fakeSecret}`],
    constraints: ['Zero external deps'],
    print: true,
    approved: true,
    env: {
      PATH: process.env.PATH || '',
      USERPROFILE: process.env.USERPROFILE || '',
      ANTHROPIC_API_KEY: fakeSecret,
      AWS_SECRET_ACCESS_KEY: 'supersecretawsvalue1234',
    },
    detectFn: async () => ({
      installed: true,
      executable: 'C:\\mock\\claude.exe',
      version: '2.1.357 (Claude Code)',
      source: 'candidate',
    }),
    launchFn: async (opts) => {
      capturedLaunch = opts;
      return { ok: true, status: DEV_STATUS.RUNNING, pid: 4242 };
    },
  });

  console.log('[MOCKED LAUNCH] new project result:', result.status, 'pid:', result.pid);
  assert.equal(result.ok, true);
  assert.equal(result.tool, 'claude-code');
  assert.equal(result.status, DEV_STATUS.LAUNCHED_PROMPT_DELIVERED);
  assert.equal(result.promptDelivered, true);
  assert.equal(result.created, true);
  assert.equal(result.isGitRepo, false);
  assert.equal(result.pid, 4242);
  assert.equal(result.shell, false);

  const expectedBrief = path.join(baseDir, 'calc-app', '.buddyos', 'CLAUDE_CODE_BRIEF.md');
  assert.equal(path.resolve(result.briefPath), path.resolve(expectedBrief));
  const briefText = fs.readFileSync(expectedBrief, 'utf8');
  assert.ok(briefText.includes('Build a CLI calculator'), 'brief includes objective');
  assert.ok(!briefText.includes(fakeSecret), 'secret redacted from brief');
  assert.ok(briefText.includes('[REDACTED]'), 'redaction marker present in brief');

  assert.ok(capturedLaunch, 'launchFn must be called');
  assert.equal(capturedLaunch.shell, false, 'shell must be false');
  assert.equal(capturedLaunch.env.ANTHROPIC_API_KEY, undefined, 'ANTHROPIC_API_KEY stripped from env');
  assert.equal(capturedLaunch.env.AWS_SECRET_ACCESS_KEY, undefined, 'AWS_SECRET_ACCESS_KEY stripped from env');
  assert.ok(capturedLaunch.args.includes('-p'));
  assert.ok(capturedLaunch.args.some((a) => a.includes(CLAUDE_CODE_BRIEF_REL)));
  assert.ok(!capturedLaunch.args.join(' ').includes(fakeSecret), 'secret never passed in CLI args');
}

// 5. Dry-run mode saves brief without launching
{
  const baseDir = path.join(TMP, 'dry-run');
  fs.mkdirSync(baseDir, { recursive: true });
  let launchCalled = false;

  const res = await orchestrateClaudeCode({
    objective: 'Plan refactor',
    projectName: 'plan-only',
    baseDir,
    approved: true,
    dryRun: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
    launchFn: async () => {
      launchCalled = true;
      return { ok: true, pid: 1 };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.dryRun, true);
  assert.equal(res.status, DEV_STATUS.LAUNCHED_BRIEF_SAVED);
  assert.equal(res.promptDelivered, false);
  assert.equal(launchCalled, false, 'dryRun must not launch');
  assert.equal(fs.existsSync(res.briefPath), true);
}

// 6. Existing Git repo preserved
{
  const repoDir = path.join(TMP, 'existing-repo');
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Original README\n', 'utf8');

  const res = await orchestrateClaudeCode({
    objective: 'Fix failing tests',
    projectDir: repoDir,
    allowRoots: [TMP],
    approved: true,
    dryRun: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.created, false);
  assert.equal(res.isGitRepo, true);
  assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), '# Original README\n');
  const brief = fs.readFileSync(res.briefPath, 'utf8');
  assert.ok(brief.includes('Yes (.git detected)'), 'brief notes git repo');
  assert.ok(brief.includes('README.md'), 'brief lists existing files');
}

// 7. Missing executable -> not_installed (never silently switches)
{
  const res = await orchestrateClaudeCode({
    objective: 'Fix bug',
    projectName: 'never-created',
    baseDir: TMP,
    approved: true,
    detectFn: async () => ({ installed: false, executable: null, version: null, source: null }),
    launchFn: async () => { throw new Error('must not launch'); },
  });

  assert.equal(res.ok, false);
  assert.equal(res.tool, 'claude-code');
  assert.equal(res.status, DEV_STATUS.NOT_INSTALLED);
  assert.equal(res.promptDelivered, false);
  assert.equal(fs.existsSync(path.join(TMP, 'never-created')), false);
}

// 8. Approval gate -> approval_required
{
  const res = await orchestrateClaudeCode({
    objective: 'Write feature',
    projectName: 'needs-approval',
    baseDir: TMP,
    requireApproval: true,
    approved: false,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
    launchFn: async () => { throw new Error('must not launch'); },
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, DEV_STATUS.APPROVAL_REQUIRED);
  assert.equal(res.promptDelivered, false);
  assert.equal(fs.existsSync(path.join(TMP, 'needs-approval')), false);
}

// 9. Path traversal rejected (via projectName and via projectDir / allowRoots)
{
  const badName = await orchestrateClaudeCode({
    objective: 'Escape test',
    projectName: '../escape',
    baseDir: path.join(TMP, 'sandbox'),
    approved: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
  });
  assert.equal(badName.ok, false);
  assert.equal(badName.status, DEV_STATUS.FAILED);

  const badDir = await orchestrateClaudeCode({
    objective: 'Escape dir test',
    projectDir: path.join(TMP, 'sandbox', '..', 'escape'),
    approved: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
  });
  assert.equal(badDir.ok, false);
  assert.equal(badDir.status, DEV_STATUS.FAILED);

  const outsideRoot = await orchestrateClaudeCode({
    objective: 'Outside root test',
    projectDir: path.join(TMP, 'outside'),
    allowRoots: [path.join(TMP, 'allowed-only')],
    approved: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
  });
  assert.equal(outsideRoot.ok, false);
  assert.equal(outsideRoot.status, DEV_STATUS.FAILED);
}

// 10. [MOCKED LAUNCH] Launch failure reports honest failed status
{
  const baseDir = path.join(TMP, 'launch-fail');
  fs.mkdirSync(baseDir, { recursive: true });
  const res = await orchestrateClaudeCode({
    objective: 'Should fail cleanly',
    projectName: 'fail-case',
    baseDir,
    approved: true,
    detectFn: async () => ({ installed: true, executable: 'C:\\mock\\claude.exe', version: '2.1.357 (Claude Code)' }),
    launchFn: async () => ({ ok: false, status: DEV_STATUS.FAILED, error: 'ENOENT simulated' }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, DEV_STATUS.FAILED);
  assert.equal(res.promptDelivered, false);
}

// 11. SKILL.md parses cleanly via skills.mjs:parseSkillFile() and passes checkSkill()
{
  const mdText = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  const parsed = parseSkillFile(mdText, 'claude-code');
  assert.equal(parsed.name, 'Claude Code');
  assert.ok(parsed.description.length > 20, 'SKILL.md description must be non-empty');
  assert.ok(parsed.steps.includes('CLAUDE_CODE_BRIEF.md'), 'SKILL.md documents brief path');
  assert.ok(parsed.steps.includes('not_installed'), 'SKILL.md documents honest missing-tool behavior');

  const safetyCheck = checkSkill(mdText);
  assert.equal(safetyCheck.level, SAFE, `SKILL.md must pass checkSkill(), got: ${JSON.stringify(safetyCheck)}`);
}

console.log('claude-code-skill.test ok');
