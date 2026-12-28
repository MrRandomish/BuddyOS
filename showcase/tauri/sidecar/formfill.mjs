// BuddyOS Form-Filling Pipeline: OBSERVE -> IDENTIFY -> PLAN -> EXECUTE -> VERIFY.
// Lightweight, zero-dependency module operating on UIA/DOM control trees from `buddyos-hands`
// or browser automation. Never emits submit, purchase, pay, send, or sign steps.

const SUBMIT_RE = /\b(submit|place order|complete order|confirm order|confirm payment|confirm purchase|pay now|buy now|sign document|e-?sign|send message|publish|delete|unsubscribe)\b/i;
const VALIDATION_RE = /\b(required|invalid|must be|please enter|please select|cannot be empty|error|too short|too long|not a valid)\b/i;

export function normalizeLabel(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[*:\u2022()[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyField(ctrl) {
  const role = String(ctrl.role || '').toLowerCase();
  const label = String(ctrl.label || ctrl.name || '').trim();
  const norm = normalizeLabel(label);
  const raw = String(ctrl.label || ctrl.name || '');
  const required = /\*/.test(raw) || /\brequired\b/i.test(String(ctrl.help || ''));

  if (role === 'button' || role === 'submit') {
    return { kind: SUBMIT_RE.test(norm) ? 'submit_button' : 'button', label, norm, required: false };
  }
  if (role === 'checkbox' || role === 'check box') return { kind: 'checkbox', label, norm, required };
  if (role === 'radio' || role === 'radio button') return { kind: 'radio', label, norm, required };
  if (role === 'combobox' || role === 'combo box' || role === 'select' || role === 'dropdown' || role === 'popup button') {
    return { kind: 'select', label, norm, required };
  }
  if (role === 'date' || /\b(date|dob|birth|deadline|start date|end date)\b/.test(norm)) {
    return { kind: 'date', label, norm, required };
  }
  if (ctrl.password || /\bpassword|passcode|pin\b/.test(norm)) {
    return { kind: 'password', label, norm, required };
  }
  if (/\bemail|e-mail\b/.test(norm)) return { kind: 'email', label, norm, required };
  if (role === 'text area' || role === 'textarea' || /\b(notes|comments|message|bio|description|address)\b/.test(norm)) {
    return { kind: 'textarea', label, norm, required };
  }
  if (/\b(age|qty|quantity|amount|count|number|zip|postal|phone)\b/.test(norm)) return { kind: 'number', label, norm, required };
  if (['field', 'text', 'textbox', 'text field', 'edit', 'document'].includes(role)) {
    return { kind: 'text', label, norm, required };
  }
  return { kind: 'other', label, norm, required };
}

export function extractValidationErrors(texts = []) {
  const out = [];
  for (const line of texts) {
    const t = String(line || '').trim();
    if (t && VALIDATION_RE.test(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** OBSERVE + IDENTIFY */
export function observeForm(controls = [], texts = []) {
  const fields = [];
  const submitButtons = [];
  for (const c of controls) {
    if (c.enabled === false) continue;
    const info = classifyField(c);
    const entry = {
      id: c.id,
      kind: info.kind,
      label: info.label,
      norm: info.norm,
      required: info.required,
      value: c.value ?? '',
      checked: Boolean(c.checked),
      bounds: c.bounds || null,
    };
    if (info.kind === 'submit_button') submitButtons.push(entry);
    else if (['text', 'email', 'password', 'number', 'date', 'textarea', 'checkbox', 'radio', 'select'].includes(info.kind)) {
      fields.push(entry);
    }
  }
  return {
    fields,
    submitButtons,
    validationErrors: extractValidationErrors(texts),
  };
}

function matchScore(fieldNorm, keyNorm) {
  if (!fieldNorm || !keyNorm) return 0;
  if (fieldNorm === keyNorm) return 1.0;
  if (fieldNorm.startsWith(keyNorm) || keyNorm.startsWith(fieldNorm)) return 0.85;
  const fTokens = new Set(fieldNorm.split(' '));
  const kTokens = keyNorm.split(' ').filter(Boolean);
  if (!kTokens.length) return 0;
  const overlap = kTokens.filter((t) => fTokens.has(t)).length;
  return overlap / Math.max(fTokens.size, kTokens.length);
}

/** PLAN — never emits submit/confirm/pay/sign steps. */
export function planFormFill(form, data = {}, { minConfidence = 0.6 } = {}) {
  const steps = [];
  const skipped = [];
  const expected = [];
  const usedIds = new Set();

  for (const [rawKey, val] of Object.entries(data)) {
    const keyNorm = normalizeLabel(rawKey);
    const candidates = form.fields
      .filter((f) => !usedIds.has(f.id) && f.kind !== 'password')
      .map((f) => ({ field: f, score: matchScore(f.norm, keyNorm) }))
      .sort((a, b) => b.score - a.score);

    const best = candidates[0];
    const second = candidates[1];
    if (!best || best.score < minConfidence) {
      skipped.push({ key: rawKey, reason: 'no_confident_match', confidence: best ? best.score : 0 });
      continue;
    }
    if (second && Math.abs(best.score - second.score) < 0.05 && best.score < 1.0) {
      skipped.push({ key: rawKey, reason: 'ambiguous_match', confidence: best.score });
      continue;
    }

    const f = best.field;
    usedIds.add(f.id);

    if (f.kind === 'checkbox') {
      const want = Boolean(val);
      if (f.checked !== want) {
        steps.push({ do: 'click', id: f.id, confidence: best.score, label: f.label });
      }
      expected.push({ id: f.id, label: f.label, kind: f.kind, expected: want });
    } else if (f.kind === 'radio') {
      if (val && !f.checked) {
        steps.push({ do: 'click', id: f.id, confidence: best.score, label: f.label });
      }
      expected.push({ id: f.id, label: f.label, kind: f.kind, expected: Boolean(val) });
    } else if (f.kind === 'select') {
      steps.push({ do: 'choose', id: f.id, option: String(val), confidence: best.score, label: f.label });
      expected.push({ id: f.id, label: f.label, kind: f.kind, expected: String(val) });
    } else {
      steps.push({ do: 'fill', id: f.id, text: String(val), confidence: best.score, label: f.label });
      expected.push({ id: f.id, label: f.label, kind: f.kind, expected: String(val) });
    }
  }

  return {
    steps,
    expected,
    skipped,
    blockedSubmit: form.submitButtons.map((b) => b.label || 'Submit'),
    requiresConfirmationToSubmit: form.submitButtons.length > 0,
  };
}

/** VERIFY */
export function verifyFormFill(plan, afterControls = [], afterTexts = []) {
  const byId = new Map(afterControls.map((c) => [c.id, c]));
  const verified = [];
  const mismatches = [];

  for (const item of plan.expected) {
    const cur = byId.get(item.id);
    if (!cur) {
      mismatches.push({ ...item, actual: null, reason: 'control_missing' });
      continue;
    }
    if (item.kind === 'checkbox' || item.kind === 'radio') {
      const actual = Boolean(cur.checked);
      if (actual === item.expected) verified.push({ ...item, actual });
      else mismatches.push({ ...item, actual, reason: 'state_mismatch' });
    } else {
      const actual = String(cur.value ?? '');
      if (normalizeLabel(actual) === normalizeLabel(item.expected)) verified.push({ ...item, actual });
      else mismatches.push({ ...item, actual, reason: 'value_mismatch' });
    }
  }

  const validationErrors = extractValidationErrors(afterTexts);
  return {
    ok: mismatches.length === 0 && validationErrors.length === 0,
    verified,
    mismatches,
    skipped: plan.skipped,
    blockedSubmit: plan.blockedSubmit,
    validationErrors,
  };
}
