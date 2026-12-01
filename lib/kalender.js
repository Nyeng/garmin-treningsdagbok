// Privat kalender (iCal/ICS) → kveldsblokker per dag → vurdering mot planen.
//
// Kilden er GCAL_ICS_URL — for Google Kalender den «hemmelige adressen i
// iCal-format» under Innstillinger → kalenderen → Integrer kalender. Den
// adressen ER en nøkkel: alle som har den, leser hele kalenderen. Den ligger
// derfor som secret i data-repoet (sync.yml), aldri i en fil. En vanlig filsti
// godtas også, så logikken kan testes mot en lokal .ics.
//
// To lag, med vilje:
//   hentAvtaler()  avtaler MED titler — lever bare i minnet
//   tilBlokker()   samme avtaler UTEN titler — det eneste som skrives til disk
//                  (data/kalender.json). Klokkeslett sier når du er opptatt;
//                  titlene sier hvor og med hvem, og de forlater aldri prosessen.
//
// vurderPlan() er reglene, og deles av kalender.js (terminal) og
// build-dashboard.js — legg dem aldri i bare den ene.

import { readFile } from 'node:fs/promises';
import ical from 'node-ical';

export const TZ = 'Europe/Oslo';

export const REGLER = {
    // Hardøkta legges på hjemveien (kl. ~16). En avtale som starter før dette
    // gjør at draget blir stresset eller kuttet.
    tidligKveldFør: 18 * 60 + 30,
    // Alt som overlapper dette vinduet regnes som en kveldsavtale.
    kveldFra: 16 * 60,
    // Langtur i helga: avtaler i dette vinduet skyver langturen.
    langturVindu: [8 * 60, 14 * 60],
    // Hvor langt et bytte kan flytte en hardøkt.
    maksFlytt: 2,
    // Dager en hardøkt aldri flyttes til. Fredag går macen hjem med kollektiv
    // og er hviledagen — en hardøkt der er ikke et bytte, det er en ny økt.
    aldriTil: ['fre'],
};

const datoFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const tidFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

