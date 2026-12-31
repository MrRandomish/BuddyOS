// BuddyOS-native tool JSON schema resolution (drop-in replacement for @kenkaiiii/gg-ai resolveToolSchema).
// Uses Zod 4's built-in z.toJSONSchema(). Zero dependency on @kenkaiiii/* packages.

import { z } from 'zod';

const schemaCache = new WeakMap();

function stripNoOpKeywords(node) {
  if (Array.isArray(node)) return node.map(stripNoOpKeywords);
  if (node === null || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'maximum' && value === Number.MAX_SAFE_INTEGER) continue;
    if (key === 'minimum' && value === Number.MIN_SAFE_INTEGER) continue;
    if (key === 'additionalProperties' && value === false) continue;
    out[key] = stripNoOpKeywords(value);
  }
  return out;
}

function normalizeRootForAnthropic(schema) {
  const branches = schema.oneOf ?? schema.anyOf;
  if (!Array.isArray(branches) || branches.length === 0) {
    return schema;
  }
  const allObjects = branches.every((b) => b && typeof b === 'object' && b.type === 'object');
  if (!allObjects) {
    return { type: 'object', ...schema };
  }
  const mergedProps = {};
  const requiredCounts = {};
  const enumCandidate = {};
  const everyBranchHas = {};
  for (const branch of branches) {
    const props = branch.properties ?? {};
    const required = Array.isArray(branch.required) ? branch.required : [];
    for (const [key, prop] of Object.entries(props)) {
      everyBranchHas[key] = (everyBranchHas[key] ?? 0) + 1;
      mergedProps[key] = { ...mergedProps[key], ...prop };
      if (prop && typeof prop === 'object' && 'const' in prop) {
        enumCandidate[key] = enumCandidate[key] ?? new Set();
        enumCandidate[key].add(prop.const);
      }
    }
    for (const r of required) {
      requiredCounts[r] = (requiredCounts[r] ?? 0) + 1;
    }
  }
  for (const [key, values] of Object.entries(enumCandidate)) {
    if (everyBranchHas[key] === branches.length && values.size > 1) {
      const { const: _const, ...rest } = mergedProps[key];
      mergedProps[key] = { ...rest, enum: [...values] };
    }
  }
  const required = Object.entries(requiredCounts)
    .filter(([, count]) => count === branches.length)
    .map(([key]) => key);
  const {
    oneOf: _o,
    anyOf: _a,
    allOf: _all,
    type: _t,
    properties: _p,
    required: _r,
    ...meta
  } = schema;
  const out = {
    ...meta,
    type: 'object',
    properties: mergedProps,
  };
  if (required.length > 0) {
    out.required = required;
  }
  return out;
}

/**
 * Convert a Zod schema to a normalized JSON Schema compatible with LLM tool definitions.
 * Results are cached per schema instance via WeakMap.
 */
export function zodToJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') {
    throw new TypeError('Invalid tool parameter schema: expected a Zod schema object.');
  }
  const cached = schemaCache.get(schema);
  if (cached) return cached;
  let jsonSchema;
  try {
    jsonSchema = z.toJSONSchema(schema);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TypeError(`Failed to convert Zod schema to JSON Schema: ${msg}`, { cause: err });
  }
  if (!jsonSchema || typeof jsonSchema !== 'object' || Array.isArray(jsonSchema)) {
    throw new TypeError('Converted tool schema must be a plain JSON object.');
  }
  const { $schema: _schema, ...rest } = jsonSchema;
  const normalized = normalizeRootForAnthropic(stripNoOpKeywords(rest));
  schemaCache.set(schema, normalized);
  return normalized;
}

/**
 * Resolve a tool's model-facing JSON Schema.
 * `rawInputSchema` takes precedence over `parameters` (matching `@kenkaiiii/gg-ai`).
 * Ensures `properties: {}` when `type === 'object'` and `properties` is undefined.
 */
export function resolveToolSchema(tool) {
  if (!tool || typeof tool !== 'object') {
    throw new TypeError('Invalid tool definition: expected an object.');
  }

  let schema;
  if (tool.rawInputSchema !== undefined) {
    if (!tool.rawInputSchema || typeof tool.rawInputSchema !== 'object' || Array.isArray(tool.rawInputSchema)) {
      throw new TypeError(`Invalid rawInputSchema for tool "${tool.name ?? 'unknown'}": expected a plain object.`);
    }
    schema = tool.rawInputSchema;
  } else if (tool.parameters !== undefined) {
    schema = zodToJsonSchema(tool.parameters);
  } else {
    throw new TypeError(`Tool "${tool.name ?? 'unknown'}" must define either rawInputSchema or parameters.`);
  }

  if (schema.type === 'object' && schema.properties === undefined) {
    return { ...schema, properties: {} };
  }
  return schema;
}
