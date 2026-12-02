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
  { slug: 'homewood', name: 'Homewood Mountain Resort', frequency: 'mwf', ua: 'bot' },
  { slug: 'tcpud-rec1', name: 'Tahoe City PUD programs', frequency: 'weekly', ua: 'bot' },
  { slug: 'truckee-roundhouse', name: 'Truckee Roundhouse classes', frequency: 'mwf', ua: 'bot' },
];

export const OWNER_DECISION_NAMES: ReadonlySet<string> = new Set(OWNER_DECISION_SOURCES.map((s) => s.name));

export const listNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** B3b scheduled page readers enabled under the 2026-11-30 owner decision (Squarespace AUP §1.6). Read by the crawler, not the operator. */
export const SCHEDULED_OWNER_DECISION_SOURCES = [
  { name: 'North Lake Tahoe SnowFest', cadence: '24h', ua: 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)' },
  { name: 'Sierra State Parks Foundation', cadence: '24h', ua: 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)' },
  { name: 'Auburn Ski Club Training Center', cadence: '24h', ua: 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)' },
  { name: 'Arts for the Schools', cadence: '72h', ua: 'TruckeeVibesBot/1.0 (+https://truckeevibes.com/bot/)' },
] as const;

export const SCHEDULED_OWNER_DECISION_SOURCE_NAMES: ReadonlySet<string> = new Set(SCHEDULED_OWNER_DECISION_SOURCES.map((s) => s.name));
