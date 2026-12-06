// Spec_Food_Drink_S3 AC17 (#192): listRegularNights. Failing-first: ./regularNights does not exist yet.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));

import { listRegularNights } from './regularNights';
import { DataError } from './types';

const row = (over: Record<string, unknown> = {}) => ({
  weekday: 'tue', start_time: '15:00', end_time: '17:00', label: 'Taco Tuesday', detail: 'Tacos', venue: 'Tacos Jalisco', town: 'Truckee', area: 'truckee',
  host_url: 'https://authentictacosjalisco.com/x/', ...over,
});
beforeEach(() => rpc.mockReset());

describe('AC17 listRegularNights', () => {
  it('calls rpc list_regular_nights with no args and maps the columns', async () => {
    rpc.mockResolvedValue({ data: [row()], error: null });
    const r = await listRegularNights();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]).toEqual(['list_regular_nights']);
    expect(r).toEqual([{ weekday: 'tue', start: '15:00', end: '17:00', label: 'Taco Tuesday', detail: 'Tacos', venue: 'Tacos Jalisco', town: 'Truckee', area: 'truckee', hostUrl: 'https://authentictacosjalisco.com/x/' }]);
  });
  it('null times and detail stay null', async () => {
    rpc.mockResolvedValue({ data: [row({ start_time: null, end_time: null, detail: null })], error: null });
    expect((await listRegularNights())[0]).toMatchObject({ start: null, end: null, detail: null });
  });
  it('drops weekday "tuesday", an http host_url, start_time "7pm", and empty or oversize strings', async () => {
    rpc.mockResolvedValue({ data: [
      row({ label: 'keep' }), row({ weekday: 'tuesday' }), row({ host_url: 'http://x.test/' }), row({ start_time: '7pm' }),
      row({ label: '' }), row({ venue: 'v'.repeat(121) }), row({ detail: 'd'.repeat(121) }), row({ host_url: 'not a url' }),
    ], error: null });
    expect((await listRegularNights()).map((r) => r.label)).toEqual(['keep']);
  });
  it('keeps at most 60 rows', async () => {
    rpc.mockResolvedValue({ data: Array.from({ length: 80 }, (_, i) => row({ label: `n${i}` })), error: null });
    expect(await listRegularNights()).toHaveLength(60);
  });
  it('a non-array answer is an empty list; an rpc error is a DataError', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await listRegularNights()).toEqual([]);
    rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: '500' } });
    await expect(listRegularNights()).rejects.toBeInstanceOf(DataError);
  });
});
