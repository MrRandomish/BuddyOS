// Tests for the BuddyOS OBSERVE -> IDENTIFY -> PLAN -> EXECUTE -> VERIFY form-filling pipeline.
import assert from 'node:assert/strict';
import { classifyField, observeForm, planFormFill, verifyFormFill } from '../formfill.mjs';

const controls = [
  { id: 1, role: 'field', label: 'Full name *', value: '', enabled: true },
  { id: 2, role: 'field', label: 'Email address *', value: '', enabled: true },
  { id: 3, role: 'combobox', label: 'Country', value: '', enabled: true },
  { id: 4, role: 'date', label: 'Start date', value: '', enabled: true },
  { id: 5, role: 'checkbox', label: 'Subscribe to updates', checked: false, enabled: true },
  { id: 6, role: 'radio', label: 'Standard plan', checked: false, enabled: true },
  { id: 7, role: 'field', label: 'Password', password: true, value: '', enabled: true },
  { id: 8, role: 'button', label: 'Submit application', enabled: true },
];

// 1. OBSERVE & IDENTIFY
const form = observeForm(controls, ['Invalid email format']);
assert.equal(form.fields.length, 7);
assert.equal(form.submitButtons.length, 1);
assert.equal(form.fields.find((f) => f.id === 1).required, true);
assert.equal(form.fields.find((f) => f.id === 2).kind, 'email');
assert.equal(form.fields.find((f) => f.id === 3).kind, 'select');
assert.equal(form.fields.find((f) => f.id === 4).kind, 'date');
assert.equal(form.fields.find((f) => f.id === 5).kind, 'checkbox');
assert.equal(form.fields.find((f) => f.id === 6).kind, 'radio');
assert.equal(form.fields.find((f) => f.id === 7).kind, 'password');
assert.deepEqual(form.validationErrors, ['Invalid email format']);

// 2. PLAN — never emits submit, never fills password fields
const plan = planFormFill(form, {
  'Full name': 'Asha Rao',
  'Email address': 'asha@example.com',
  Country: 'India',
  'Start date': '2027-01-15',
  'Subscribe to updates': true,
  'Standard plan': true,
  Password: 'should-never-be-filled',
  'Nonexistent field': 'ignored',
});
assert.equal(plan.steps.length, 6);
assert.equal(plan.steps.some((s) => s.id === 8), false, 'submit button must never be clicked');
assert.equal(plan.steps.some((s) => s.id === 7), false, 'password field must never be auto-filled');
assert.deepEqual(plan.blockedSubmit, ['Submit application']);
assert.equal(plan.requiresConfirmationToSubmit, true);
assert.equal(plan.skipped.length, 2);

// 3. VERIFY — all values match, no validation errors
const afterOk = [
  { id: 1, value: 'Asha Rao' },
  { id: 2, value: 'asha@example.com' },
  { id: 3, value: 'India' },
  { id: 4, value: '2027-01-15' },
  { id: 5, checked: true },
  { id: 6, checked: true },
];
const vOk = verifyFormFill(plan, afterOk, []);
assert.equal(vOk.ok, true);
assert.equal(vOk.verified.length, 6);
assert.equal(vOk.mismatches.length, 0);

// 4. VERIFY — detects mismatch + validation error
const afterBad = afterOk.map((c) => (c.id === 2 ? { id: 2, value: 'not-an-email' } : c));
const vBad = verifyFormFill(plan, afterBad, ['Please enter a valid email address']);
assert.equal(vBad.ok, false);
assert.equal(vBad.mismatches.length, 1);
assert.equal(vBad.validationErrors.length, 1);

// 5. Risky button classification
assert.equal(classifyField({ role: 'button', label: 'Place order' }).kind, 'submit_button');
assert.equal(classifyField({ role: 'button', label: 'Confirm payment' }).kind, 'submit_button');
assert.equal(classifyField({ role: 'button', label: 'Save draft' }).kind, 'button');

console.log('FORMFILL_TESTS_OK');
