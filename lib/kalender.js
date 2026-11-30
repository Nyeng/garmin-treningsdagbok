// Leser en privat kalender (iCal/ICS) og gjør den om til avtaler per dag.
//
// Kilden er miljøvariabelen GCAL_ICS_URL — for Google Kalender den «hemmelige
// adressen i iCal-format» under Innstillinger → kalenderen → Integrer kalender.
// Den adressen ER en nøkkel: alle som har den, kan lese hele kalenderen. Den
// skal derfor bare ligge i ~/.zshrc (eller som secret), aldri i et repo.
//
//   export GCAL_ICS_URL='https://calendar.google.com/calendar/ical/.../basic.ics'
//
// En vanlig filsti godtas også, så logikken kan testes mot en lokal .ics.
//
// Ingenting herfra skrives til disk. Avtalene lever bare i minnet mens
// kalender.js kjører — titlene sier hvor du er og hvem du er med.

import { readFile } from 'node:fs/promises';
import ical from 'node-ical';

export const TZ = 'Europe/Oslo';

const datoFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const tidFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

/** "YYYY-MM-DD" for et tidspunkt, i norsk tid. */
export const lokalDato = (d) => datoFmt.format(d);
/** "HH:MM" for et tidspunkt, i norsk tid. */
export const lokalTid = (d) => tidFmt.format(d);
/** Minutter etter midnatt, i norsk tid. */
export const lokalMinutt = (d) => {
    const [h, m] = lokalTid(d).split(':').map(Number);
    return h * 60 + m;
};

async function lesKilde(kilde) {
    if (/^https?:\/\//.test(kilde)) {
        const res = await fetch(kilde);
        if (!res.ok) throw new Error(`Kalenderen svarte ${res.status} — er den hemmelige adressen tilbakestilt?`);
        return res.text();
    }
    return readFile(kilde, 'utf8');
}

// En heldagsavtale har DTSTART som dato, ikke tidspunkt. node-ical gir den som
// midnatt i MASKINENS tidssone (verifisert 30.11.2026 med TZ=Europe/Oslo, UTC
// og America/New_York) — ikke UTC, og ikke Europe/Oslo. Les derfor de lokale
// komponentene; UTC-komponentene gir dagen før på en norsk maskin.
function heldagsDatoer(start, slutt) {
    const iso = (d) => d.toISOString().slice(0, 10);
    const somDato = (x) => new Date(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()));
    const datoer = [];
    const d = somDato(start);
    const s = slutt ? somDato(slutt) : null;
    do {
        datoer.push(iso(d));
        d.setUTCDate(d.getUTCDate() + 1);
    } while (s && d < s);
    return datoer;
}

/**
 * Henter avtaler i [fra, til) og returnerer dem gruppert per lokal dato:
 *   { "2026-12-01": [{ tittel, heldag, start, slutt, fraMin, tilMin }], ... }
 * fraMin/tilMin er minutter etter midnatt i norsk tid (heldag: 0 og 1440).
 * En avtale over midnatt legges på startdagen.
 */
export async function hentAvtaler({ fra, til, kilde = process.env.GCAL_ICS_URL }) {
    if (!kilde) {
        throw new Error('GCAL_ICS_URL er ikke satt. Se toppen av lib/kalender.js.');
    }
    const data = ical.sync.parseICS(await lesKilde(kilde));
    const perDag = {};
    const legg = (dato, avtale) => (perDag[dato] ??= []).push(avtale);
    const fraDato = lokalDato(fra);
    const tilDato = lokalDato(til);

    for (const ev of Object.values(data)) {
        if (ev.type !== 'VEVENT') continue;
        if (ev.status === 'CANCELLED') continue;
        // «Ledig» (TRANSP:TRANSPARENT) er f.eks. påminnelser og bursdager — de
        // binder ingen kveld.
        if (ev.transparency === 'TRANSPARENT') continue;

        const forekomster = ev.rrule
            ? ical.expandRecurringEvent(ev, { from: fra, to: til, expandOngoing: true })
            : [{ start: ev.start, end: ev.end, isFullDay: ev.datetype === 'date', summary: ev.summary }];

        for (const f of forekomster) {
            const tittel = String(f.summary?.val ?? f.summary ?? ev.summary ?? '(uten tittel)');
            const heldag = f.isFullDay ?? ev.datetype === 'date';
            if (heldag) {
                for (const dato of heldagsDatoer(f.start, f.end)) {
                    if (dato >= fraDato && dato < tilDato) {
                        legg(dato, { tittel, heldag: true, start: f.start, slutt: f.end, fraMin: 0, tilMin: 1440 });
                    }
                }
                continue;
            }
            const start = new Date(f.start);
            const slutt = f.end ? new Date(f.end) : start;
            if (slutt <= fra || start >= til) continue;
            const dato = lokalDato(start);
            const tilMin = lokalDato(slutt) === dato ? lokalMinutt(slutt) : 1440;
            legg(dato, { tittel, heldag: false, start, slutt, fraMin: lokalMinutt(start), tilMin });
        }
    }
    for (const liste of Object.values(perDag)) liste.sort((a, b) => a.fraMin - b.fraMin);
    return perDag;
}
