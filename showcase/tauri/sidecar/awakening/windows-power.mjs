// BuddyOS Awakening — Windows Power & Task Scheduler Integration (zero dependencies).
// SAFE BY DEFAULT: never creates, modifies, or deletes real Windows Scheduled Tasks
// or modifies system-wide power settings unless explicitly invoked outside tests/dry-run.
// Accurately reports hardware wake capabilities (never falsely promises wake from shutdown).
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const NUL = String.fromCharCode(0);
const XML_CTRL = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;
const ISO_BOUNDARY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

function xmlEscape(value) {
  return String(value ?? '')
    .replace(XML_CTRL, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function toLocalStartBoundary(rawIso) {
  if (!rawIso) {
    const d = new Date(Date.now() + 60_000);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  const s = String(rawIso).trim();
  // If explicitly UTC (ends with Z), convert to local wall-clock time for Windows Task Scheduler
  if (/Z$/i.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }
  }
  return s.replace(/\.\d+$/, '');
}
function sanitizeTaskName(raw) {
  const cleaned = String(raw ?? 'BuddyOS-Awakening-Prep')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'BuddyOS-Awakening-Prep';
}

function validateExecutablePath(raw, label) {
  const s = String(raw ?? '').trim();
  if (!s || s.includes(NUL)) throw new Error(`Invalid ${label}: empty or contains NUL byte.`);
  if (/^\\\\|^\/\//.test(s)) throw new Error(`Invalid ${label}: UNC network paths are not allowed.`);
  if (label === 'command') {
    const base = path.win32.basename(s).toLowerCase();
    const blocked = new Set(['cmd.exe', 'cmd', 'powershell.exe', 'powershell', 'pwsh.exe', 'pwsh', 'mshta.exe', 'wscript.exe', 'cscript.exe', 'rundll32.exe', 'regsvr32.exe', 'bash.exe', 'sh.exe']);
    if (blocked.has(base)) {
      throw new Error(`Invalid command: shell/interpreter '${base}' is not allowed in scheduled tasks.`);
    }
  }
  return s;
}

function getSystemPowerCfgExe() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'powercfg.exe');
}

/**
 * Parse the stdout of `powercfg /a` into an accurate support matrix.
 */
export function parsePowerCfgOutput(text) {
  const raw = String(text ?? '');
  const lower = raw.toLowerCase();

  const availableSection = lower.split(/not available on this system/)[0] || lower;
  const standbyS3 = /standby\s*\(\s*s3\s*\)/.test(availableSection);
  const standbyS0 = /standby\s*\(\s*s0\s+low\s+power\s+idle\s*\)/.test(availableSection);
  const hibernate = /\bhibernate\b/.test(availableSection);
  const fastStartup = /\bfast\s+startup\b/.test(availableSection);

  return {
    awake: { supported: true, method: 'in-process timer + SetThreadExecutionState' },
    locked: { supported: true, method: 'background audio + Windows toast + WakeToRun' },
    sleep: {
      supported: standbyS3 || standbyS0,
      mode: standbyS3 ? 'S3' : standbyS0 ? 'S0 Modern Standby' : 'unsupported',
      method: standbyS3
        ? 'WaitableTimer (fResume=true) / Task Scheduler WakeToRun'
        : standbyS0
          ? 'Modern Standby wake timer (hardware/OEM dependent)'
          : 'none',
    },
    hibernate: {
      supported: hibernate,
      method: hibernate ? 'Task Scheduler WakeToRun (requires RTC wake support)' : 'none',
    },
    shutdown: {
      supported: false,
      method: 'none',
      note: 'Windows software cannot wake a completely shut-down PC (requires BIOS/UEFI RTC alarm or Wake-on-LAN).',
      fastStartupDetected: fastStartup,
    },
    restart: {
      supported: true,
      method: 'Persistent alarm store + restart recovery + Task Scheduler / Run key',
    },
  };
}

/**
 * Probe actual Windows power capabilities using read-only commands (`System32\powercfg.exe /a`).
 * On non-Windows platforms returns an explicit unsupported report.
 */
export function probeWindowsPowerCapabilities({ platform = process.platform, execFn = spawnSync } = {}) {
  if (platform !== 'win32') {
    return {
      platform,
      probedAt: new Date().toISOString(),
      ok: false,
      states: {
        awake: { supported: true, method: 'in-process timer' },
        locked: { supported: true, method: 'background process' },
        sleep: { supported: false, mode: 'unknown', method: 'non-windows host' },
        hibernate: { supported: false, method: 'non-windows host' },
        shutdown: { supported: false, method: 'none', note: 'OS cannot wake from complete shutdown.' },
        restart: { supported: true, method: 'persistent store recovery' },
      },
      wakeTimersAllowed: null,
      warnings: ['Windows power probing is only available on Windows hosts.'],
    };
  }

  const powerCfgExe = getSystemPowerCfgExe();
  const warnings = [];
  let powerCfgText = '';
  try {
    const res = execFn(powerCfgExe, ['/a'], { encoding: 'utf8', timeout: 5000, windowsHide: true, shell: false });
    powerCfgText = String(res?.stdout ?? '');
  } catch (err) {
    warnings.push(`powercfg /a failed: ${err?.message || err}`);
  }

  let wakeTimersAllowed = null;
  try {
    const res = execFn(powerCfgExe, ['/q', 'SCHEME_CURRENT', 'SUB_SLEEP', 'RTCWAKE'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      shell: false,
    });
    const out = String(res?.stdout ?? '');
    const acMatch = out.match(/Current AC Power Setting Index:\s*0x([0-9a-f]+)/i);
    const dcMatch = out.match(/Current DC Power Setting Index:\s*0x([0-9a-f]+)/i);
    if (acMatch || dcMatch) {
      const ac = acMatch ? parseInt(acMatch[1], 16) : null;
      const dc = dcMatch ? parseInt(dcMatch[1], 16) : null;
      wakeTimersAllowed = {
        ac: ac === 1 ? 'enabled' : ac === 2 ? 'important_only' : ac === 0 ? 'disabled' : 'unknown',
        dc: dc === 1 ? 'enabled' : dc === 2 ? 'important_only' : dc === 0 ? 'disabled' : 'unknown',
      };
      if (wakeTimersAllowed.dc === 'disabled') {
        warnings.push('Wake timers on battery (DC) are disabled. Keep the laptop plugged in for reliable sleep wake.');
      }
      if (wakeTimersAllowed.ac === 'disabled') {
        warnings.push('Wake timers on AC power are disabled in Windows Power Options.');
      }
    }
  } catch (err) {
    warnings.push(`Could not query RTCWAKE policy: ${err?.message || err}`);
  }

  const states = parsePowerCfgOutput(powerCfgText);
  if (!powerCfgText.trim()) {
    warnings.push('powercfg /a returned no output; sleep/hibernate capabilities could not be verified.');
  }
  warnings.push('BuddyOS cannot wake a completely shut-down PC via Windows software.');

  return {
    platform,
    probedAt: new Date().toISOString(),
    ok: powerCfgText.trim().length > 0,
    states,
    wakeTimersAllowed,
    warnings,
  };
}

/**
 * Generate a safe Task Scheduler 1.2 XML definition for an alarm preparation trigger.
 * Sanitizes taskName (no URI traversal), validates weekdays strictly, strips XML control chars,
 * rejects NUL/UNC paths, and uses UTF-8 encoding declaration matching JS string output.
 */
export function buildTaskSchedulerXml({
  taskName = 'BuddyOS-Awakening-Prep',
  description = 'BuddyOS independent alarm preparation and awakening service',
  startBoundaryIso,
  command,
  args = '',
  workingDirectory = '',
  weekdays = null,
} = {}) {
  const safeCommand = validateExecutablePath(command, 'command');
  const safeWorkDir = workingDirectory ? validateExecutablePath(workingDirectory, 'workingDirectory') : '';
  const safeArgs = String(args ?? '').replace(XML_CTRL, '');
  if (safeArgs.includes(NUL)) throw new Error('Invalid args: contains NUL byte.');
  const safeName = sanitizeTaskName(taskName);

  const rawBoundary = toLocalStartBoundary(startBoundaryIso);
  if (!ISO_BOUNDARY.test(rawBoundary)) {
    throw new Error('Invalid startBoundaryIso: expected YYYY-MM-DDTHH:MM:SS.');
  }

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const validDays = Array.isArray(weekdays)
    ? [...new Set(weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [];

  const triggerXml = validDays.length > 0 && validDays.length < 7
    ? `<CalendarTrigger>
      <StartBoundary>${xmlEscape(rawBoundary)}</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByWeek>
        <DaysOfWeek>
          ${validDays.map((d) => `<${dayNames[d]} />`).join('\n          ')}
        </DaysOfWeek>
        <WeeksInterval>1</WeeksInterval>
      </ScheduleByWeek>
    </CalendarTrigger>`
    : `<CalendarTrigger>
      <StartBoundary>${xmlEscape(rawBoundary)}</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlEscape(description)}</Description>
    <URI>\\BuddyOS\\${xmlEscape(safeName)}</URI>
  </RegistrationInfo>
  <Triggers>
    ${triggerXml}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <WakeToRun>true</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(safeCommand)}</Command>
      ${safeArgs ? `<Arguments>${xmlEscape(safeArgs)}</Arguments>` : ''}
      ${safeWorkDir ? `<WorkingDirectory>${xmlEscape(safeWorkDir)}</WorkingDirectory>` : ''}
    </Exec>
  </Actions>
</Task>`;
}

/**
 * Build a dry-run registration plan without touching Windows Task Scheduler.
 */
export function buildScheduledTaskPlan(opts = {}) {
  const safeName = sanitizeTaskName(opts.taskName);
  const xml = buildTaskSchedulerXml({ ...opts, taskName: safeName });
  return {
    dryRun: true,
    applied: false,
    taskUri: `\\BuddyOS\\${safeName}`,
    commandPreview: `schtasks /Create /TN "\\BuddyOS\\${safeName}" /XML "<temp-xml>" /F`,
    xml,
    requiresUserApproval: true,
    note: 'Dry-run only. No Windows Scheduled Task was created or modified.',
  };
}
