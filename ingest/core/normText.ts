/** Lowercase, NFD with combining marks removed (café→cafe, après→apres), curly quotes → straight. For keyword tables only. */
export function normText(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019\u02bc]/g, "'");
}
