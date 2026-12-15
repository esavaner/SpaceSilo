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
];
