import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import { createHealthRouter } from '../../src/shared/http/health-routes.js';
import type { AppLogger } from '../../src/shared/logging/logger.js';

describe('health routes', () => {
  let logger: MockProxy<AppLogger>;

  beforeEach(() => {
    logger = mock<AppLogger>();
  });

  it('returns 200 ok with no-store on /health without checking readiness dependencies', async () => {
    const checkReadiness = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(createHealthRouter(checkReadiness, logger));

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toStrictEqual({ status: 'ok' });
    expect(checkReadiness).not.toHaveBeenCalled();
  });

  it('returns 200 ok with no-store on /ready when dependencies are ready', async () => {
    const checkReadiness = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(createHealthRouter(checkReadiness, logger));

    const response = await request(app).get('/ready');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toStrictEqual({ status: 'ok' });
    expect(checkReadiness).toHaveBeenCalledOnce();
  });

  it('returns 503 unavailable with no-store on /ready when readiness fails', async () => {
    const checkReadiness = vi.fn().mockRejectedValue(new Error('database down'));
    const app = express();
    app.use(createHealthRouter(checkReadiness, logger));

    const response = await request(app).get('/ready');

    expect(response.status).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toStrictEqual({ status: 'unavailable' });
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
