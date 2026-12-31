import { z } from 'zod';
import { fitsPasswordLimit, MAX_PASSWORD_BYTES } from '../constants/common';

// Empty means no password when sharing. The guest form requires a value before unlocking.
export const sharePasswordError = (value?: string | null) =>
  value && (!value.trim() || !fitsPasswordLimit(value)) ? 'api.share.password' : undefined;

export const requiredString = (message: string) => z.string(message).min(1, message);
export const nonBlankString = (message: string) => z.string(message).regex(/\S/, message);
export const requiredTrimmedString = (message: string) => z.string(message).trim().min(1, message);
export const emailSchema = (required: string, invalid: string, pattern = z.regexes.html5Email) =>
  requiredString(required).pipe(z.email({ pattern, error: invalid }));

export type PasswordRequirement = {
  id: string;
  label: string;
  validate: (value: string) => boolean;
  errorMessage: string;
};

export const defaultPasswordRequirements: PasswordRequirement[] = [
  {
    id: 'length',
    label: '8 or more characters',
    errorMessage: 'Password must be at least 8 characters',
    validate: (value) => value.length >= 8,
  },
  {
    id: 'mixed-case',
    label: 'Upper & lowercase letters',
    errorMessage: 'Password must contain at least one uppercase and one lowercase letter',
    validate: (value) => /^(?=.*[a-z])(?=.*[A-Z])/.test(value),
  },
  {
    id: 'number',
    label: 'At least one number',
    errorMessage: 'Password must contain at least 1 number',
    validate: (value) => /^(?=.*\d)/.test(value),
  },
  {
    id: 'bytes',
    label: `Up to ${MAX_PASSWORD_BYTES} bytes`,
    errorMessage: `Password must be at most ${MAX_PASSWORD_BYTES} bytes`,
    validate: fitsPasswordLimit,
  },
];

export const newPasswordSchema = (required: string, requirements: PasswordRequirement[]) =>
  requirements.reduce((schema, rule) => schema.refine(rule.validate, rule.errorMessage), requiredString(required));
