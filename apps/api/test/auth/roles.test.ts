import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { checkRole, isRole, requireRole, roleAtLeast, roleLabel, type Principal } from '../../src/auth/roles.js';

const ORG = '3f8a1c2e-0000-4000-8000-000000000010';
const reqWith = (principal?: Principal): Request => ({ principal }) as unknown as Request;
const res = () => {
  const r = { statusCode: 0, body: undefined as unknown, status: vi.fn(), json: vi.fn() };
  r.status.mockImplementation((code: number) => {
    r.statusCode = code;
    return r;
  });
  r.json.mockImplementation((body: unknown) => {
    r.body = body;
    return r;
  });
  return r;
};

describe('roleAtLeast', () => {
  it('orders viewer < member < admin < owner, and service outranks all', () => {
    expect(roleAtLeast('viewer', 'member')).toBe(false);
    expect(roleAtLeast('member', 'member')).toBe(true);
    expect(roleAtLeast('admin', 'owner')).toBe(false);
    expect(roleAtLeast('owner', 'admin')).toBe(true);
    expect(roleAtLeast('service', 'owner')).toBe(true);
  });

  it('knows its roles and their labels', () => {
    expect(isRole('admin')).toBe(true);
    expect(isRole('service')).toBe(false);
    expect(roleLabel('viewer')).toBe('Viewer');
  });
});

describe('checkRole / requireRole', () => {
  it('lets development (no principal) through', () => {
    const r = res();
    expect(checkRole(reqWith(), r as unknown as Response, 'owner')).toBe(true);
  });

  it('refuses a low role with a 403 and a reason the UI can show', () => {
    const r = res();
    const viewer: Principal = { kind: 'user', orgId: ORG, role: 'viewer', userId: 'u1' };
    expect(checkRole(reqWith(viewer), r as unknown as Response, 'member')).toBe(false);
    expect(r.statusCode).toBe(403);
    expect(r.body).toEqual({ error: 'forbidden', reason: 'This needs the Member role or higher.' });
  });

  it('calls next for an allowed role', () => {
    const next = vi.fn();
    const admin: Principal = { kind: 'user', orgId: ORG, role: 'admin', userId: 'u1' };
    requireRole('admin')(reqWith(admin), res() as unknown as Response, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
