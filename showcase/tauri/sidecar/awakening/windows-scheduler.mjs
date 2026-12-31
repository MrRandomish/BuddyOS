// BuddyOS Awakening — Real Windows Task Scheduler Lifecycle Integration.
// SAFE BY DEFAULT:
// - Every mutating operation (register / modify / cancel) requires `approved: true`.
// - Uses full System32\schtasks.exe path with shell: false (no cmd.exe injection).
// - Writes XML as UTF-16LE with BOM (Windows schtasks native encoding) in a private
//   temp file and deletes it in `finally`.
// - Never claims a task is registered until Windows `schtasks /Query` confirms it.
// - Never modifies system-wide power settings or promises wake from complete shutdown.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTaskSchedulerXml, probeWindowsPowerCapabilities } from './windows-power.mjs';

function minimalEnv() {
  return {
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    WINDIR: process.env.WINDIR || 'C:\\Windows',
    PATH: process.env.PATH || '',
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
  };
}

function sanitizeName(raw) {
  const cleaned = String(raw ?? 'BuddyOS-Awakening-Prep')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'BuddyOS-Awakening-Prep';
}

const TASK_FOLDER = '\\BuddyOS\\';

function getSchtasksExe() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'schtasks.exe');
}

function toUtf16LeXmlBuffer(utf8Xml) {
  const normalized = String(utf8Xml).replace(
    /encoding=["']UTF-8["']/i,
    'encoding="UTF-16"',
  );
  const bom = Buffer.from([0xff, 0xfe]);
  const body = Buffer.from(normalized, 'utf16le');
  return Buffer.concat([bom, body]);
}

function taskUriFor(taskName) {
  return `${TASK_FOLDER}${sanitizeName(taskName)}`;
}

/**
 * Query whether a BuddyOS scheduled task currently exists in Windows Task Scheduler.
 */
export function queryScheduledTask(taskName, { platform = process.platform, execFn = spawnSync } = {}) {
  const uri = taskUriFor(taskName);
  if (platform !== 'win32') {
    return { ok: false, exists: false, taskUri: uri, platform, reason: 'non_windows_host' };
  }
  const exe = getSchtasksExe();
  try {
    const res = execFn(exe, ['/Query', '/TN', uri, '/XML'], {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
      shell: false,
    });
    if (res?.error) {
      return { ok: false, exists: null, taskUri: uri, error: String(res.error.message || res.error) };
    }
    if (res?.status === 0 && String(res?.stdout || '').includes('<Task')) {
      const xml = String(res.stdout);
      const wakeToRun = /<WakeToRun>\s*true\s*<\/WakeToRun>/i.test(xml);
      const settingsBlock = xml.match(/<Settings>[\s\S]*?<\/Settings>/i)?.[0] || '';
      const enabled = !/<Enabled>\s*false\s*<\/Enabled>/i.test(settingsBlock);
      return {
        ok: true,
        exists: true,
        taskUri: uri,
        wakeToRun,
        enabled,
        xml,
      };
    }
    const stderr = String(res?.stderr || '').trim().slice(0, 300);
    const isNotFound = res?.status === 1 && /cannot find the file|cannot find the path|not found|no such/i.test(stderr);
    if (isNotFound) {
      return { ok: true, exists: false, taskUri: uri, stderr };
    }
    return { ok: false, exists: null, taskUri: uri, error: stderr || `schtasks exited with status ${res?.status}` };
  } catch (err) {
    return {
      ok: false,
      exists: null,
      taskUri: uri,
      error: String(err?.message || err),
    };
  }
}

/**
 * List all BuddyOS scheduled tasks under \BuddyOS\ (read-only).
 */
export function listBuddyOsScheduledTasks({ platform = process.platform, execFn = spawnSync } = {}) {
  if (platform !== 'win32') {
    return { ok: false, tasks: [], platform, reason: 'non_windows_host' };
  }
  const exe = getSchtasksExe();
  try {
    const res = execFn(exe, ['/Query', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      shell: false,
    });
    if (res?.error) {
      return { ok: false, tasks: [], error: String(res.error.message || res.error) };
    }
    if (res?.status !== 0) {
      return { ok: false, tasks: [], error: String(res?.stderr || 'schtasks query failed').trim() };
    }
    const lines = String(res.stdout || '').split(/\r?\n/).filter(Boolean);
    const seen = new Set();
    const tasks = [];
    for (const line of lines) {
      const match = line.match(/^"([^"]+)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"/);
      if (match && match[1].toLowerCase().startsWith('\\buddyos\\') && !seen.has(match[1])) {
        seen.add(match[1]);
        tasks.push({
          taskUri: match[1],
          nextRunTime: match[2],
          status: match[3],
        });
      }
    }
    return { ok: true, tasks };
  } catch (err) {
    return { ok: false, tasks: [], error: String(err?.message || err) };
  }
}

/**
 * Register (or modify when `replace: true`) a real Windows Scheduled Task with WakeToRun=true.
 * STRICT APPROVAL GATE: refuses to touch Windows unless `approved === true`.
 * Verifies the task via `queryScheduledTask()` before returning `registered: true`.
 */
