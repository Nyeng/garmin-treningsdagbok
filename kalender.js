// Legger planen ved siden av kalenderen, så øktvalget kan tas med kveldene i
// tankene — og foreslår bytte når en hardøkt kolliderer med en kveldsavtale.
//
//   node kalender.js               # 14 dager fra i dag
//   node kalender.js --dager 7
//   node kalender.js --fra 2026-12-07
//
// Krever GCAL_ICS_URL (se lib/kalender.js). Leser plan.json fra data-repoet.
// Skriver ingenting: avtaletitlene vises i terminalen og forsvinner der.
//
// Reglene er bevisst enkle og står samlet under REGLER. Verktøyet foreslår,
// det flytter ingenting — endringen gjøres i plan.json som før.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, ROOT } from './lib/paths.js';
import { hentAvtaler, lokalDato, lokalTid } from './lib/kalender.js';

const REGLER = {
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

const args = process.argv.slice(2);
const arg = (navn, std) => {
    const i = args.indexOf(navn);
    return i >= 0 ? args[i + 1] : std;
};
const antallDager = Number(arg('--dager', 14));
const fraDato = arg('--fra', lokalDato(new Date()));

const PLAN = [join(DATA, 'plan.json'), join(ROOT, 'plan.json')].find(existsSync);
const økter = PLAN ? (JSON.parse(readFileSync(PLAN, 'utf8')).workouts ?? []) : [];

// Datoaritmetikk på rene datoer (UTC-midnatt), så sommertid ikke flytter noe.
const tilDate = (iso) => new Date(`${iso}T00:00:00Z`);
const plussDager = (iso, n) => {
    const d = tilDate(iso);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const ukedag = (iso) => ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'][tilDate(iso).getUTCDay()];
const kort = (iso) => `${ukedag(iso)} ${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Hardøkt = minst ett steg med fartsmål. Det er slik planen markerer kvalitet. */
const erHard = (ø) => (ø?.steps ?? []).some((s) => s.pace);
const erLangtur = (ø) => /langtur/i.test(ø?.name ?? '');

const datoer = Array.from({ length: antallDager }, (_, i) => plussDager(fraDato, i));
const planPerDag = Object.fromEntries(økter.filter((ø) => datoer.includes(ø.date)).map((ø) => [ø.date, ø]));

// Hent litt utenfor vinduet, så bytteforslag i kantene ser nabodagene.
let avtaler;
try {
    avtaler = await hentAvtaler({
        fra: tilDate(plussDager(fraDato, -REGLER.maksFlytt)),
        til: tilDate(plussDager(fraDato, antallDager + REGLER.maksFlytt)),
    });
} catch (e) {
    console.error(e.message);
    process.exit(1);
}

const kveldsavtaler = (dato) => (avtaler[dato] ?? []).filter((a) => a.heldag || a.tilMin > REGLER.kveldFra);
const tidligKveld = (dato) =>
    kveldsavtaler(dato).find((a) => a.heldag || a.fraMin < REGLER.tidligKveldFør);

// Hent planen også for nabodager utenfor vinduet, ellers kan et bytte legge to
// hardøkter etter hverandre over kanten.
const alleØkter = Object.fromEntries(økter.map((ø) => [ø.date, ø]));
const hardDag = (dato) => erHard(alleØkter[dato]);

function finnBytte(dato) {
    for (let avstand = 1; avstand <= REGLER.maksFlytt; avstand++) {
        for (const retning of [1, -1]) {
            const kandidat = plussDager(dato, retning * avstand);
            if (kandidat < lokalDato(new Date())) continue;
            if (REGLER.aldriTil.includes(ukedag(kandidat))) continue;
            const ø = alleØkter[kandidat];
            if (erHard(ø) || erLangtur(ø)) continue;
            if (tidligKveld(kandidat)) continue;
            // Ingen hardøkt dagen før eller etter kandidaten (bortsett fra den
            // som flyttes, som jo forsvinner fra sin gamle dag).
            const naboer = [plussDager(kandidat, -1), plussDager(kandidat, 1)].filter((n) => n !== dato);
            if (naboer.some(hardDag)) continue;
            return { kandidat, økt: ø };
        }
    }
    return null;
}

console.log(`Plan mot kalender, ${kort(datoer[0])} – ${kort(datoer.at(-1))}\n`);
let forrigeUke = null;
for (const dato of datoer) {
    // Linje mellom ISO-uker (mandag).
    if (ukedag(dato) === 'man' && forrigeUke !== null) console.log('');
    forrigeUke = dato;

    const ø = planPerDag[dato];
    const merke = erHard(ø) ? '●' : erLangtur(ø) ? '◆' : ø ? '·' : ' ';
    console.log(`${merke} ${kort(dato)}  ${ø?.name ?? '—'}`);
    for (const a of avtaler[dato] ?? []) {
        const tid = a.heldag ? 'hele dagen ' : `${lokalTid(a.start)}–${hhmm(a.tilMin === 1440 ? 1439 : a.tilMin)}`;
        console.log(`             ${tid}  ${a.tittel}`);
    }

    if (erHard(ø)) {
        const kollisjon = tidligKveld(dato);
        if (kollisjon) {
            const når = kollisjon.heldag ? 'en heldagsavtale' : `en avtale kl. ${lokalTid(kollisjon.start)}`;
            const bytte = finnBytte(dato);
            console.log(`  ⚠ Hardøkt og ${når}.`);
            if (bytte) {
                console.log(`    Forslag: bytt med ${kort(bytte.kandidat)} (${bytte.økt?.name ?? 'ingen økt'}) — kvelden er ledig og ingen hardøkt ligger inntil.`);
            } else {
                console.log('    Ingen ledig dag innen to døgn som ikke legger to hardøkter inntil hverandre.');
            }
            if (!['lør', 'søn'].includes(ukedag(dato))) {
                console.log('    Alternativ: dragene på vei INN om morgenen (krever at macen ble liggende på jobb natta før).');
            }
        }
    }
    if (erLangtur(ø)) {
        const [fra, til] = REGLER.langturVindu;
        const kræsj = (avtaler[dato] ?? []).find((a) => a.heldag || (a.fraMin < til && a.tilMin > fra));
        if (kræsj?.heldag) {
            console.log(`  ⚠ «${kræsj.tittel}» står som heldagsavtale — sjekk om den tar formiddagen før langturen.`);
        } else if (kræsj) {
            console.log(`  ⚠ Langtur og «${kræsj.tittel}» kl. ${lokalTid(kræsj.start)} — flytt til den andre helgedagen, eller løp tidlig.`);
        }
    }
}
console.log('\n● hardøkt   ◆ langtur   · rolig');
