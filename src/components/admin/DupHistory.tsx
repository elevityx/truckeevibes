import type { DupHistoryRow } from '@/lib/data';
import { whenText } from './DupPair';

type Auto = Extract<DupHistoryRow, { kind: 'auto_merged' }>;
type Remembered = Extract<DupHistoryRow, { kind: 'remembered' }>;

const pairKey = (r: Remembered) => `${r.eventLo}|${r.eventHi}`;

/** The refreshed list plus any row undone in this view that the refresh no longer lists, put back at its old position. */
export function withUndone(rows: DupHistoryRow[], undone: Record<string, { row: Auto; index: number }>): DupHistoryRow[] {
  const out = [...rows];
  const missing = Object.values(undone)
    .filter((u) => !rows.some((r) => r.kind === 'auto_merged' && r.loserId === u.row.loserId))
    .sort((a, b) => a.index - b.index);
  for (const u of missing) out.splice(Math.min(u.index, out.length), 0, u.row);
  return out;
}

/** "Merged automatically" (with Undo) and "Remembered as not the same" (with Ask again). */
export default function DupHistory({ rows, undone, busy, error, onUndo, onAskAgain }: {
  rows: DupHistoryRow[];
  undone: Record<string, true>;
  busy: Record<string, true>;
  error: string;
  onUndo(row: Auto): void;
  onAskAgain(row: Remembered): void;
}) {
  const merged = rows.filter((r): r is Auto => r.kind === 'auto_merged');
  const remembered = rows.filter((r): r is Remembered => r.kind === 'remembered');
  return (
    <>
      {error && <p className="err" role="alert">{error}</p>}
      {merged.length > 0 && (
        <div className="dupsec">
          <h4 className="sec-h">Merged automatically (last 14 days)</h4>
          <ul className="mlist">
            {merged.map((r) => {
              const done = !!undone[r.loserId];
              return (
                <li key={r.loserId} className={`mrow${done ? ' undone' : ''}`} data-mkey={r.loserId}>
                  <span className="mt">
                    <strong>{r.title}</strong>
                    <span className="src-meta">{[whenText(r), r.venue].filter(Boolean).join(' · ')}</span>
                    {done ? (
                      <span className="src-meta" tabIndex={-1} data-ack={r.loserId}>
                        Undone. Both listings are back on the site; the guard will not merge this pair again.
                      </span>
                    ) : (
                      <span className="src-meta">{`${r.note ? `${r.note} ` : ''}Kept the older listing; the newer copy is hidden.`}</span>
                    )}
                  </span>
                  {!done &&
                    (r.undoable ? (
                      <button type="button" className="btn ghost sm" disabled={!!busy[r.loserId]} onClick={() => onUndo(r)}>Undo</button>
                    ) : (
                      <span className="src-meta">{"Can't undo: changed since"}</span>
                    ))}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="dupsec">
        <h4 className="sec-h">Remembered as not the same</h4>
        {remembered.length === 0 ? (
          <p className="empty">Nothing remembered. Pairs you mark Not the same show up here.</p>
        ) : (
          <ul className="mlist">
            {remembered.map((r) => (
              <li key={pairKey(r)} className="mrow" data-hkey={pairKey(r)}>
                <span className="mt">
                  <strong>{r.titleA} / {r.titleB}</strong>
                  <span className="src-meta">
                    {[r.venue, r.scope === 'titles_at_venue' ? 'covers future dates at this place' : 'these two only'].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <button type="button" className="btn ghost sm" disabled={!!busy[pairKey(r)]} onClick={() => onAskAgain(r)}>Ask again</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
