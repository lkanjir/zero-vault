import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { AppLogger } from '../../src/shared/logging/logger.js';
import {
  registerGracefulShutdown,
  runShutdownSteps,
} from '../../src/shared/runtime/graceful-shutdown.js';

describe('registerGracefulShutdown', () => {
  let logger: MockProxy<AppLogger>;

  beforeEach(() => {
    logger = mock<AppLogger>();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs shutdown cleanup once and exits with code 0 on SIGTERM', async () => {
    const emitter = new EventEmitter();
    let resolveCleanup!: () => void;
    const onShutdown = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCleanup = resolve;
        }),
    );
    const exit = vi.fn();

    const unregister = registerGracefulShutdown({
      name: 'Test worker',
      onShutdown,
      processTarget: emitter,
      exit,
      logger,
    });

    emitter.emit('SIGTERM');
    emitter.emit('SIGINT');

    expect(onShutdown).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();

    resolveCleanup();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    });

    unregister();
  });

  it('exits with code 1 when shutdown cleanup throws', async () => {
    const emitter = new EventEmitter();
    const onShutdown = vi.fn().mockRejectedValue(new Error('pool close failed'));
    const exit = vi.fn();

    const unregister = registerGracefulShutdown({
      name: 'Test server',
      onShutdown,
      processTarget: emitter,
      exit,
      logger,
    });

    emitter.emit('SIGINT');

    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    });
    expect(logger.error).toHaveBeenCalledOnce();

    unregister();
  });

  it('exits with code 1 when shutdown exceeds timeoutMs', async () => {
    vi.useFakeTimers();
    const emitter = new EventEmitter();
    const onShutdown = vi.fn(() => new Promise<void>(() => undefined));
    const exit = vi.fn();

    const unregister = registerGracefulShutdown({
      name: 'Stuck worker',
      onShutdown,
      timeoutMs: 1_000,
      processTarget: emitter,
      exit,
      logger,
    });

    emitter.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(1_000);

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(logger.error).toHaveBeenCalledOnce();

    unregister();
  });
});

describe('runShutdownSteps', () => {
  it('runs shutdown steps sequentially in order', async () => {
    const order: string[] = [];

    await runShutdownSteps([
      async () => {
        await Promise.resolve();
        order.push('http');
      },
      async () => {
        await Promise.resolve();
        order.push('redis');
      },
      async () => {
        await Promise.resolve();
        order.push('db');
      },
    ]);

    expect(order).toStrictEqual(['http', 'redis', 'db']);
  });

  it('continues running remaining steps when one fails and rethrows the original error', async () => {
    const order: string[] = [];
    const httpError = new Error('http close failed');

    await expect(
      runShutdownSteps([
        async () => {
          order.push('http');
          await Promise.resolve();
          throw httpError;
        },
        async () => {
          await Promise.resolve();
          order.push('redis');
        },
        async () => {
          await Promise.resolve();
          order.push('db');
        },
      ]),
    ).rejects.toBe(httpError);

    expect(order).toStrictEqual(['http', 'redis', 'db']);
  });

  it('throws an AggregateError preserving all failures when multiple steps fail', async () => {
    const order: string[] = [];
    const firstError = new Error('http close failed');
    const secondError = new Error('db close failed');

    let thrown: unknown;
    try {
      await runShutdownSteps([
        async () => {
          order.push('http');
          await Promise.resolve();
          throw firstError;
        },
        async () => {
          await Promise.resolve();
          order.push('redis');
        },
        async () => {
          order.push('db');
          await Promise.resolve();
          throw secondError;
        },
      ]);
    } catch (error) {
      thrown = error;
    }

    expect(order).toStrictEqual(['http', 'redis', 'db']);
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toStrictEqual([firstError, secondError]);
  });
});
