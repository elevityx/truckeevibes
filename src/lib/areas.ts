import type { Area } from '@/lib/data/types';
import { AREA_LABELS } from '@/lib/filters/state';

export const AREA_MIN = 10;

export type AreaRegion = 'CA' | 'NV';

export interface AreaDef {
  area: Area;
  slug: string;
  label: string;
  intro: string;
  region: AreaRegion;
}

export const AREA_DEFS: readonly AreaDef[] = [
  {
    area: 'truckee',
    slug: 'truckee',
    label: AREA_LABELS.truckee,
    intro: 'Downtown Truckee, the river corridor and the neighborhoods around them.',
    region: 'CA',
  },
  {
    area: 'donner_lake',
    slug: 'donner-lake',
    label: AREA_LABELS.donner_lake,
    intro: 'Donner Lake and Donner Summit.',
    region: 'CA',
  },
  {
    area: 'tahoe_city_west_shore',
    slug: 'tahoe-city-west-shore',
    label: AREA_LABELS.tahoe_city_west_shore,
    intro: 'Tahoe City and the West Shore down to Homewood.',
    region: 'CA',
  },
  {
    area: 'olympic_valley_northstar',
    slug: 'olympic-valley-northstar',
    label: AREA_LABELS.olympic_valley_northstar,
    intro: 'Palisades Tahoe, Olympic Valley and Northstar.',
    region: 'CA',
  },
  {
    area: 'kings_beach_north_shore',
    slug: 'kings-beach-north-shore',
    label: AREA_LABELS.kings_beach_north_shore,
    intro: 'Kings Beach, Tahoe Vista and Carnelian Bay.',
    region: 'CA',
  },
  {
    area: 'incline_crystal_bay',
    slug: 'incline-crystal-bay',
    label: AREA_LABELS.incline_crystal_bay,
    intro: 'Incline Village and Crystal Bay on the Nevada side of the North Shore.',
    region: 'NV',
  },
  {
    area: 'reno_carson',
    slug: 'reno-carson',
    label: AREA_LABELS.reno_carson,
    intro: 'Reno and Carson City, worth the drive.',
    region: 'NV',
  },
];

export const AREA_REGION: Record<string, AreaRegion> = Object.fromEntries(
  AREA_DEFS.map((d) => [d.area, d.region]),
);

const bySlug = new Map(AREA_DEFS.map((d) => [d.slug, d] as const));

export function areaBySlug(slug: string): AreaDef | undefined {
  return bySlug.get(slug);
}

export function areaDef(area: Area): AreaDef {
  const d = AREA_DEFS.find((x) => x.area === area);
  if (!d) throw new RangeError(`unknown area ${area}`);
  return d;
}