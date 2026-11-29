import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStaff } from '../src/db/staff.js';
import { setup, type TestCtx } from './helpers.js';

let ctx: TestCtx;
let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'vo-web-'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Vendor portal</title>');
  await writeFile(path.join(root, 'assets', 'app.js'), 'console.log("portal");');
  ctx = await setup({ WEB_DIST_DIR: root });
});
afterAll(async () => {
  await ctx?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('single-origin full-stack hosting', () => {
  it('serves the frontend, assets, and refreshed nested browser routes', async () => {
    for (const url of ['/', '/vendors', '/vendors/123/edit']) {
      const res = await ctx.app.inject({ url, headers: { accept: 'text/html' } });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('<title>Vendor portal</title>');
    }
    const asset = await ctx.app.inject({ url: '/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('javascript');
  });

  it('keeps API authorization and real missing-file errors', async () => {
    expect((await ctx.app.inject({ url: '/api/health' })).json()).toEqual({ ok: true });
    expect((await ctx.app.inject({ url: '/api/vendors' })).statusCode).toBe(401);
    for (const url of ['/assets/missing.js', '/ocr/missing.wasm.js', '/api/missing']) {
      const res = await ctx.app.inject({ url, headers: { accept: 'text/html', authorization: `Bearer ${ctx.tokens.admin}` } });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('<!doctype html>');
    }
  });
});

describe('production staff provisioning', () => {
  const staff = { STAFF_EMAIL: 'Operator@Company.test', STAFF_NAME: 'Operator', STAFF_ROLE: 'QC', STAFF_PASSWORD: 'A-unique-password-123' };
  it('creates a staff account that can sign in with its assigned role', async () => {
    await createStaff(ctx.db, staff);
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: staff.STAFF_EMAIL, password: staff.STAFF_PASSWORD } });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.roles).toEqual(['QC']);
    expect(login.json().user.email).toBe('operator@company.test');
  });
  it('rejects weak passwords and never overwrites an existing account', async () => {
    await expect(createStaff(ctx.db, { ...staff, STAFF_PASSWORD: 'short' })).rejects.toThrow(/12/);
    await expect(createStaff(ctx.db, { ...staff, STAFF_ROLE: 'ADMIN' })).rejects.toThrow();
    const { rows } = await ctx.db.query<{ roles: string[] }>('SELECT roles FROM users WHERE email = $1', ['operator@company.test']);
    expect(rows[0]?.roles).toEqual(['QC']);
  });
});