/** "YYYY-MM-DD" for et tidspunkt, i norsk tid. */
export const lokalDato = (d) => datoFmt.format(d);
/** "HH:MM" for et tidspunkt, i norsk tid. */
export const lokalTid = (d) => tidFmt.format(d);
const tilMinutt = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
};
const tilHhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// Datoaritmetikk på rene datoer (UTC-midnatt), så sommertid ikke flytter noe.
export const tilDate = (iso) => new Date(`${iso}T00:00:00Z`);
export const plussDager = (iso, n) => {
    const d = tilDate(iso);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
export const ukedag = (iso) => ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'][tilDate(iso).getUTCDay()];
export const kortDato = (iso) => `${ukedag(iso)} ${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

async function lesKilde(kilde) {
    if (/^https?:\/\//.test(kilde)) {
        const res = await fetch(kilde);
        // Aldri ta med adressen i feilmeldingen: den havner i Actions-loggen.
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
 * Henter avtaler for datoene [fraDato, tilDato) og grupperer dem per lokal dato:
 *   { "2026-12-01": [{ tittel, heldag, fra: "17:30", til: "20:00" }], ... }
 * Heldag har fra "00:00" og til "24:00". En avtale over midnatt legges på
 * startdagen og kuttes ved midnatt.
 */
export async function hentAvtaler({ fraDato, tilDato, kilde = process.env.GCAL_ICS_URL }) {
    if (!kilde) throw new Error('GCAL_ICS_URL er ikke satt.');
    const data = ical.sync.parseICS(await lesKilde(kilde));
    // Litt romslig vindu for utvidelsen; datofilteret under er det som teller.
    const fra = tilDate(plussDager(fraDato, -1));
    const til = tilDate(plussDager(tilDato, 1));
    const perDag = {};
    const legg = (dato, avtale) => {
        if (dato >= fraDato && dato < tilDato) (perDag[dato] ??= []).push(avtale);
    };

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
            if (f.isFullDay ?? ev.datetype === 'date') {
                for (const dato of heldagsDatoer(f.start, f.end)) legg(dato, { tittel, heldag: true, fra: '00:00', til: '24:00' });
                continue;
            }
            const start = new Date(f.start);
            const slutt = f.end ? new Date(f.end) : start;
            const dato = lokalDato(start);
            legg(dato, { tittel, heldag: false, fra: lokalTid(start), til: lokalDato(slutt) === dato ? lokalTid(slutt) : '24:00' });
        }
    }
    for (const liste of Object.values(perDag)) liste.sort((a, b) => a.fra.localeCompare(b.fra));
    return perDag;
}

/** Samme struktur uten titler — det eneste som får skrives til disk. */
export function tilBlokker(perDag) {
    return Object.fromEntries(Object.entries(perDag).sort(([a], [b]) => a.localeCompare(b)).map(([dato, liste]) => [
        dato,
        liste.map((a) => (a.heldag ? { heldag: true } : { fra: a.fra, til: a.til })),
    ]));
}

const fraMin = (a) => (a.heldag ? 0 : tilMinutt(a.fra));
const tilMin = (a) => (a.heldag ? 1440 : tilMinutt(a.til));
/** "17:30–20:00", eller "hele dagen". */
export const tidsrom = (a) => (a.heldag ? 'hele dagen' : `${a.fra}–${a.til === '24:00' ? '23:59' : a.til}`);
/** Avtalens navn hvis vi har det (bare live), ellers tidsrommet. */
const omtale = (a) => (a.tittel ? `«${a.tittel}»` : a.heldag ? 'en heldagsavtale' : `en avtale ${tidsrom(a)}`);

/** Hardøkt = minst ett steg med fartsmål. Det er slik planen markerer kvalitet. */
export const erHard = (ø) => (ø?.steps ?? []).some((s) => s.pace);
export const erLangtur = (ø) => /langtur/i.test(ø?.name ?? '');

/**
 * Vurderer planen mot kalenderen for de gitte datoene.
 *   økter   plan.json → workouts
 *   avtaler { dato: [avtale|blokk] } — fra hentAvtaler() eller kalender.json
 *   idag    "YYYY-MM-DD"; bytter foreslås aldri bakover i tid
 * Returnerer { dato: { kveld: [...], advarsler: [tekst, ...] } } for datoer
 * som har noe å si.
 */
export function vurderPlan({ økter, avtaler, datoer, idag }) {
    const perDato = {};
    for (const ø of økter) (perDato[ø.date] ??= []).push(ø);
    const hardDag = (d) => (perDato[d] ?? []).some(erHard);
    const langturDag = (d) => (perDato[d] ?? []).some(erLangtur);
    const kveld = (d) => (avtaler[d] ?? []).filter((a) => tilMin(a) > REGLER.kveldFra);
    const tidligKveld = (d) => kveld(d).find((a) => fraMin(a) < REGLER.tidligKveldFør);

    function finnBytte(dato) {
        for (let avstand = 1; avstand <= REGLER.maksFlytt; avstand++) {
            for (const retning of [1, -1]) {
                const k = plussDager(dato, retning * avstand);
                if (k < idag) continue;
                if (REGLER.aldriTil.includes(ukedag(k))) continue;
                if (hardDag(k) || langturDag(k) || tidligKveld(k)) continue;
                // Ingen hardøkt dagen før eller etter (bortsett fra den som
                // flyttes, som jo forsvinner fra sin gamle dag).
                if ([plussDager(k, -1), plussDager(k, 1)].filter((n) => n !== dato).some(hardDag)) continue;
                return k;
            }
        }
        return null;
    }

    const ut = {};
    for (const dato of datoer) {
        const advarsler = [];
        if (hardDag(dato)) {
            const kræsj = tidligKveld(dato);
            if (kræsj) {
                advarsler.push(`Hardøkt og ${omtale(kræsj)}.`);
                const k = finnBytte(dato);
                const navn = (perDato[k] ?? []).map((ø) => ø.name).join(' + ') || 'ingen økt';
                advarsler.push(k
                    ? `Forslag: bytt med ${kortDato(k)} (${navn}) — kvelden er ledig og ingen hardøkt ligger inntil.`
                    : 'Ingen ledig dag innen to døgn som ikke legger to hardøkter inntil hverandre.');
                if (!['lør', 'søn'].includes(ukedag(dato))) {
                    advarsler.push('Alternativ: dragene på vei INN om morgenen (krever at macen ble liggende på jobb natta før).');
                }
            }
        }
        if (langturDag(dato)) {
            const [fra, til] = REGLER.langturVindu;
            const kræsj = (avtaler[dato] ?? []).find((a) => fraMin(a) < til && tilMin(a) > fra);
            if (kræsj?.heldag) advarsler.push(`${kræsj.tittel ? `«${kræsj.tittel}» står som` : 'Det står en'} heldagsavtale — sjekk om den tar formiddagen før langturen.`);
            else if (kræsj) advarsler.push(`Langtur og ${omtale(kræsj)} kl. ${kræsj.fra} — flytt til den andre helgedagen, eller løp tidlig.`);
        }
        const k = kveld(dato);
        if (k.length || advarsler.length) ut[dato] = { kveld: k, advarsler };
    }
    return ut;
}
