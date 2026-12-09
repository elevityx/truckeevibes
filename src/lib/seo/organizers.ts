/**
 * Event JSON-LD `organizer` (Spec_SEO Amendment 5, A5-1; #225).
 *
 * Google: organizer = "the person or organization that is hosting the event". Only sources that host the events
 * they list are here (venues, resorts, libraries, districts, schools, clubs, curated single-host entries), keyed by
 * the public source name (snapshot `sources[].name`) and mapped to the host's own name.
 *
 * Fail closed: a source missing from this map gives no organizer. Aggregators, chambers listing members' events,
 * DMOs, festival umbrellas and news calendars are left out on purpose (they list events other people host):
 * Truckee Chamber of Commerce, Visit Lake Tahoe, Tahoe City Downtown Association, North Lake Tahoe SnowFest,
 * North Tahoe Business Association, Sierra Sun, Tahoe Daily Tribune, Moonshine Ink,
 * Holiday Block Party at Nonprofit Row, Tourist Club.
 */
export const HOST_SOURCES: Readonly<Record<string, string>> = {
  'Alder Creek Middle School': 'Alder Creek Middle School',
  'Alibi Ale Works (Truckee)': 'Alibi Ale Works',
  'Arts for the Schools': 'Arts for the Schools',
  'Auburn Ski Club Training Center': 'Auburn Ski Club Training Center',
  'Bar of America': 'Bar of America',
  'Christmas in Truckee (Tahoe Church)': 'Tahoe Church',
  'Clair Tappaan Lodge': 'Clair Tappaan Lodge',
  'Cottonwood Restaurant': 'Cottonwood Restaurant',
  'Crystal Bay Casino': 'Crystal Bay Casino',
  'Diamond Peak': 'Diamond Peak',
  'Donner Memorial State Park': 'Donner Memorial State Park',
  'Donner Trail Elementary School': 'Donner Trail Elementary School',
  'EAA Chapter 1073 Pancake Breakfast': 'EAA Chapter 1073',
  'FiftyFifty Brewing': 'FiftyFifty Brewing',
  'FuturePreneurs Club Monthly Meetup': 'FuturePreneurs Club',
  'Gar Woods Grill & Pier': 'Gar Woods Grill & Pier',
  'Glasses Wine Bar': 'Glasses Wine Bar',
  'Glasses Wine Bar: Champagne & Caviar': 'Glasses Wine Bar',
  "Glasses Wine Bar: East Coast New Year's": 'Glasses Wine Bar',
  'Homewood Mountain Resort': 'Homewood Mountain Resort',
  'Incline Village GID': 'Incline Village GID',
  'Incline Village Library (Washoe County Library)': 'Incline Village Library',
  'Kings Beach Elementary School': 'Kings Beach Elementary School',
  'Kings Beach Library (Placer County Library)': 'Kings Beach Library',
  'Lift Workspace': 'Lift Workspace',
  "Moody's Bistro Bar & Beats": "Moody's Bistro Bar & Beats",
  'Nevada City Victorian Christmas (Nevada City Chamber)': 'Nevada City Chamber',
  'North Tahoe High School': 'North Tahoe High School',
  'North Tahoe School': 'North Tahoe School',
  'Palisades Tahoe': 'Palisades Tahoe',
  'RMU Truckee': 'RMU Truckee',
  'RMU Truckee: Karaoke Night': 'RMU Truckee',
  'RMU Truckee: Open Mic Night': 'RMU Truckee',
  'RMU Truckee: Trivia Night': 'RMU Truckee',
  'Sierra State Parks Foundation': 'Sierra State Parks Foundation',
  'Tahoe City Library (Placer County Library)': 'Tahoe City Library',
  'Tahoe City PUD programs': 'Tahoe City Public Utility District',
  'Tahoe Donner': 'Tahoe Donner',
  'Tahoe Lake Elementary School': 'Tahoe Lake Elementary School',
  'Tahoe National Brewing': 'Tahoe National Brewing',
  'Tahoe National Brewing: Thursday Trivia': 'Tahoe National Brewing',
  'Tahoe Tap Haus: BINGO Night': 'Tahoe Tap Haus',
  'Tahoe Tap Haus: Trivia Night': 'Tahoe Tap Haus',
  'Tahoe Truckee Unified School District': 'Tahoe Truckee Unified School District',
  'The Discovery (Reno)': 'The Discovery',
  'The Grid Bar & Grill': 'The Grid Bar & Grill',
  'Truckee Donner Recreation & Park District': 'Truckee Donner Recreation & Park District',
  'Truckee Donner Recreation & Park District programs': 'Truckee Donner Recreation & Park District',
  'Truckee Elementary School': 'Truckee Elementary School',
  'Truckee Family Wines: Paired Tastings': 'Truckee Family Wines',
  'Truckee High School': 'Truckee High School',
  'Truckee Library (Nevada County Library)': 'Truckee Library',
  'Truckee Roundhouse': 'Truckee Roundhouse',
};

/** Host sources whose public homepage sits on another company's site (a booking platform or a listings site), so it is
 * not "the event host's domain URL" Google asks for: the organizer is emitted by name only. */
export const HOME_NOT_HOST_DOMAIN: readonly string[] = [
  'EAA Chapter 1073 Pancake Breakfast',
  'Truckee Donner Recreation & Park District programs',
  'Tahoe City PUD programs',
];

/** Sources that list events other people host. Never organizers; pinned by a test so they can't slip into the map. */
export const LISTING_SOURCES: readonly string[] = [
  'Truckee Chamber of Commerce',
  'Visit Lake Tahoe',
  'Tahoe City Downtown Association',
  'North Lake Tahoe SnowFest',
  'North Tahoe Business Association',
  'Sierra Sun',
  'Tahoe Daily Tribune',
  'Moonshine Ink',
  'Holiday Block Party at Nonprofit Row',
  'Tourist Club',
];
