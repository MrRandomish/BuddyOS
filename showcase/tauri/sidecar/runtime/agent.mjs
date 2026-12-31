// BuddyOS-native agent execution loop (Phase M4).
// Reuses runtime/lifecycle.mjs, runtime/streaming.mjs, runtime/schema.mjs,
// runtime/errors.mjs, runtime/redact.mjs, and MCP security helpers from
// runtime/mcp.mjs. Zero dependency on @kenkaiiii/*.

import crypto from 'node:crypto';
import { AgentLifecycle, LifecycleState } from './lifecycle.mjs';
import { createEventStream } from './streaming.mjs';
import { resolveToolSchema } from './schema.mjs';
import { ProviderError, serializeError } from './errors.mjs';
import { redactText, redactValue } from './redact.mjs';
import { classifyToolRisk, wrapUntrustedMcpOutput } from './mcp.mjs';

const DEFAULT_MAX_TURNS = 12;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_TOOL_TIMEOUT_MS = 30_000;
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function makeAbortError(reason = 'Cancelled') {
  if (reason instanceof Error && isAbortError(reason)) return reason;
  const err = new Error(reason instanceof Error ? reason.message : String(reason ?? 'Cancelled'));
  err.name = 'AbortError';
  return err;
}

function linkAbortSignals(signalA, signalB) {
  const controller = new AbortController();
  const onAbortA = () => controller.abort(makeAbortError(signalA.reason));
  const onAbortB = () => controller.abort(makeAbortError(signalB.reason));

  if (signalA?.aborted) {
    controller.abort(makeAbortError(signalA.reason));
  } else if (signalB?.aborted) {
    controller.abort(makeAbortError(signalB.reason));
  } else {
    signalA?.addEventListener('abort', onAbortA, { once: true });
    signalB?.addEventListener('abort', onAbortB, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup() {
      signalA?.removeEventListener('abort', onAbortA);
      signalB?.removeEventListener('abort', onAbortB);
    },
  };
}

function defaultIsRetryableError(err) {
  if (!err || isAbortError(err)) return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  if (err instanceof ProviderError) {
    if (err.statusCode === undefined) return true;
    return RETRYABLE_HTTP_STATUS.has(err.statusCode);
  }
  if (typeof err.statusCode === 'number') {
    return RETRYABLE_HTTP_STATUS.has(err.statusCode);
  }
  const code = String(err.code ?? '');
  if (/^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|EPIPE)$/.test(code)) return true;
  const msg = String(err.message ?? '');
  return /\b(timeout|temporarily unavailable|rate limit|overloaded|try again|network error)\b/i.test(msg);
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError(signal.reason));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError(signal.reason));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function validateJsonSchemaValue(value, schema, pathLabel = 'args') {
  if (!schema || typeof schema !== 'object') return [];
  const errors = [];
  const expectedType = schema.type;

  if (expectedType) {
    const typeOk =
      (expectedType === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value)) ||
      (expectedType === 'array' && Array.isArray(value)) ||
      (expectedType === 'string' && typeof value === 'string') ||
      (expectedType === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
      (expectedType === 'integer' && typeof value === 'number' && Number.isInteger(value)) ||
      (expectedType === 'boolean' && typeof value === 'boolean') ||
      (expectedType === 'null' && value === null);
    if (!typeOk) {
      errors.push(`${pathLabel}: expected ${expectedType}`);
      return errors;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${pathLabel}: must be one of ${JSON.stringify(schema.enum)}`);
  }

  if (expectedType === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required) {
      if (!(key in value) || value[key] === undefined) {
        errors.push(`${pathLabel}.${key}: is required`);
      }
    }
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    for (const [key, val] of Object.entries(value)) {
      if (key in props) {
        errors.push(...validateJsonSchemaValue(val, props[key], `${pathLabel}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${pathLabel}.${key}: unexpected property`);
      }
    }
  }

  if (expectedType === 'array' && Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      errors.push(...validateJsonSchemaValue(value[i], schema.items, `${pathLabel}[${i}]`));
    }
  }

  return errors;
}

function validateToolArgs(tool, rawArgs) {
  const args = rawArgs === undefined ? {} : rawArgs;

  if (tool.parameters && typeof tool.parameters.safeParse === 'function') {
    const parsed = tool.parameters.safeParse(args);
    if (!parsed.success) {
      const details = parsed.error?.issues
        ? parsed.error.issues.map((i) => `${i.path?.join('.') || 'args'}: ${i.message}`).join('; ')
        : String(parsed.error?.message ?? 'schema validation failed');
      return { ok: false, error: details };
    }
    return { ok: true, value: parsed.data };
  }

  const schema = tool.rawInputSchema;
  if (schema && typeof schema === 'object') {
    const errors = validateJsonSchemaValue(args, schema, 'args');
    if (errors.length > 0) {
      return { ok: false, error: errors.join('; ') };
    }
    return { ok: true, value: args };
  }

  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, error: 'args: expected object' };
  }
  return { ok: true, value: args };
}

function formatToolResultText(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function defaultRequiresApproval(tool) {
  if (tool.source === 'mcp') return true;
  if (tool.requiresApproval === true) return true;
  if (tool.risk === 'high' || tool.risk === 'medium') return true;
  return classifyToolRisk(tool).requiresApproval;
}

function normalizeProviderCall(provider) {
  if (typeof provider === 'function') return provider;
  if (provider && typeof provider.complete === 'function') {
    return (req) => provider.complete(req);
  }
  if (provider && typeof provider.generate === 'function') {
    return (req) => provider.generate(req);
  }
  throw new TypeError('NativeAgent requires a provider function or an object with complete()/generate().');
}

function extractToolArgs(call) {
  if (call.args !== undefined) return call.args;
  if (call.input !== undefined) return call.input;
  if (call.arguments !== undefined) {
    if (typeof call.arguments === 'string') {
      try {
        return JSON.parse(call.arguments);
      } catch {
        return { __invalidJson: call.arguments };
      }
    }
    return call.arguments;
  }
  return {};
}

async function runWithTimeout(fn, timeoutMs, signal) {
  if (signal?.aborted) {
    throw makeAbortError(signal.reason);
  }

  let timer = null;
  let onAbort = null;
  let timedOut = false;

  const racePromises = [Promise.resolve().then(() => fn())];

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    racePromises.push(
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          const err = new Error(`Tool execution timed out after ${timeoutMs}ms.`);
          err.name = 'TimeoutError';
          reject(err);
        }, timeoutMs);
      }),
    );
  }

  if (signal) {
    racePromises.push(
      new Promise((_, reject) => {
        onAbort = () => reject(makeAbortError(signal.reason));
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    );
  }

  try {
    return await Promise.race(racePromises);
  } catch (err) {
    if (timedOut) {
      err.timedOut = true;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function normalizeTools(tools) {
  const map = new Map();
  if (!tools) return map;
  const iterable = tools instanceof Map ? tools.values() : tools;
  for (const tool of iterable) {
    if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name) {
      throw new TypeError('Each tool must be an object with a non-empty string name.');
    }
    if (typeof tool.execute !== 'function') {
      throw new TypeError(`Tool "${tool.name}" must define an execute() function.`);
    }
    map.set(tool.name, tool);
  }
  return map;
}

/**
 * BuddyOS-native agent runtime with explicit lifecycle states, bounded turns
 * and retries, streaming event output, tool schema validation, fail-closed
 * permissions for risky/external MCP tools, session persistence, and untrusted
 * MCP output boundary framing.
 */
export class NativeAgent {
  constructor({
    provider,
    tools = [],
    systemPrompt = '',
    maxTurns = DEFAULT_MAX_TURNS,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelayMs = 0,
    toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
    checkPermission = undefined,
    sessions = undefined,
    sessionId = undefined,
    redactOptions = undefined,
    isRetryableError = defaultIsRetryableError,
    streamHighWaterMark = 64,
    streamMaxBuffer = 1024,
    clock = () => Date.now(),
  } = {}) {
    this._callProvider = normalizeProviderCall(provider);
    this._tools = normalizeTools(tools);
    this._systemPrompt = typeof systemPrompt === 'string' ? systemPrompt : '';
    this._retryDelayMs = retryDelayMs;
    this._toolTimeoutMs = toolTimeoutMs;
    this._checkPermission = typeof checkPermission === 'function' ? checkPermission : null;
    this._sessions = sessions ?? null;
    this._defaultSessionId = sessionId ?? null;
    this._redactOptions = redactOptions;
    this._isRetryableError = isRetryableError;
    this._streamHighWaterMark = streamHighWaterMark;
    this._streamMaxBuffer = streamMaxBuffer;
    this._clock = clock;

    this._lifecycle = new AgentLifecycle({
      maxTurns,
      maxRetries,
      clock,
    });
    this._cancelController = new AbortController();
  }

  get lifecycle() {
    return this._lifecycle;
  }

  get state() {
    return this._lifecycle.state;
  }

  getToolDefinitions() {
    const defs = [];
    for (const tool of this._tools.values()) {
      const hasSchema = tool.rawInputSchema !== undefined || tool.parameters !== undefined;
      const inputSchema = hasSchema
        ? resolveToolSchema(tool)
        : { type: 'object', properties: {} };
      defs.push({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema,
        source: tool.source ?? 'local',
      });
    }
    return defs;
  }

  cancel(reason = 'Cancelled by caller') {
    if (!this._cancelController.signal.aborted) {
      this._cancelController.abort(makeAbortError(reason));
    }
    return this._lifecycle.cancel(reason);
  }

  _redactMessage(text) {
    return redactText(String(text ?? ''), this._redactOptions);
  }

  async _evaluatePermission(tool, args, ctx) {
    if (this._checkPermission) {
      try {
        const decision = await this._checkPermission(tool, args, ctx);
        if (typeof decision === 'boolean') {
          return {
            allowed: decision,
            reason: decision ? '' : `Permission denied for tool "${tool.name}".`,
          };
        }
        if (decision && typeof decision === 'object') {
          return {
            allowed: decision.allowed === true,
            reason: decision.reason
              ? this._redactMessage(decision.reason)
              : decision.allowed === true
                ? ''
                : `Permission denied for tool "${tool.name}".`,
          };
        }
        // Fail-closed for unexpected callback return values.
        return { allowed: false, reason: `Permission denied for tool "${tool.name}" (invalid decision).` };
      } catch (err) {
        return {
          allowed: false,
          reason: `Permission check failed for tool "${tool.name}": ${this._redactMessage(err?.message ?? err)}`,
        };
      }
    }

    // Default fail-closed for risky or external MCP tools when no callback is provided.
    if (defaultRequiresApproval(tool)) {
      const kind = tool.source === 'mcp' ? 'external MCP tool' : 'risky tool';
      return {
        allowed: false,
        reason: `Permission denied by default for ${kind} "${tool.name}".`,
      };
    }

    return { allowed: true, reason: '' };
  }

  _buildInitialMessages(input, { sessionId, messages }) {
    let history = [];
    if (Array.isArray(messages)) {
      history = messages.map((m) => ({ ...m }));
    } else if (this._sessions && sessionId) {
      const restored = this._sessions.load(sessionId) ?? this._sessions.get(sessionId);
      if (restored && Array.isArray(restored.messages)) {
        history = restored.messages.map((m) => ({ ...m }));
      }
    }

    if (this._systemPrompt && history[0]?.role !== 'system') {
      history.unshift({ role: 'system', content: this._systemPrompt });
    }

    const userMsg = typeof input === 'string'
      ? { role: 'user', content: input }
      : { role: 'user', ...input };

    history.push(userMsg);
    return { history, userMsg };
  }

  _persistSession(sessionId, messages) {
    if (!this._sessions || !sessionId) return;
    this._sessions.setMessages(sessionId, messages);
    if (this._sessions.dir) {
      this._sessions.save(sessionId);
    }
  }

  /**
   * Execute a run and return `{ stream, result }`.
   * `stream` yields canonical events (`text_delta`, `tool_start`, `tool_end`,
   * `turn_end`, `error`, `done`). `result` resolves when the run completes.
   */
  runStream(input, { signal = undefined, sessionId = this._defaultSessionId, messages = undefined } = {}) {
    if (this._lifecycle.isTerminal) {
      this._lifecycle.reset('new_run');
      this._cancelController = new AbortController();
    }

    const linked = linkAbortSignals(signal, this._cancelController.signal);
    const stream = createEventStream({
      signal: linked.signal,
      highWaterMark: this._streamHighWaterMark,
      maxBuffer: this._streamMaxBuffer,
      onClose: () => {
        if (!this._lifecycle.isTerminal) {
          this.cancel('Stream closed');
        }
      },
    });

    const toolDefs = this.getToolDefinitions();
    const { history } = this._buildInitialMessages(input, { sessionId, messages });

    const executeLoop = async () => {
      let lastText = '';
      try {
        if (linked.signal.aborted) {
          this._lifecycle.cancel('Cancelled before start');
          stream.push('done', {
            status: LifecycleState.CANCELLED,
            text: '',
            turns: this._lifecycle.turns,
            retries: this._lifecycle.retries,
            sessionId,
          });
          return {
            status: LifecycleState.CANCELLED,
            cancelled: true,
            text: '',
            messages: history,
            turns: this._lifecycle.turns,
            retries: this._lifecycle.retries,
            sessionId,
          };
        }

        this._lifecycle.transition(LifecycleState.PLANNING, 'start_run');

        while (true) {
          if (linked.signal.aborted) {
            this._lifecycle.cancel('Cancelled by signal');
            stream.push('done', {
              status: LifecycleState.CANCELLED,
              text: lastText,
              turns: this._lifecycle.turns,
              retries: this._lifecycle.retries,
              sessionId,
            });
            return {
              status: LifecycleState.CANCELLED,
              cancelled: true,
              text: lastText,
              messages: history,
              turns: this._lifecycle.turns,
              retries: this._lifecycle.retries,
              sessionId,
            };
          }

          const turn = this._lifecycle.nextTurn(`turn_${this._lifecycle.turns + 1}`);
          let streamedText = '';
          let emittedDelta = false;

          const emitDelta = (chunk) => {
            if (typeof chunk !== 'string' || chunk.length === 0) return;
            emittedDelta = true;
            streamedText += chunk;
            stream.push('text_delta', { turn, delta: chunk });
          };

          // Provider call with bounded retries.
          let response;
          while (true) {
            try {
              response = await this._callProvider({
                messages: history.map((m) => ({ ...m })),
                tools: toolDefs,
                turn,
                signal: linked.signal,
                systemPrompt: this._systemPrompt,
                sessionId,
                emitDelta,
              });
              break;
            } catch (err) {
              if (isAbortError(err) || linked.signal.aborted) {
                this._lifecycle.cancel('Cancelled during provider call');
                stream.push('done', {
                  status: LifecycleState.CANCELLED,
                  text: lastText,
                  turns: this._lifecycle.turns,
                  retries: this._lifecycle.retries,
                  sessionId,
                });
                return {
                  status: LifecycleState.CANCELLED,
                  cancelled: true,
                  text: lastText,
                  messages: history,
                  turns: this._lifecycle.turns,
                  retries: this._lifecycle.retries,
                  sessionId,
                };
              }

              if (!this._isRetryableError(err)) {
                throw err;
              }

              // Throws and transitions lifecycle to FAILED if maxRetries is exceeded.
              this._lifecycle.recordRetry(`provider_retry_${this._lifecycle.retries + 1}`);
              if (this._retryDelayMs > 0) {
                await sleep(this._retryDelayMs, linked.signal);
              }
            }
          }

          const assistantText = typeof response?.text === 'string'
            ? response.text
            : streamedText;

          if (!emittedDelta && assistantText.length > 0) {
            stream.push('text_delta', { turn, delta: assistantText });
          }

          lastText = assistantText;
          const toolCalls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];

          const assistantMsg = {
            role: 'assistant',
            content: assistantText,
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
          };
          history.push(assistantMsg);

          if (toolCalls.length === 0) {
            stream.push('turn_end', { turn, text: assistantText, toolCallCount: 0 });
            this._persistSession(sessionId, history);
            this._lifecycle.transition(LifecycleState.COMPLETED, 'final_response');
            stream.push('done', {
              status: LifecycleState.COMPLETED,
              text: assistantText,
              turns: this._lifecycle.turns,
              retries: this._lifecycle.retries,
              sessionId,
            });
            return {
              status: LifecycleState.COMPLETED,
              cancelled: false,
              text: assistantText,
              messages: history,
              turns: this._lifecycle.turns,
              retries: this._lifecycle.retries,
              sessionId,
            };
          }

          this._lifecycle.transition(LifecycleState.EXECUTING, `execute_tools_turn_${turn}`);

          for (const rawCall of toolCalls) {
            if (linked.signal.aborted) {
              this._lifecycle.cancel('Cancelled before tool execution');
              stream.push('done', {
                status: LifecycleState.CANCELLED,
                text: lastText,
                turns: this._lifecycle.turns,
                retries: this._lifecycle.retries,
                sessionId,
              });
              return {
                status: LifecycleState.CANCELLED,
                cancelled: true,
                text: lastText,
                messages: history,
                turns: this._lifecycle.turns,
                retries: this._lifecycle.retries,
                sessionId,
              };
            }

            const callId = rawCall?.id || `call_${crypto.randomBytes(4).toString('hex')}`;
            const toolName = String(rawCall?.name ?? '');
            const tool = this._tools.get(toolName);
            const rawArgs = extractToolArgs(rawCall ?? {});
            const source = tool?.source ?? 'local';
            const untrusted = source === 'mcp';

            if (!tool) {
              const errMsg = `Unknown tool: "${toolName}".`;
              stream.push('tool_start', { turn, callId, name: toolName, args: redactValue(rawArgs, this._redactOptions), source, untrusted });
              stream.push('tool_end', { turn, callId, name: toolName, ok: false, error: errMsg, durationMs: 0, source, untrusted });
              history.push({ role: 'tool', toolCallId: callId, name: toolName, content: errMsg, isError: true, source });
              continue;
            }

            const validation = validateToolArgs(tool, rawArgs);
            if (!validation.ok) {
              const errMsg = `Invalid tool arguments for "${toolName}": ${this._redactMessage(validation.error)}`;
              stream.push('tool_start', { turn, callId, name: toolName, args: redactValue(rawArgs, this._redactOptions), source, untrusted });
              stream.push('tool_end', { turn, callId, name: toolName, ok: false, error: errMsg, durationMs: 0, source, untrusted });
              history.push({ role: 'tool', toolCallId: callId, name: toolName, content: errMsg, isError: true, source });
              continue;
            }

            const validatedArgs = validation.value;
            const permission = await this._evaluatePermission(tool, validatedArgs, {
              turn,
              callId,
              signal: linked.signal,
              sessionId,
            });
            if (!permission.allowed) {
              const errMsg = permission.reason || `Permission denied for tool "${toolName}".`;
              stream.push('tool_start', { turn, callId, name: toolName, args: redactValue(validatedArgs, this._redactOptions), source, untrusted });
              stream.push('tool_end', { turn, callId, name: toolName, ok: false, denied: true, error: errMsg, durationMs: 0, source, untrusted });
              history.push({ role: 'tool', toolCallId: callId, name: toolName, content: errMsg, isError: true, denied: true, source });
              continue;
            }

            stream.push('tool_start', { turn, callId, name: toolName, args: redactValue(validatedArgs, this._redactOptions), source, untrusted });
            this._lifecycle.transition(LifecycleState.WAITING_FOR_TOOL, `tool:${toolName}`);
            const startedAt = this._clock();

            try {
              const timeoutMs = tool.timeoutMs ?? this._toolTimeoutMs;
              const rawResult = await runWithTimeout(
                () => tool.execute(validatedArgs, { signal: linked.signal, callId, tool, turn, sessionId }),
                timeoutMs,
                linked.signal,
              );
              const durationMs = Math.max(0, this._clock() - startedAt);
              const formatted = formatToolResultText(rawResult);
              const finalContent = untrusted
                ? wrapUntrustedMcpOutput(tool.serverName || 'mcp', tool.rawName || tool.name, formatted)
                : formatted;

              stream.push('tool_end', {
                turn,
                callId,
                name: toolName,
                ok: true,
                result: finalContent,
                durationMs,
                source,
                untrusted,
              });
              history.push({
                role: 'tool',
                toolCallId: callId,
                name: toolName,
                content: finalContent,
                source,
                ...(untrusted ? { untrusted: true } : {}),
              });
              this._lifecycle.transition(LifecycleState.EXECUTING, `tool_done:${toolName}`);
            } catch (err) {
              const durationMs = Math.max(0, this._clock() - startedAt);
              if (isAbortError(err) || linked.signal.aborted) {
                this._lifecycle.cancel(`Cancelled during tool "${toolName}"`);
                stream.push('tool_end', {
                  turn,
                  callId,
                  name: toolName,
                  ok: false,
                  cancelled: true,
                  error: 'Tool execution cancelled.',
                  durationMs,
                  source,
                  untrusted,
                });
                stream.push('done', {
                  status: LifecycleState.CANCELLED,
                  text: lastText,
                  turns: this._lifecycle.turns,
                  retries: this._lifecycle.retries,
                  sessionId,
                });
                return {
                  status: LifecycleState.CANCELLED,
                  cancelled: true,
                  text: lastText,
                  messages: history,
                  turns: this._lifecycle.turns,
                  retries: this._lifecycle.retries,
                  sessionId,
                };
              }

              const serialized = serializeError(err, this._redactOptions);
              const errMsg = serialized.message || `Tool "${toolName}" failed.`;
              stream.push('tool_end', {
                turn,
                callId,
                name: toolName,
                ok: false,
                timedOut: Boolean(err?.timedOut),
                error: errMsg,
                durationMs,
                source,
                untrusted,
              });
              history.push({
                role: 'tool',
                toolCallId: callId,
                name: toolName,
                content: errMsg,
                isError: true,
                source,
                ...(untrusted ? { untrusted: true } : {}),
              });
              this._lifecycle.transition(LifecycleState.EXECUTING, `tool_error:${toolName}`);
            }
          }

          stream.push('turn_end', { turn, text: assistantText, toolCallCount: toolCalls.length });
          this._persistSession(sessionId, history);
          this._lifecycle.transition(LifecycleState.PLANNING, `after_turn_${turn}`);
        }
      } catch (err) {
        if (this._lifecycle.state !== LifecycleState.FAILED && (isAbortError(err) || linked.signal.aborted)) {
          this._lifecycle.cancel('Cancelled');
          stream.push('done', {
            status: LifecycleState.CANCELLED,
            text: lastText,
            turns: this._lifecycle.turns,
            retries: this._lifecycle.retries,
            sessionId,
          });
          return {
            status: LifecycleState.CANCELLED,
            cancelled: true,
            text: lastText,
            messages: history,
            turns: this._lifecycle.turns,
            retries: this._lifecycle.retries,
            sessionId,
          };
        }

        const serialized = serializeError(err, this._redactOptions);
        if (!this._lifecycle.isTerminal) {
          this._lifecycle.fail(new Error(serialized.message), serialized.message);
        }
        stream.push('error', { error: serialized });
        stream.push('done', {
          status: LifecycleState.FAILED,
          text: lastText,
          error: serialized,
          turns: this._lifecycle.turns,
          retries: this._lifecycle.retries,
          sessionId,
        });
        return {
          status: LifecycleState.FAILED,
          cancelled: false,
          text: lastText,
          error: serialized,
          messages: history,
          turns: this._lifecycle.turns,
          retries: this._lifecycle.retries,
          sessionId,
        };
      } finally {
        linked.cleanup();
      }
    };

    const result = executeLoop();
    return { stream, result };
  }

  /**
   * Execute a run to completion, optionally forwarding events to `onEvent`.
   */
  async run(input, options = {}) {
    const { onEvent = undefined, ...streamOpts } = options;
    const { stream, result } = this.runStream(input, streamOpts);
    const events = [];
    for await (const event of stream) {
      events.push(event);
      if (typeof onEvent === 'function') {
        onEvent(event);
      }
    }
    const final = await result;
    return { ...final, events };
  }
}

export function createNativeAgent(options = {}) {
  return new NativeAgent(options);
}
