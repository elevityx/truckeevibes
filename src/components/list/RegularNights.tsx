import { NIGHT_DAY_LABEL, nightTime, pacificNightDay, type RegularNight } from '@/lib/regularNights';

interface Props { nights: readonly RegularNight[]; now: number | null }

export default function RegularNights({ nights, now }: Props) {
  if (!nights.length) return null;
  const tonight = now != null ? pacificNightDay(now) : null;
  return (
    <section className="rn" aria-labelledby="rn-h">
      <h2 id="rn-h" className="rn-h">Regular nights</h2>
      <p className="rn-sub">Weekly specials local spots list on their own sites. Not events: check the venue&apos;s page before you go.</p>
      <ul className="rn-list">
        {nights.map((n) => {
          const isTonight = tonight === n.weekday;
          const time = nightTime(n.start, n.end);
          return (
            <li key={`${n.hostUrl}|${n.label}`} className={`rn-item${isTonight ? ' is-tonight' : ''}`}>
              <span className="rn-day">{NIGHT_DAY_LABEL[n.weekday]}</span>
              {isTonight && <span className="rn-tonight">Tonight</span>}
              <span className="rn-label">{n.label}</span>
              <span className="rn-where">{n.venue}, {n.town}</span>
              {time ? <span className="rn-time">{time}</span> : null}
              <a
                className="rn-link"
                href={n.hostUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Venue page: ${n.label} at ${n.venue} (opens in a new tab)`}
              >
                Venue page
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}