export const defaultTimeZone = 'America/New_York';

export function validatedTimeZone(value) {
  if (typeof value !== 'string' || value.length > 100 || !/^[A-Za-z0-9_+/-]+$/.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
