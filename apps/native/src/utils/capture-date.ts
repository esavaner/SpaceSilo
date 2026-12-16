import { format, isValid, parse } from 'date-fns';

const pattern = 'yyyy-MM-dd HH:mm:ss';

export const formatCaptureDate = (date: Date | string) => format(new Date(date), pattern);

export const parseCaptureDate = (input: string) => {
  const value = input.trim();
  const date = parse(value, pattern, new Date());
  // A local time skipped by daylight saving must not silently roll forward.
  return isValid(date) && formatCaptureDate(date) === value ? date.toISOString() : null;
};

export const captureOffsetMinutes = (days: string, hours: string, minutes: string, earlier: boolean) => {
  if (![days, hours, minutes].every((part) => /^\d*$/.test(part))) return null;
  const total = (Number(days) * 24 + Number(hours)) * 60 + Number(minutes);
  return total && Number.isSafeInteger(total) ? (earlier ? -total : total) : null;
};
