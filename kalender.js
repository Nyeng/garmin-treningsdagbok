// Legger planen ved siden av kalenderen, så øktvalget kan tas med kveldene i
// tankene — og foreslår bytte når en hardøkt kolliderer med en kveldsavtale.
//
//   node kalender.js               # 14 dager fra i dag
//   node kalender.js --dager 7
//   node kalender.js --fra 2026-12-07
//
// Kilde, i denne rekkefølgen:
//   1. GCAL_ICS_URL er satt  → live fra kalenderen, med titler
//   2. ellers                → data/kalender.json fra synken, uten titler
//                              (git pull i data-repoet først for ferske tall)
// Den andre er normalen: adressen bor som secret i data-repoet, ikke på maskinen.
//
// Reglene ligger i lib/kalender.js (vurderPlan), delt med dashboardet.
// Verktøyet foreslår, det flytter ingenting — endringen gjøres i plan.json.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, ROOT } from './lib/paths.js';
import { blirSki } from './lib/plan.js';
import { hentAvtaler, lokalDato, plussDager, ukedag, kortDato, tidsrom, erHard, erLangtur, vurderPlan, REGLER } from './lib/kalender.js';

const args = process.argv.slice(2);
const arg = (navn, std) => {
    const i = args.indexOf(navn);
    return i >= 0 ? args[i + 1] : std;
};
const antallDager = Number(arg('--dager', 14));
const idag = lokalDato(new Date());
const fraDato = arg('--fra', idag);
const datoer = Array.from({ length: antallDager }, (_, i) => plussDager(fraDato, i));

const PLAN = [join(DATA, 'plan.json'), join(ROOT, 'plan.json')].find(existsSync);
const plan = PLAN ? JSON.parse(readFileSync(PLAN, 'utf8')) : {};
// Skidager vises og vurderes som skiøkta, ikke løpeøkta (se lib/plan.js).
const økter = (plan.workouts ?? []).map((ø) => (blirSki(plan, ø) ? { date: ø.date, name: `⛷ ${ø.ski}` } : ø));

let avtaler;
let kildeTekst;
if (process.env.GCAL_ICS_URL) {
    try {
        // Litt utenfor vinduet, så bytteforslag i kantene ser nabodagene.
        avtaler = await hentAvtaler({
            fraDato: plussDager(fraDato, -REGLER.maksFlytt),
            tilDato: plussDager(fraDato, antallDager + REGLER.maksFlytt),
        });
        kildeTekst = 'live fra kalenderen';
    } catch (e) {
        console.error(e.message);
        process.exit(1);
    }
} else {
    const fil = join(DATA, 'kalender.json');
    if (!existsSync(fil)) {
        console.error(`Fant verken GCAL_ICS_URL eller ${fil}.`);
        console.error('Kalenderen synkes av sync.yml i data-repoet — sjekk at secreten GCAL_ICS_URL er satt der, og kjør git pull.');
        process.exit(1);
    }
    const k = JSON.parse(readFileSync(fil, 'utf8'));
    avtaler = k.dager ?? {};
    kildeTekst = `kalender.json, dekker ${k.fra} – ${k.til}`;
    if (datoer.at(-1) >= k.til) console.log(`Merk: kalenderdataene går bare til ${k.til}.\n`);
}

const vurdering = vurderPlan({ økter, avtaler, datoer, idag });

console.log(`Plan mot kalender, ${kortDato(datoer[0])} – ${kortDato(datoer.at(-1))} (${kildeTekst})\n`);
for (const [i, dato] of datoer.entries()) {
    if (i > 0 && ukedag(dato) === 'man') console.log('');
    const dagens = økter.filter((ø) => ø.date === dato);
    const merke = dagens.some(erHard) ? '●' : dagens.some(erLangtur) ? '◆' : dagens.length ? '·' : ' ';
    console.log(`${merke} ${kortDato(dato)}  ${dagens.map((ø) => ø.name).join(' + ') || '—'}`);
    for (const a of avtaler[dato] ?? []) {
        console.log(`             ${tidsrom(a).padEnd(11)}  ${a.tittel ?? ''}`.trimEnd());
    }
    for (const [j, tekst] of (vurdering[dato]?.advarsler ?? []).entries()) {
        console.log(`  ${j === 0 ? '⚠' : ' '} ${tekst}`);
    }
}
console.log('\n● hardøkt   ◆ langtur   · rolig');
