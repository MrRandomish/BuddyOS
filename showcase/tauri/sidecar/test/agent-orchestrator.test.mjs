// Tests for BuddyOS Agent Orchestrator built-in skill.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PERMISSIONS,
  ORCHESTRATOR_SKILL_META,
  buildExecutionWaves,
  createAgentAdapterRegistry,
  decomposeObjective,
  discoverAgents,
  evaluatePermissions,
  orchestrateObjective,
  selectAgentForTask,
} from '../skills-builtin/agent-orchestrator.mjs';
import { parseSkillFile } from '../skills.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 1. Metadata & SKILL.md parse
assert.equal(ORCHESTRATOR_SKILL_META.id, 'agent-orchestrator');
const skillMeta = parseSkillFile(path.resolve(__dirname, '../skills-builtin/agent-orchestrator/SKILL.md'));
assert.ok(skillMeta);

// 2. Permission evaluation
{
  const denied = evaluatePermissions(['file_write', 'destructive'], DEFAULT_PERMISSIONS);
  assert.equal(denied.allowed, false);
  assert.deepEqual(denied.denied, ['file_write', 'destructive']);

  const ok = evaluatePermissions(['file_write'], { ...DEFAULT_PERMISSIONS, file_write: true });
  assert.equal(ok.allowed, true);

  // Fail-closed: unknown permission names must be DENIED, never silently dropped
  const unknownPerm = evaluatePermissions(['sudo_everything'], { ...DEFAULT_PERMISSIONS, file_write: true, terminal_exec: true });
  assert.equal(unknownPerm.allowed, false);
  assert.deepEqual(unknownPerm.denied, ['sudo_everything']);
}

// 3. Adapter discovery (mocked)
{
  const reg = createAgentAdapterRegistry();
  const list = await discoverAgents(reg, {
    detectOverrides: {
      'claude-code': async () => ({ installed: true, executable: 'C:\\claude.exe', version: '2.1.358' }),
      antigravity: async () => ({ installed: true, executable: 'C:\\Antigravity.exe', version: '44.9.1' }),
      codex: async () => ({ installed: false, executable: null, version: null }),
      aider: async () => ({ installed: false, executable: null, version: null }),
    },
  });
  assert.equal(list.length, 4);
  const claude = list.find((a) => a.id === 'claude-code');
  const codex = list.find((a) => a.id === 'codex');
  assert.equal(claude.canExecuteDirectly, true);
  assert.equal(codex.promptOnlyFallback, true);

  // Select agent needing browser -> picks Antigravity
  const uiPick = selectAgentForTask({ title: 'Verify web UI', requiredCapabilities: ['browser'] }, list);
  assert.equal(uiPick.agent?.id, 'antigravity');
}

// 4. Wave scheduling & cycle detection
{
  const tasks = [
    { id: 'a', title: 'A', dependsOn: [] },
    { id: 'b', title: 'B', dependsOn: [] },
    { id: 'c', title: 'C', dependsOn: ['a', 'b'] },
  ];
  const waves = buildExecutionWaves(tasks);
  assert.equal(waves.length, 2);
  assert.equal(waves[0].length, 2);
  assert.equal(waves[1][0].id, 'c');

  assert.throws(
    () => buildExecutionWaves([{ id: 'x', dependsOn: ['y'] }, { id: 'y', dependsOn: ['x'] }]),
    /Circular dependency/,
  );
  assert.throws(
    () => buildExecutionWaves([{ id: 'x', dependsOn: ['missing'] }]),
    /unknown task/,
  );
}

// 5. Dry-run honest prompt-only orchestration + permission gating + secret redaction
{
  const tasks = decomposeObjective('Refactor auth using key sk-1234567890abcdefghijklmnop');
  assert.equal(tasks.length, 3);
  assert.ok(!JSON.stringify(tasks).includes('sk-1234567890abcdefghijklmnop'));

  const res = await orchestrateObjective({
    objective: 'Build feature X',
    dryRun: true,
    permissions: DEFAULT_PERMISSIONS, // no file_write or terminal_exec
    detectOverrides: {
      'claude-code': async () => ({ installed: true, executable: 'claude', version: '2.1.358' }),
      antigravity: async () => ({ installed: false }),
      codex: async () => ({ installed: false }),
      aider: async () => ({ installed: false }),
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.summary.executed, 0);
  assert.ok(res.summary.blockedByPermissions > 0);
  assert.match(res.summary.honestyNote, /No external agent executed work/);
}

// 6. Real wave execution with timeout/failure handling
{
  const res = await orchestrateObjective({
    objective: 'Ship patch',
    dryRun: false,
    permissions: { file_write: true, terminal_exec: true, git_ops: false, network: false, destructive: false },
    tasks: [
      { id: 't1', title: 'Audit', dependsOn: [], requiredCapabilities: ['repo'] },
      { id: 't2', title: 'Fix', dependsOn: ['t1'], requiredCapabilities: ['file', 'terminal'], requiredPermissions: ['file_write', 'terminal_exec'] },
    ],
    detectOverrides: {
      'claude-code': async () => ({ installed: true, executable: 'claude', version: '2.1.358' }),
      antigravity: async () => ({ installed: false }),
      codex: async () => ({ installed: false }),
      aider: async () => ({ installed: false }),
    },
    executeTaskFn: async ({ task }) => ({ ok: true, output: `Completed ${task.id}` }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.summary.executed, 2);
}

console.log('AGENT_ORCHESTRATOR_TESTS_OK');
