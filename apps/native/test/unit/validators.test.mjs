import { emailSchema, nonBlankString, requiredTrimmedString, sharePasswordError } from '@repo/shared/common';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { useValidators } from '@/hooks/useValidators';

vi.mock('react-i18next');

it('keeps HTML email validation for connections and distinguishes missing and invalid addresses', () => {
  const schema = emailSchema('required', 'invalid');
  expect(schema.safeParse('').error.issues[0].message).toBe('required');
  expect(schema.safeParse('user@').error.issues[0].message).toBe('invalid');
  expect(schema.parse('user@local')).toBe('user@local');
});

it('rejects blank names but preserves spaces in file names and shelf IDs', () => {
  const name = nonBlankString('required');
  const trimmed = requiredTrimmedString('required');
  for (const value of ['', ' \t ']) {
    expect(name.safeParse(value).success).toBe(false);
    expect(trimmed.safeParse(value).success).toBe(false);
  }
  expect(name.parse(' Vacation ')).toBe(' Vacation ');
  expect(trimmed.parse(' Vacation ')).toBe('Vacation');
});

async function serverUrlSchema(dev) {
  vi.stubGlobal('__DEV__', dev);
  let schema;
  await createTestRoot().renderHook(() => {
    schema = useValidators().serverUrl;
  })();
  return schema;
}

it('rejects unsupported server URLs and distinguishes blank input', async () => {
  const schema = await serverUrlSchema(false);
  expect(schema.safeParse('   ').error.issues[0].message).toBe('form.urlRequired');
  for (const url of [
    'ftp://example.com',
    'bad host',
    'https://name:pass@example.com',
    'host/path?key=value',
    'host/#key',
  ]) {
    expect(schema.safeParse(url).error.issues[0].message, url).toBe('form.urlInvalid');
  }
});

it('defaults to HTTP only for local Core addresses in development', async () => {
  const schema = await serverUrlSchema(true);
  for (const [address, expected] of [
    ['localhost:3100', 'http://localhost:3100'],
    ['127.0.0.1:3100', 'http://127.0.0.1:3100'],
    ['[::1]:3100', 'http://[::1]:3100'],
    ['10.0.2.2:3100', 'http://10.0.2.2:3100'],
    ['172.31.0.1:3100', 'http://172.31.0.1:3100'],
    ['172.32.0.1:3100', 'https://172.32.0.1:3100'],
    [' 192.168.1.10:3100/ ', 'http://192.168.1.10:3100'],
    ['192.168.1.10.example.com:3100', 'https://192.168.1.10.example.com:3100'],
    ['https://localhost:3100', 'https://localhost:3100'],
    ['localhost:3101', 'https://localhost:3101'],
    ['example.com:3100', 'https://example.com:3100'],
  ]) {
    expect(schema.parse(address), address).toBe(expected);
  }
});

it('defaults to HTTPS in production and respects explicit schemes', async () => {
  const schema = await serverUrlSchema(false);
  for (const [address, expected] of [
    ['localhost:3100', 'https://localhost:3100'],
    ['192.168.1.10:3100', 'https://192.168.1.10:3100'],
    ['http://localhost:3100', 'http://localhost:3100'],
  ]) {
    expect(schema.parse(address), address).toBe(expected);
  }
});

it('allows an optional share password and checks the full value in bytes without truncating it', () => {
  expect(sharePasswordError('')).toBeUndefined();
  expect(sharePasswordError(' short ')).toBeUndefined();
  expect(sharePasswordError('   ')).toBe('api.share.password');
  expect(sharePasswordError('a'.repeat(73))).toBe('api.share.password');
  const limit = '\u00e9'.repeat(36);
  expect(sharePasswordError(limit)).toBeUndefined();
  expect(sharePasswordError(limit + '1')).toBe('api.share.password');
});

it('reports the first unmet password requirement and enforces the byte limit', async () => {
  let schema;
  await createTestRoot().renderHook(() => {
    schema = usePasswordRequirements().passwordSchema;
  })();
  expect(schema.safeParse('').error.issues[0].message).toBe('form.passwordRequired');
  expect(schema.safeParse('weak').error.issues[0].message).toBe('password.rule.length');
  expect(schema.safeParse('password1').error.issues[0].message).toBe('password.rule.mixed-case');
  expect(schema.safeParse('Password').error.issues[0].message).toBe('password.rule.number');
  expect(schema.parse('Password1')).toBe('Password1');
  const limit = 'Aa1b' + 'é'.repeat(34);
  expect(schema.parse(limit)).toBe(limit);
  expect(schema.safeParse(limit + '1').error.issues[0].message).toBe('password.rule.bytes');
});
