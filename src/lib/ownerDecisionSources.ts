export interface OwnerDecisionSource { slug: string; name: string; frequency: 'mwf' | 'weekly'; ua: 'curl' | 'bot' }

export const OWNER_DECISION_SOURCES: readonly OwnerDecisionSource[] = [
  { slug: 'bar-of-america', name: 'Bar of America', frequency: 'mwf', ua: 'curl' },
  { slug: 'diamond-peak', name: 'Diamond Peak', frequency: 'mwf', ua: 'curl' },
  { slug: 'fiftyfifty-brewing', name: 'FiftyFifty Brewing', frequency: 'mwf', ua: 'curl' },
  { slug: 'ivgid', name: 'Incline Village GID', frequency: 'mwf', ua: 'curl' },
  { slug: 'tahoe-national-brewing', name: 'Tahoe National Brewing', frequency: 'mwf', ua: 'curl' },
  { slug: 'tdrpd-rec1', name: 'Truckee Donner Recreation & Park District programs', frequency: 'weekly', ua: 'curl' },
  { slug: 'palisades-tahoe', name: 'Palisades Tahoe', frequency: 'mwf', ua: 'bot' },
  { slug: 'donner-memorial-sp', name: 'Donner Memorial State Park', frequency: 'mwf', ua: 'bot' },
  { slug: 'clair-tappaan', name: 'Clair Tappaan Lodge', frequency: 'mwf', ua: 'bot' },
  { slug: 'tcpud-rec1', name: 'Tahoe City PUD programs', frequency: 'weekly', ua: 'bot' },
];

export const OWNER_DECISION_NAMES: ReadonlySet<string> = new Set(OWNER_DECISION_SOURCES.map((s) => s.name));

export const listNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);