/** Static Dec 7–13 sample picks (§16.21 rule 3; shared by the fold and /newsletter/sample/). */
export type SamplePick = {
  whenCaps: string;
  title: string;
  where: string;
  free?: boolean;
  /** Tail for /newsletter/sample/ meta (fold omits this). */
  sampleMeta?: string;
};

export const SAMPLE_PICKS: SamplePick[] = [
  {
    whenCaps: 'WED DEC 9 · 4 PM',
    title: 'Craft at the Library: Create a Reindeer with Cardboard',
    where: 'Truckee Library, Truckee',
  },
  {
    whenCaps: 'THU DEC 10 · 6 PM',
    title: 'Backcountry Film Festival',
    where: 'Alibi Ale Works Incline Public House, Incline Village',
  },
  {
    whenCaps: 'THU DEC 10 · 6 PM',
    title: 'Tangled Roots Open Mic & Reading Series',
    where: 'Alibi Ale Works Truckee Public House, Truckee',
    free: true,
  },
  {
    whenCaps: 'FRI DEC 11 · 12:15 PM',
    title: 'Snowplay Opening Day',
    where: 'Snowplay, Truckee',
  },
  {
    whenCaps: 'FRI DEC 11 · 8 PM',
    title: 'Victor Wooten & The Wooten Brothers',
    where: 'Crystal Bay Casino Red Room, Crystal Bay',
    sampleMeta: '8 pm · Crystal Bay Casino Red Room, Crystal Bay · seated show',
  },
  {
    whenCaps: 'SAT DEC 12 · 8 AM',
    title: 'EAA Chapter 1073 Pancake Breakfast',
    where: 'Truckee Tahoe Airport, Truckee',
  },
  {
    whenCaps: 'SUN DEC 13 · 9 AM',
    title: 'XC Skill Clinic – Skate Skiing: "Happy Feet"',
    where: 'Alder Creek Adventure Center, Truckee',
  },
];