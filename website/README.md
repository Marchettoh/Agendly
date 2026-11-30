# Agendly · sito vetrina

Sito di presentazione statico di Agendly (HTML, CSS e JS senza librerie né build). Stile Frame Lab, con palette e font della web app (blu `#2563EB`, notte `#0B1220`, Inter self-hosted).

```
website/
├── index.html        home: hero, casa e lavoro, simulatore "chi vede cosa", funzioni, ruoli, passi, FAQ, contatti
├── privacy.html      privacy policy (da completare con i dati del titolare e revisione legale)
├── cookie.html       cookie policy (solo strumenti tecnici)
├── assets/site.css   stili
├── assets/site.js    interazioni (menu, reveal, contatori, simulatore, timeline, banner cookie)
├── assets/fonts/     Inter variabile (latin)
├── assets/img/       immagine Open Graph 1200x630
├── robots.txt, sitemap.xml
└── firebase.json     hosting su un sito Firebase separato ("agendly-sito")
```

## Anteprima locale

Apri `index.html` nel browser, oppure da questa cartella: `npx serve .` (o `python -m http.server`).

## Pubblicazione su Firebase Hosting

La web app usa già il sito predefinito del progetto `agendly-372bf`; il sito vetrina va su un sito separato.

```bash
cd website
firebase hosting:sites:create agendly-sito   # solo la prima volta
firebase deploy --only hosting
```

Su Windows basta un doppio clic su `deploy-sito.cmd`. Poi in Firebase Console → Hosting → `agendly-sito` → Aggiungi dominio personalizzato, collega `agendly.framelabweb.it`.

## Prima di andare online

- Dominio: canonical, Open Graph e sitemap puntano a `https://agendly.framelabweb.it/`. Se il dominio è diverso, sostituiscilo in `index.html`, `privacy.html`, `cookie.html`, `robots.txt`, `sitemap.xml`.
- Link all'app: i pulsanti puntano a `https://agendly-372bf.web.app/accedi` e `/registrati`. Se la web app ha un dominio suo, aggiornali.
- Privacy e cookie: completa i dati del titolare (ragione sociale, indirizzo, P.IVA) e fai rivedere i testi da un consulente.
- Il sito descrive gli spazi Lavoro/Casa/Personale, la pagina Team e gli impegni assegnati: pubblicalo quando queste funzioni sono online nella web app.
- Se aggiungi analytics o pixel, serve un banner con consenso preventivo (oggi è solo informativo).
