// Explicit 8-state agent lifecycle machine for the BuddyOS native runtime.
// Zero external dependencies. Enforces legal transitions, bounded turn/retry
// counters, AbortController cancellation, bounded timestamped history, and
// safe subscriber notifications.

export const LifecycleState = Object.freeze({
  IDLE: 'idle',
  PLANNING: 'planning',
  EXECUTING: 'executing',
  WAITING_FOR_TOOL: 'waiting_for_tool',
  WAITING_FOR_USER: 'waiting_for_user',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

export const LIFECYCLE_STATES = Object.freeze(Object.values(LifecycleState));

export const TERMINAL_STATES = Object.freeze([
  LifecycleState.COMPLETED,
  LifecycleState.FAILED,
  LifecycleState.CANCELLED,
]);

const TERMINAL_SET = new Set(TERMINAL_STATES);

export const TRANSITIONS = Object.freeze({
  [LifecycleState.IDLE]: Object.freeze([
    LifecycleState.PLANNING,
    LifecycleState.CANCELLED,
  ]),
  [LifecycleState.PLANNING]: Object.freeze([
    LifecycleState.EXECUTING,
    LifecycleState.WAITING_FOR_TOOL,
    LifecycleState.WAITING_FOR_USER,
    LifecycleState.COMPLETED,
    LifecycleState.FAILED,
    LifecycleState.CANCELLED,
  ]),
  [LifecycleState.EXECUTING]: Object.freeze([
    LifecycleState.PLANNING,
    LifecycleState.WAITING_FOR_TOOL,
    LifecycleState.WAITING_FOR_USER,
    LifecycleState.COMPLETED,
    LifecycleState.FAILED,
    LifecycleState.CANCELLED,
  ]),
  [LifecycleState.WAITING_FOR_TOOL]: Object.freeze([
    LifecycleState.EXECUTING,
    LifecycleState.PLANNING,
    LifecycleState.FAILED,
    LifecycleState.CANCELLED,
  ]),
  [LifecycleState.WAITING_FOR_USER]: Object.freeze([
    LifecycleState.EXECUTING,
    LifecycleState.PLANNING,
    LifecycleState.COMPLETED,
    LifecycleState.FAILED,
    LifecycleState.CANCELLED,
  ]),
  [LifecycleState.COMPLETED]: Object.freeze([LifecycleState.IDLE]),
  [LifecycleState.FAILED]: Object.freeze([LifecycleState.IDLE]),
  [LifecycleState.CANCELLED]: Object.freeze([LifecycleState.IDLE]),
});

const DEFAULT_MAX_TURNS = 25;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_HISTORY = 100;

export class AgentLifecycle {
  constructor({
    maxTurns = DEFAULT_MAX_TURNS,
    maxRetries = DEFAULT_MAX_RETRIES,
    maxHistory = DEFAULT_MAX_HISTORY,
    clock = () => Date.now(),
  } = {}) {
    if (!Number.isInteger(maxTurns) || maxTurns < 1) {
      throw new RangeError('maxTurns must be a positive integer.');
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new RangeError('maxRetries must be a non-negative integer.');
    }
    if (!Number.isInteger(maxHistory) || maxHistory < 1) {
      throw new RangeError('maxHistory must be a positive integer.');
    }

    this._state = LifecycleState.IDLE;
    this._maxTurns = maxTurns;
    this._maxRetries = maxRetries;
    this._maxHistory = maxHistory;
    this._clock = clock;
    this._turns = 0;
    this._retries = 0;
    this._error = null;
    this._history = [];
    this._subscribers = new Set();
    this._controller = new AbortController();
  }

  get state() {
    return this._state;
  }

  get turns() {
    return this._turns;
  }

  get maxTurns() {
    return this._maxTurns;
  }

  get retries() {
    return this._retries;
  }

  get maxRetries() {
    return this._maxRetries;
  }

  get error() {
    return this._error;
  }

  get signal() {
    return this._controller.signal;
  }

  get isTerminal() {
    return TERMINAL_SET.has(this._state);
  }

  get history() {
    return this._history.map((entry) => ({ ...entry }));
  }

  canTransition(next) {
    const allowed = TRANSITIONS[this._state];
    return Array.isArray(allowed) && allowed.includes(next);
  }

  transition(next, reason = '', meta = null) {
    if (!(next in TRANSITIONS)) {
      throw new Error(`Unknown lifecycle state: "${String(next)}".`);
    }
    const from = this._state;
    if (!this.canTransition(next)) {
      throw new Error(`Illegal lifecycle transition: ${from} -> ${next}.`);
    }

    this._state = next;
    const entry = {
      from,
      to: next,
      reason: String(reason ?? ''),
      at: this._clock(),
      turn: this._turns,
      retry: this._retries,
      ...(meta && typeof meta === 'object' ? { meta: { ...meta } } : {}),
    };
    this._history.push(entry);
    if (this._history.length > this._maxHistory) {
      this._history.splice(0, this._history.length - this._maxHistory);
    }

    for (const listener of this._subscribers) {
      try {
        listener({ ...entry });
      } catch {
        // Subscriber errors must not corrupt lifecycle state.
      }
    }
    return entry;
  }

  nextTurn(reason = 'turn') {
    if (this.isTerminal) {
      throw new Error(`Cannot advance turn from terminal state "${this._state}".`);
    }
    if (this._turns >= this._maxTurns) {
      this.fail(new Error(`Max turns exceeded (${this._maxTurns}).`), reason);
      throw this._error;
    }
    this._turns += 1;
    return this._turns;
  }

  recordRetry(reason = 'retry') {
    if (this.isTerminal) {
      throw new Error(`Cannot record retry from terminal state "${this._state}".`);
    }
    if (this._retries >= this._maxRetries) {
      this.fail(new Error(`Max retries exceeded (${this._maxRetries}).`), reason);
      throw this._error;
    }
    this._retries += 1;
    return this._retries;
  }

  fail(err, reason = '') {
    const errorObj = err instanceof Error ? err : new Error(String(err ?? 'Unknown failure'));
    this._error = errorObj;
    if (!this._controller.signal.aborted) {
      this._controller.abort(errorObj);
    }
    if (!this.isTerminal) {
      return this.transition(LifecycleState.FAILED, reason || errorObj.message);
    }
    return null;
  }

  cancel(reason = 'Cancelled by caller') {
    if (!this._controller.signal.aborted) {
      const abortErr = new Error(String(reason));
      abortErr.name = 'AbortError';
      this._controller.abort(abortErr);
    }
    if (!this.isTerminal) {
      return this.transition(LifecycleState.CANCELLED, reason);
    }
    return null;
  }

  reset(reason = 'reset') {
    if (this._state === LifecycleState.IDLE) {
      this._turns = 0;
      this._retries = 0;
      this._error = null;
      this._controller = new AbortController();
      return null;
    }
    const entry = this.transition(LifecycleState.IDLE, reason);
    this._turns = 0;
    this._retries = 0;
    this._error = null;
    this._controller = new AbortController();
    return entry;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('Subscriber must be a function.');
    }
    this._subscribers.add(listener);
    return () => this._subscribers.delete(listener);
  }

  snapshot() {
    return {
      state: this._state,
      turns: this._turns,
      maxTurns: this._maxTurns,
      retries: this._retries,
      maxRetries: this._maxRetries,
      isTerminal: this.isTerminal,
      error: this._error ? this._error.message : null,
      historyLength: this._history.length,
    };
  }
}

export function createLifecycle(options = {}) {
  return new AgentLifecycle(options);
}
