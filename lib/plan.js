// Felles tolkning av plan.json utover selve stegene (de ligger i workout-spec.js).
//
// SKIFØRE. Øverst i plan.json:
//
//   "skifore": false
//
// og på økter som kan bli en skiøkt:
//
//   { "date": "...", "name": "Rolig 8 km", "ski": "Ski 1-1,5 t rolig", "steps": [...] }
//
// Settes "skifore" til true, blir hver økt med "ski" en skidag: push-plan.js
// pusher ikke løpeøkta (og rydder bort en som alt ligger der, fordi dagen
// fortsatt er innenfor planens spenn), og dashboardet viser ski-teksten. Settes
// den tilbake til false, kommer løpeøktene tilbake ved neste push.
//
// Økter uten "ski" påvirkes aldri. Kvalitetsøktene står derfor uansett.

/** Er skiføre slått på i planen? Bare en ekte true teller. */
export const skiføre = (plan) => plan?.skifore === true;

/** Blir denne økta en skiøkt nå? */
export const blirSki = (plan, økt) => skiføre(plan) && typeof økt?.ski === 'string' && økt.ski.length > 0;
