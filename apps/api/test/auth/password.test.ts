import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, passwordProblem, MIN_PASSWORD_LENGTH } from '../../src/auth/password.js';

describe('hashPassword', () => {
  it('stores the scrypt parameters with the hash', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  });

  it('salts every hash, so equal passwords do not look equal', async () => {
    expect(await hashPassword('correct-horse-battery')).not.toBe(await hashPassword('correct-horse-battery'));
  });
});

describe('verifyPassword', () => {
  it('accepts the right password and refuses a wrong one', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(await verifyPassword('correct-horse-battery', stored)).toBe(true);
    expect(await verifyPassword('correct-horse-batterz', stored)).toBe(false);
  });

  it('refuses a malformed stored hash instead of throwing', async () => {
    expect(await verifyPassword('anything-at-all', 'plaintext')).toBe(false);
    expect(await verifyPassword('anything-at-all', 'scrypt$3$8$1$abc$def')).toBe(false);
  });
});

describe('passwordProblem', () => {
  it('asks for at least ten characters', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(10);
    expect(passwordProblem('123456789')).toBe('Use at least 10 characters.');
    expect(passwordProblem('1234567890')).toBeNull();
  });
});