export function registerScheduledTask({
  taskName = 'BuddyOS-Awakening-Prep',
  description = 'BuddyOS independent alarm preparation and awakening service',
  startBoundaryIso,
  command,
  args = '',
  workingDirectory = '',
  weekdays = null,
  approved = false,
  replace = false,
  platform = process.platform,
  execFn = spawnSync,
  tempDir = os.tmpdir(),
} = {}) {
  const safeName = sanitizeName(taskName);
  const uri = taskUriFor(safeName);

  // Always build & validate XML first (catches traversal, invalid dates, UNC paths, NUL bytes)
  const xml = buildTaskSchedulerXml({
    taskName: safeName,
    description,
    startBoundaryIso,
    command,
    args,
    workingDirectory,
    weekdays,
  });

  if (approved !== true) {
    return {
      ok: false,
      registered: false,
      approvalRequired: true,
      taskUri: uri,
      xml,
      message: 'Explicit user approval (approved: true) is required to register a Windows Scheduled Task.',
    };
  }

  if (platform !== 'win32') {
    return {
      ok: false,
      registered: false,
      taskUri: uri,
      platform,
      message: 'Real Windows Task Scheduler registration is only supported on Windows.',
    };
  }

  // Duplicate detection
  const existing = queryScheduledTask(safeName, { platform, execFn });
  if (existing.ok === false) {
    return {
      ok: false,
      registered: false,
      taskUri: uri,
      error: existing.error || 'Could not verify whether task already exists.',
    };
  }
  if (existing.exists && !replace) {
    return {
      ok: false,
      registered: false,
      duplicate: true,
      taskUri: uri,
      existing,
      message: `Task ${uri} already exists. Pass replace: true to modify it.`,
    };
  }

  const tmpXml = path.join(tempDir, `buddyos-task-${process.pid}-${randomBytes(4).toString('hex')}.xml`);
  const exe = getSchtasksExe();
  try {
    fs.writeFileSync(tmpXml, toUtf16LeXmlBuffer(xml), { flag: 'wx', mode: 0o600 });
    const createArgs = ['/Create', '/TN', uri, '/XML', tmpXml];
    if (replace) createArgs.push('/F');

    const res = execFn(exe, createArgs, {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      shell: false,
      env: minimalEnv(),
    });
    if (res?.status !== 0) {
      return {
        ok: false,
        registered: false,
        taskUri: uri,
        error: String(res?.stderr || res?.stdout || `schtasks exited with status ${res?.status}`).trim(),
      };
    }

    // Verify directly with Windows — never assume success without querying back
    const verify = queryScheduledTask(safeName, { platform, execFn });
    if (!verify.exists) {
      return {
        ok: false,
        registered: false,
        taskUri: uri,
        error: 'schtasks /Create returned 0 but verification query could not confirm task existence.',
      };
    }

    const power = probeWindowsPowerCapabilities({ platform, execFn });
    return {
      ok: true,
      registered: true,
      verified: true,
      taskUri: uri,
      wakeToRun: verify.wakeToRun,
      enabled: verify.enabled,
      powerWarnings: power.warnings,
      wakeTimersAllowed: power.wakeTimersAllowed,
    };
  } catch (err) {
    return {
      ok: false,
      registered: false,
      taskUri: uri,
      error: String(err?.message || err),
    };
  } finally {
    try { fs.unlinkSync(tmpXml); } catch {}
  }
}

/**
 * Cancel/delete a BuddyOS Windows Scheduled Task. Requires `approved: true`.
 */
export function cancelScheduledTask(taskName, { approved = false, platform = process.platform, execFn = spawnSync } = {}) {
  const safeName = sanitizeName(taskName);
  const uri = taskUriFor(safeName);

  if (approved !== true) {
    return {
      ok: false,
      deleted: false,
      approvalRequired: true,
      taskUri: uri,
      message: 'Explicit user approval (approved: true) is required to delete a Windows Scheduled Task.',
    };
  }
  if (platform !== 'win32') {
    return { ok: false, deleted: false, taskUri: uri, platform, message: 'Only supported on Windows.' };
  }

  const exe = getSchtasksExe();
  try {
    const res = execFn(exe, ['/Delete', '/TN', uri, '/F'], {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
      shell: false,
    });
    if (res?.status !== 0) {
      return {
        ok: false,
        deleted: false,
        taskUri: uri,
        error: String(res?.stderr || res?.stdout || `schtasks delete exited ${res?.status}`).trim(),
      };
    }
    const verify = queryScheduledTask(safeName, { platform, execFn });
    const confirmedDeleted = verify.ok === true && verify.exists === false;
    return {
      ok: confirmedDeleted,
      deleted: confirmedDeleted,
      verified: confirmedDeleted,
      taskUri: uri,
      ...(confirmedDeleted ? {} : { error: verify.error || 'Could not confirm task deletion.' }),
    };
  } catch (err) {
    return { ok: false, deleted: false, taskUri: uri, error: String(err?.message || err) };
  }
}

/**
 * Verify a list of persisted alarms against Windows Task Scheduler and report drift/missing tasks.
 */
export function reconcileAlarmsWithScheduler(alarms = [], opts = {}) {
  const results = [];
  for (const alarm of alarms) {
    if (!alarm?.enabled) continue;
    const taskName = `BuddyOS-Alarm-${String(alarm.id || '').replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const q = queryScheduledTask(taskName, opts);
    results.push({
      alarmId: alarm.id,
      hhmm: alarm.hhmm,
      taskUri: q.taskUri,
      queryOk: q.ok === true,
      registered: q.ok === true && q.exists === true,
      wakeToRun: q.wakeToRun === true,
      enabled: q.enabled === true,
      needsRegistration: q.ok === true && (!q.exists || !q.wakeToRun || !q.enabled),
      ...(q.ok === false ? { error: q.error || q.reason || 'query_failed' } : {}),
    });
  }
  return results;
}
