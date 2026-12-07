import { getSupabase } from '@/lib/supabase/client';
import { NIGHT_DAYS, type NightDay, type RegularNight } from '@/lib/regularNights';
import { toDataError } from './errors';

const DAYS = new Set<string>(NIGHT_DAYS);
const HM = /^\d{2}:\d{2}$/;

function mapRow(r: Record<string, unknown>): RegularNight | null {
  const weekday = String(r.weekday ?? '');
  if (!DAYS.has(weekday)) return null;
  const label = String(r.label ?? '');
  const venue = String(r.venue ?? '');
  const town = String(r.town ?? '');
  const area = String(r.area ?? '');
  if (!label || label.length > 120 || !venue || venue.length > 120 || !town || town.length > 120 || !area || area.length > 120) return null;
  const detailRaw = r.detail;
  const detail = detailRaw == null || detailRaw === '' ? null : String(detailRaw);
  if (detail != null && detail.length > 120) return null;
  const host = String(r.host_url ?? '');
  try {
    if (new URL(host).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const start = r.start_time == null || r.start_time === '' ? null : String(r.start_time);
  const end = r.end_time == null || r.end_time === '' ? null : String(r.end_time);
  if (start != null && !HM.test(start)) return null;
  if (end != null && !HM.test(end)) return null;
  return {
    weekday: weekday as NightDay,
    start,
    end,
    label,
    detail,
    venue,
    town,
    area,
    hostUrl: host,
  };
}

export async function listRegularNights(): Promise<RegularNight[]> {
  try {
    const { data, error } = await getSupabase().rpc('list_regular_nights');
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const out: RegularNight[] = [];
    for (const row of rows) {
      if (out.length >= 60) break;
      const m = mapRow(row as Record<string, unknown>);
      if (m) out.push(m);
    }
    return out;
  } catch (e) {
    throw toDataError(e);
  }
}