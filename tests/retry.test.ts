import { describe, expect, it, vi } from 'vitest';
import { isRetryableNetworkError, withNetworkRetry } from '../src/llm/retry.ts';

const httpError = (status: number) =>
  Object.assign(new Error(`HTTP ${String(status)}`), { status });
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const noSleep = (_ms: number) => Promise.resolve();

describe('isRetryableNetworkError', () => {
  it.each([408, 409, 425, 429, 500, 503])('HTTP %i 可重试', (status) => {
    expect(isRetryableNetworkError(httpError(status))).toBe(true);
  });
  it.each([400, 401, 403, 404, 422])('HTTP %i 不重试', (status) => {
    expect(isRetryableNetworkError(httpError(status))).toBe(false);
  });
  it('连接错误、超时可重试', () => {
    expect(isRetryableNetworkError(new Error('Connection error.'))).toBe(true);
    expect(isRetryableNetworkError(new Error('Request timed out.'))).toBe(true);
    expect(isRetryableNetworkError(new Error('wrap', { cause: new Error('ECONNRESET') }))).toBe(
      true,
    );
  });
  it('取消和普通错误不重试', () => {
    expect(isRetryableNetworkError(new DOMException('Aborted', 'AbortError'))).toBe(false);
    expect(isRetryableNetworkError(new Error('输出不合法'))).toBe(false);
  });
});

describe('withNetworkRetry', () => {
  it('可重试错误退避后成功', async () => {
    const op = vi.fn().mockRejectedValueOnce(httpError(429)).mockResolvedValueOnce('ok');
    const onRetry = vi.fn();
    const sleep = vi.fn(noSleep);
    await expect(withNetworkRetry(op, { sleep, onRetry, random: () => 0 })).resolves.toBe('ok');
    expect(op).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000, undefined);
    expect(onRetry).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'HTTP 429', attempt: 1 }),
    );
  });

  it('退避时间指数增长且有上限', async () => {
    const op = vi.fn().mockRejectedValue(httpError(503));
    const sleep = vi.fn(noSleep);
    await expect(
      withNetworkRetry(op, { sleep, maxRetries: 4, maxDelayMs: 5000, random: () => 0 }),
    ).rejects.toThrow('HTTP 503');
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000, 5000]);
    expect(op).toHaveBeenCalledTimes(5);
  });

  it('不可重试错误立即抛出', async () => {
    const op = vi.fn().mockRejectedValue(httpError(401));
    await expect(withNetworkRetry(op, { sleep: noSleep })).rejects.toThrow('HTTP 401');
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('已取消时不再调用', async () => {
    const controller = new AbortController();
    controller.abort();
    const op = vi.fn();
    await expect(withNetworkRetry(op, { signal: controller.signal })).rejects.toThrow('Aborted');
    expect(op).not.toHaveBeenCalled();
  });
});
