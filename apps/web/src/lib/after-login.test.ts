// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { rememberAfterLogin, takeAfterLogin } from './after-login';

describe('after-login path', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps an organization onboarding path once', () => {
    rememberAfterLogin('/organizations/start');
    expect(takeAfterLogin()).toBe('/organizations/start');
    expect(takeAfterLogin()).toBeNull();
    rememberAfterLogin('/organizations/o1/start?step=people');
    expect(takeAfterLogin()).toBe('/organizations/o1/start?step=people');
  });

  it('ignores every other path, and other sites', () => {
    for (const p of ['/', '/chat', '/settings/organizations', '//evil.com/organizations/start', 'https://evil.com/organizations/start', '/organizations/start/../../x']) {
      rememberAfterLogin(p);
      expect(takeAfterLogin()).toBeNull();
    }
  });
});
