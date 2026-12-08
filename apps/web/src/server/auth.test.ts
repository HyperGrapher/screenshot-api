import { beforeAll, describe, expect, it } from 'vitest';

describe('auth endpoints', () => {
  beforeAll(() => {
    process.env.BETTER_AUTH_SECRET = 'test-secret-test-secret-test-secret-123';
    process.env.DATABASE_URL ??= 'postgres://postgres:postgres@localhost:5432/screenshot';
  });

  // The shared demo login must not be lockable by whoever is signed in (WEB-003).
  it.each([
    '/change-password',
    '/change-email',
    '/update-user',
    '/set-password',
    '/delete-user',
    '/revoke-sessions',
    '/revoke-other-sessions',
    '/request-password-reset',
    '/reset-password',
  ])('%s is disabled', async (path) => {
    const { getAuth } = await import('./auth');
    const res = await getAuth().handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' },
        body: JSON.stringify({ newPassword: 'x', currentPassword: 'y', revokeOtherSessions: true }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it('keeps sign-in reachable', async () => {
    const { getAuth } = await import('./auth');
    const res = await getAuth().handler(
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' },
        body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
      }),
    );
    expect(res.status).not.toBe(404);
  });
});
