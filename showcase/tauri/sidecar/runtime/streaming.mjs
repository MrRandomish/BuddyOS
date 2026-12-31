// Pull-driven async-generator event stream for the BuddyOS native agent runtime.
// Supports text_delta, tool_start, tool_end, turn_end, error, and done events,
// high-water-mark backpressure, and AbortSignal cancellation.
// Zero external dependencies.

export const EVENT_TYPES = Object.freeze([
  'text_delta',
  'tool_start',
  'tool_end',
  'turn_end',
  'error',
  'done',
]);

const EVENT_TYPE_SET = new Set(EVENT_TYPES);

const DEFAULT_HIGH_WATER_MARK = 64;
const DEFAULT_MAX_BUFFER = 1024;

function normalizeEvent(typeOrEvent, payload) {
  if (typeOrEvent && typeof typeOrEvent === 'object' && !Array.isArray(typeOrEvent)) {
    const type = String(typeOrEvent.type ?? '');
    if (!EVENT_TYPE_SET.has(type)) {
      throw new TypeError(`Unknown stream event type: "${type}".`);
    }
    return {
      ...typeOrEvent,
      type,
      at: typeof typeOrEvent.at === 'number' ? typeOrEvent.at : Date.now(),
    };
  }

  const type = String(typeOrEvent ?? '');
  if (!EVENT_TYPE_SET.has(type)) {
    throw new TypeError(`Unknown stream event type: "${type}".`);
  }
  const base = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload
    : payload === undefined
      ? {}
      : { value: payload };
  return {
    ...base,
    type,
    at: typeof base.at === 'number' ? base.at : Date.now(),
  };
}

/**
 * Create a pull-driven async-generator event stream with backpressure and
 * AbortSignal cancellation.
 */
export function createEventStream({
  signal = undefined,
  highWaterMark = DEFAULT_HIGH_WATER_MARK,
  maxBuffer = DEFAULT_MAX_BUFFER,
  onClose = undefined,
} = {}) {
  if (!Number.isInteger(highWaterMark) || highWaterMark < 1) {
    throw new RangeError('highWaterMark must be a positive integer.');
  }
  if (!Number.isInteger(maxBuffer) || maxBuffer < highWaterMark) {
    throw new RangeError('maxBuffer must be an integer >= highWaterMark.');
  }

  const lowWaterMark = Math.max(1, Math.floor(highWaterMark / 2));

  /** @type {Array<object>} */
  const buffer = [];
  /** @type {Array<{ resolve: (r: IteratorResult<object>) => void }>} */
  const waiters = [];
  /** @type {Array<() => void>} */
  const drainWaiters = [];

  let closed = false;
  let aborted = false;
  let abortReason = null;
  let closeNotified = false;
  let droppedCount = 0;

  const notifyClose = () => {
    if (closeNotified) return;
    closeNotified = true;
    if (signal && abortListener) {
      signal.removeEventListener('abort', abortListener);
    }
    if (typeof onClose === 'function') {
      try {
        onClose({ aborted, reason: abortReason });
      } catch {
        // Close callbacks must not break stream teardown.
      }
    }
  };

  const flushDrainWaiters = () => {
    if (drainWaiters.length === 0) return;
    const pending = drainWaiters.splice(0, drainWaiters.length);
    for (const resolve of pending) {
      resolve();
    }
  };

  const flushConsumerWaiters = () => {
    if (waiters.length === 0) return;
    const pending = waiters.splice(0, waiters.length);
    for (const waiter of pending) {
      waiter.resolve({ value: undefined, done: true });
    }
  };

  const abort = (reason = 'Stream aborted') => {
    if (aborted) return false;
    aborted = true;
    abortReason = reason instanceof Error ? reason : new Error(String(reason ?? 'Stream aborted'));
    closed = true;
    buffer.length = 0;
    flushDrainWaiters();
    flushConsumerWaiters();
    notifyClose();
    return true;
  };

  const close = () => {
    if (closed) return false;
    closed = true;
    flushDrainWaiters();
    if (buffer.length === 0) {
      flushConsumerWaiters();
    }
    notifyClose();
    return true;
  };

  let abortListener = null;
  if (signal) {
    if (signal.aborted) {
      abort(signal.reason ?? 'Stream aborted');
    } else {
      abortListener = () => {
        abort(signal.reason ?? 'Stream aborted');
      };
      signal.addEventListener('abort', abortListener, { once: true });
    }
  }

  const push = (typeOrEvent, payload) => {
    const event = normalizeEvent(typeOrEvent, payload);
    if (closed || aborted) {
      return {
        accepted: false,
        dropped: false,
        backpressure: false,
        buffered: buffer.length,
        closed: true,
        aborted,
      };
    }

    if (waiters.length > 0) {
      const waiter = waiters.shift();
      waiter.resolve({ value: event, done: false });
      if (event.type === 'done') {
        close();
      }
      return {
        accepted: true,
        dropped: false,
        backpressure: false,
        buffered: buffer.length,
        closed,
        aborted,
      };
    }

    if (buffer.length >= maxBuffer) {
      droppedCount += 1;
      return {
        accepted: false,
        dropped: true,
        backpressure: true,
        buffered: buffer.length,
        closed,
        aborted,
      };
    }

    buffer.push(event);
    const backpressure = buffer.length >= highWaterMark;
    if (event.type === 'done') {
      close();
    }
    return {
      accepted: true,
      dropped: false,
      backpressure,
      buffered: buffer.length,
      closed,
      aborted,
    };
  };

  const waitForDrain = () => {
    if (closed || aborted || buffer.length < highWaterMark) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      drainWaiters.push(resolve);
    });
  };

  const pushAsync = async (typeOrEvent, payload) => {
    const event = normalizeEvent(typeOrEvent, payload);
    if (closed || aborted) {
      return {
        accepted: false,
        dropped: false,
        backpressure: false,
        buffered: buffer.length,
        closed: true,
        aborted,
      };
    }

    if (waiters.length === 0 && buffer.length >= highWaterMark) {
      await waitForDrain();
    }
    return push(event);
  };

  const next = () => {
    if (aborted) {
      return Promise.resolve({ value: undefined, done: true });
    }
    if (buffer.length > 0) {
      const event = buffer.shift();
      if (buffer.length < lowWaterMark) {
        flushDrainWaiters();
      }
      if (closed && buffer.length === 0) {
        flushConsumerWaiters();
        notifyClose();
      }
      return Promise.resolve({ value: event, done: false });
    }
    if (closed) {
      return Promise.resolve({ value: undefined, done: true });
    }
    return new Promise((resolve) => {
      waiters.push({ resolve });
    });
  };

  const asyncIterator = () => ({
    next,
    return() {
      close();
      buffer.length = 0;
      flushConsumerWaiters();
      return Promise.resolve({ value: undefined, done: true });
    },
    throw(err) {
      abort(err);
      return Promise.reject(err);
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  });

  return {
    push,
    pushAsync,
    emit: push,
    waitForDrain,
    close,
    abort,
    get closed() {
      return closed;
    },
    get aborted() {
      return aborted;
    },
    get abortReason() {
      return abortReason;
    },
    get buffered() {
      return buffer.length;
    },
    get highWaterMark() {
      return highWaterMark;
    },
    get maxBuffer() {
      return maxBuffer;
    },
    get droppedCount() {
      return droppedCount;
    },
    [Symbol.asyncIterator]: asyncIterator,
  };
}
