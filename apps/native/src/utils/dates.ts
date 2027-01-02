// Keep the day before the month in English.
const dateLocale = (language: string) => (language === 'en' ? 'en-GB' : language);

export const shortDateFormatter = (language: string, timeZone?: string) =>
  new Intl.DateTimeFormat(dateLocale(language), { day: 'numeric', month: 'short', year: 'numeric', timeZone });

export const shortDateTimeFormatter = (language: string) =>
  new Intl.DateTimeFormat(dateLocale(language), { dateStyle: 'medium', timeStyle: 'short' });

export const snapshotDateTimeFormatter = (language: string) =>
  new Intl.DateTimeFormat(dateLocale(language), { dateStyle: 'medium', timeStyle: 'medium' });

export const timeFormatter = (language: string) =>
  new Intl.DateTimeFormat(dateLocale(language), { timeStyle: 'medium' });

export type GroupBy = 'day' | 'week' | 'month' | 'year' | 'none';

export function galleryDateFormatter(groupBy: GroupBy, language: string) {
  if (groupBy === 'none') return;
  const locale = dateLocale(language);
  if (groupBy === 'week') {
    const start = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
    const end = shortDateFormatter(language);
    return (date: Date) => {
      const monday = new Date(date);
      monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      return { key: monday.toDateString(), label: `${start.format(monday)} - ${end.format(sunday)}` };
    };
  }

  const formatter = new Intl.DateTimeFormat(locale, {
    weekday: groupBy === 'day' ? 'long' : undefined,
    day: groupBy === 'day' ? 'numeric' : undefined,
    month: groupBy === 'year' ? undefined : 'long',
    year: 'numeric',
  });
  return (date: Date) => {
    const label = formatter.format(date);
    return { key: label, label };
  };
}
