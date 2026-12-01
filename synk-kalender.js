// Synker kveldsblokkene fra den private kalenderen til data/kalender.json.
// Kjøres av sync.yml i data-repoet, med GCAL_ICS_URL som secret.
//
//   GCAL_ICS_URL=... node synk-kalender.js
//
// Skriver BARE klokkeslett, aldri titler (se lib/kalender.js). Fila har ikke
// noe tidsstempel, så den endrer seg — og gir en commit — bare når kalenderen
// faktisk har endret seg.
//
// Feiler aldri synken: mangler secreten eller svarer ikke kalenderen, skrives
// en advarsel og den gamle fila blir stående. Garmin-dataene er viktigere enn
// kalenderen.

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA } from './lib/paths.js';
import { hentAvtaler, tilBlokker, lokalDato, plussDager } from './lib/kalender.js';

// Tre uker fram dekker «neste uke» i dashboardet med god margin. To dager
// bakover gjør at bytteforslag tidlig i uka ser hva som lå før.
const BAKOVER = 2;
const FRAMOVER = 21;

const advar = (tekst) => console.log(process.env.GITHUB_ACTIONS ? `::warning::${tekst}` : tekst);

if (!process.env.GCAL_ICS_URL) {
    advar('GCAL_ICS_URL er ikke satt — hopper over kalendersynken. Sett den med: gh secret set GCAL_ICS_URL --repo <data-repo>');
    process.exit(0);
}

const idag = lokalDato(new Date());
const fra = plussDager(idag, -BAKOVER);
const til = plussDager(idag, FRAMOVER);

let avtaler;
try {
    avtaler = await hentAvtaler({ fraDato: fra, tilDato: til });
} catch (e) {
    advar(`Kalendersynken feilet: ${e.message}. Beholder forrige kalender.json.`);
    process.exit(0);
}

const fil = join(DATA, 'kalender.json');
const innhold = JSON.stringify({
    note: 'Kveldsblokker fra privat kalender, uten titler — skrevet av synk-kalender.js. Ikke rediger for hånd.',
    fra,
    til,
    dager: tilBlokker(avtaler),
}, null, 2) + '\n';

const gammel = existsSync(fil) ? readFileSync(fil, 'utf8') : '';
if (gammel === innhold) {
    console.log('kalender.json er uendret.');
} else {
    writeFileSync(fil, innhold);
    const antall = Object.values(avtaler).reduce((s, l) => s + l.length, 0);
    console.log(`kalender.json oppdatert: ${antall} avtaler ${fra} – ${til}.`);
}
