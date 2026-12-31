// Tests for the standalone distributable BuddyOS Agent Skill (skill/buddyos/).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildOrchestrationPlan,
  classifyTask,
  getDiagnostics,
  handleMemory,
  parseWakePhrase,
  runSkillCli,
} from '../../../../skill/buddyos/scripts/buddyos-skill.mjs';
import { AGENSI_TOOLS, buildAgensiToolPlan } from '../../../../skill/buddyos/scripts/agensi-adapter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../../../../skill/buddyos');

// 1. Validate Agensi/AgentSkills SKILL.md YAML frontmatter
const skillMd = fs.readFileSync(path.join(skillRoot, 'SKILL.md'), 'utf8');
assert.match(skillMd, /^---\r?\nname:\s*buddyos\r?\n/);
assert.match(skillMd, /description:\s*.{20,1024}/);
assert.match(skillMd, /license:\s*MIT/);
assert.match(skillMd, /compatibility:\s*Requires Node\.js >= 18/);

// 2. Validate package manifest & no disallowed files
const manifest = JSON.parse(fs.readFileSync(path.join(skillRoot, 'adapters/agensi-manifest.json'), 'utf8'));
assert.equal(manifest.name, 'buddyos');
assert.equal(manifest.containsBinaries, false);
assert.equal(manifest.containsNodeModules, false);
assert.equal(manifest.published, false);

// 3. Test standalone skill CLI commands
assert.equal(runSkillCli(['personality', 'jarvis']).ok, true);
assert.equal(runSkillCli(['personality', 'friday']).ok, true);
assert.equal(runSkillCli(['personality', 'ultron']).ok, true);
assert.equal(runSkillCli(['personality', 'unknown']).ok, false);

assert.equal(classifyTask('Perform a security review for prompt injection').task, 'security_review');
assert.equal(classifyTask('Debug this stack trace crash').task, 'debugging');
assert.equal(classifyTask('Check camera posture verification').task, 'camera_vision');

const wake = parseWakePhrase('Wake me up at 9 AM tomorrow.');
assert.equal(wake.ok, true);
assert.equal(wake.hhmm, '09:00');
assert.equal(wake.prepHhmm, '08:50');
assert.equal(wake.desktopRequiredForExecution, true);

const plan = buildOrchestrationPlan('Add unit tests');
assert.equal(plan.ok, true);
assert.equal(plan.waves.length, 3);
assert.equal(plan.waves[1].tasks[0].status, 'approval_required');
assert.equal(plan.waves[1].tasks[0].executed, false);

// 4. Local memory round-trip in temp dir
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddyos-skill-mem-'));
const memPath = path.join(tmp, 'memory.json');
assert.equal(handleMemory('set', 'project', 'BuddyOS', memPath).ok, true);
assert.equal(handleMemory('get', 'project', '', memPath).value, 'BuddyOS');
assert.equal(handleMemory('delete', 'project', '', memPath).ok, true);
assert.equal(handleMemory('get', 'project', '', memPath).value, null);
fs.rmSync(tmp, { recursive: true, force: true });

// 5. Diagnostics honestly distinguish skill vs desktop hardware
const diag = getDiagnostics();
assert.equal(diag.externalDependencies, 0);
assert.equal(diag.capabilities.windowsWakeScheduling, false);
assert.equal(diag.capabilities.localWebcamVerification, false);

// 6. Optional Agensi adapter — approval-gated & never embeds keys
assert.ok(AGENSI_TOOLS.length >= 6);
const denied = buildAgensiToolPlan('perplexity-search', { approved: false });
assert.equal(denied.approvalRequired, true);
const disconnected = buildAgensiToolPlan('perplexity-search', { approved: true, agensiConnected: false });
assert.equal(disconnected.available, false);
const ready = buildAgensiToolPlan('perplexity-search', { approved: true, agensiConnected: true });
assert.equal(ready.ok, true);
assert.equal(ready.credentialsEmbedded, false);

console.log('DISTRIBUTABLE_SKILL_TESTS_OK');
