import { describe, expect, it } from 'vitest';
import { emailDomain, emailInDomains, memberDomainOk, normalizeDomain } from './domains.js';

describe('normalizeDomain', () => {
  it('trims, lowercases and drops a leading @', () => {
    expect(normalizeDomain(' Acme.COM ')).toBe('acme.com');
    expect(normalizeDomain('@acme.com.br')).toBe('acme.com.br');
  });

  it('refuses what is not a hostname', () => {
    expect(normalizeDomain('not a domain')).toBeNull();
    expect(normalizeDomain('localhost')).toBeNull();
    expect(normalizeDomain('')).toBeNull();
    expect(normalizeDomain('a@b.com')).toBeNull();
    expect(normalizeDomain(`${'a'.repeat(250)}.com`)).toBeNull();
  });
});

describe('e-mail domains', () => {
  it('reads the part after the last @, lowercase', () => {
    expect(emailDomain('Ana@ACME.com')).toBe('acme.com');
  });

  it('matches exactly, never a subdomain', () => {
    expect(emailInDomains('a@ACME.com', ['acme.com'])).toBe(true);
    expect(emailInDomains('a@sub.acme.com', ['acme.com'])).toBe(false);
    expect(emailInDomains('a@acme.com', [])).toBe(false);
  });

  it('checks only collaborators', () => {
    expect(memberDomainOk('admin', 'x@gmail.com', ['acme.com'])).toBe(true);
    expect(memberDomainOk('approver', 'x@gmail.com', [])).toBe(true);
    expect(memberDomainOk('collaborator', 'x@gmail.com', ['acme.com'])).toBe(false);
    expect(memberDomainOk('collaborator', 'x@acme.com', ['acme.com'])).toBe(true);
    expect(memberDomainOk('collaborator', 'x@acme.com', [])).toBe(false);
  });
});
