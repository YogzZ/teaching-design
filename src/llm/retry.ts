// Adapted from OpenMAIC (MIT, THU-MAIC) packages/@openmaic/generation/src/generation-retry.ts@91929c1

/**
 * 网络层的退避重试：只管 429、5xx、超时、连接错误这类"再试一次可能就好"的错误。
 * 与"输出没通过校验、带错误让模型重写"的重试（见 structured.ts）是两回事，分开计数。
 */

export interface NetworkRetryEvent {
  attempt: number;
  maxAttempts: number;
  nextDelayMs: number;
  reason: string;
}

export interface NetworkRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal | undefined;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (event: NetworkRetryEvent) => void;
}

export const DEFAULT_NETWORK_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 16000;
const RETRYABLE_STATUS_CODES = new Set([408, 409, 425, 429]);

const abortError = () => new DOMException('Aborted', 'AbortError');

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

function statusCodeFrom(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of ['status', 'statusCode', 'status_code']) {
    const raw = value[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function messageFrom(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (isRecord(value) && typeof value.message === 'string') return value.message;
  return String(value);
}

function nestedErrors(value: unknown): unknown[] {
  if (!isRecord(value)) return [];
  const nested: unknown[] = [];
  if ('cause' in value) nested.push(value.cause);
  if (Array.isArray(value.errors)) nested.push(...(value.errors as unknown[]));
  return nested;
}

export function isRetryableNetworkError(error: unknown, seen = new Set<unknown>()): boolean {
  if (!error || seen.has(error)) return false;
  seen.add(error);
  if (isAbortError(error)) return false;

  if (isRecord(error) && typeof error.isRetryable === 'boolean') return error.isRetryable;

  const status = statusCodeFrom(error);
  if (status !== undefined) return RETRYABLE_STATUS_CODES.has(status) || status >= 500;

  if (nestedErrors(error).some((e) => isRetryableNetworkError(e, seen))) return true;
  if (isRecord(error) && error.name === 'TimeoutError') return true;

  return /rate limit|too many requests|timeout|timed out|connection error|fetch failed|network|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EPIPE|socket hang up/i.test(
    messageFrom(error),
  );
}

function retryReason(error: unknown): string {
  const status = statusCodeFrom(error);
  if (status !== undefined) return `HTTP ${String(status)}`;
  return messageFrom(error).trim() || '可重试的错误';
}

function retryDelayMs(attempt: number, base: number, max: number, random: () => number): number {
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(exponential * Math.max(0, Math.min(random(), 1)) * 0.2);
  return Math.min(max, exponential + jitter);
}

export async function withNetworkRetry<T>(
  operation: () => Promise<T>,
  options: NetworkRetryOptions = {},
): Promise<T> {
  const maxAttempts = (options.maxRetries ?? DEFAULT_NETWORK_RETRIES) + 1;
  const base = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const max = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const { signal } = options;

  for (let attempt = 1; ; attempt++) {
    throwIfAborted(signal);
    try {
      return await operation();
    } catch (error) {
      if (isAbortError(error)) throw error;
      throwIfAborted(signal);
      if (attempt >= maxAttempts || !isRetryableNetworkError(error)) throw error;
      const nextDelayMs = retryDelayMs(attempt, base, max, random);
      options.onRetry?.({ attempt, maxAttempts, nextDelayMs, reason: retryReason(error) });
      await sleep(nextDelayMs, signal);
    }
  }
}
