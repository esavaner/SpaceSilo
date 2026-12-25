import { isCaptureOffset, isGalleryDate } from '@repo/shared/common';

const pad = (value: number) => String(value).padStart(2, '0');

export const formatCaptureDate = (value: Date | string) => {
  const date = new Date(value);
  const day = [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())];
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad);
  return `${day.join('-')} ${time.join(':')}`;
};

export const parseCaptureDate = (input: string) => {
  const value = input.trim();
  if (!/^(?!0000)\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value.replace(' ', 'T'));
  // Reject dates and local times that rolled forward, including daylight saving gaps.
  return isGalleryDate(date) && formatCaptureDate(date) === value ? date.toISOString() : null;
};

export const captureOffsetMinutes = (days: string, hours: string, minutes: string, earlier: boolean) => {
  if (![days, hours, minutes].every((part) => /^\d*$/.test(part))) return null;
  const total = (Number(days) * 24 + Number(hours)) * 60 + Number(minutes);
  return isCaptureOffset(total) ? (earlier ? -total : total) : null;
};
