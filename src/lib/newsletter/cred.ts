const KEY = 'nl:cred';

export const JUST_CONFIRMED_KEY = 'nl:just-confirmed';

export function readCred(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function writeCred(value: string): void {
  try {
    sessionStorage.setItem(KEY, value);
  } catch {
    /* sessionStorage unavailable */
  }
}

export function clearCred(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* sessionStorage unavailable */
  }
}

/** `Authorization` value: `Nl c=…` or `Nl t=…` (credential string is `c=` / `t=` without the hash). */
export function credAuthorization(cred: string | null): string | undefined {
  if (!cred) return undefined;
  if (cred.startsWith('c=') || cred.startsWith('t=')) return `Nl ${cred}`;
  return undefined;
}