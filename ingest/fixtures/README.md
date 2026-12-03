# Fixtures

Fixtures keep the structure of a real source response (element names, field layout, date and time formats, markup) and replace
all human-written text with synthetic text. Rules:

- No real titles, descriptions, names, addresses or contact details. Use made-up text such as "Sample Concert" or "Example Hall".
- Keep dates, times, time zones and markup, because the parsers are tested against them.
- At most 64 KB per file and 2 MB in total, no image files. `npm run check:repo` enforces this.

## Mindbody (`ingest/fixtures/mindbody/`, B4)

Synthetic Mindbody schedule widget JSON (`class_sessions` HTML, `calendar`, `filters`) for `manualMindbody.test.ts` and Roundhouse manual-read tests.

## Proximity ICS (`ingest/fixtures/proximity/`, Lift Workspace #166)

Synthetic iCalendar feeds in the Proximity subscribe shape (`DTSTART;TZID=UTC:`, folded `URL` lines, `CLASS:PUBLIC`, `DTSTAMP`, `SEQUENCE`, `TRANSP`, no `LOCATION`, no `VTIMEZONE`) for `icsProximity.test.ts`. `lift-current.ics` mirrors today's real feed layout (two long-span series placeholders); `lift-mixed.ics` exercises title cleanup, members-only drops, and venue defaults; `lift-edge.ics` covers duplicate UIDs, a members-only RECURRENCE-ID override, CONFIDENTIAL, all-day and DURATION spans, a date-range prefix and a folded URL.
