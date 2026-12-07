# Checklist di lancio commerciale

Tutto ciò che serve per passare da beta gratuita a servizio a pagamento. Il codice è già pronto:
questa lista elenca solo i dati da inserire e le impostazioni da attivare nelle console.

## 1. Quando hai la P.IVA: dati dell'azienda

Cerca nel repo questi segnaposto e sostituiscili ovunque (`grep -rn "\[RAGIONE SOCIALE\]\|\[P.IVA\]\|\[INDIRIZZO SEDE\]\|\[PEC\]\|\[CITTÀ DEL FORO\]" public`):

| Segnaposto | Dove | Esempio |
| --- | --- | --- |
| `[RAGIONE SOCIALE]` | privacy, termini, dpa | Frame Lab di Mario Rossi |
| `[INDIRIZZO SEDE]` | privacy, termini, dpa | Via Roma 1, 00100 Roma (RM) |
| `[P.IVA]` | privacy, termini, dpa | 01234567890 |
| `[PEC]` | privacy, termini, dpa | framelab@pec.it |
| `[CITTÀ DEL FORO]` | termini | Roma |

Poi togli i riquadri `<div class="todo">…</div>` in `public/privacy.html`, `public/termini.html` e `public/dpa.html`
e falli rileggere a un consulente.

Se cambi il testo dei Termini in modo sostanziale, aggiorna `TERMS_VERSION` in `src/lib/account.ts`:
chi è già registrato vedrà il banner per accettare la nuova versione.

## 2. Firebase Authentication (console)

- **Password policy**: Authentication › Settings › Password policy › minimo 8 caratteri, lettere maiuscole, minuscole e numeri, modalità *Require*.
- **Modelli email in italiano**: Authentication › Templates (verifica email, reset password, cambio email): mittente "Agendly", lingua italiana.
- **Domini autorizzati**: aggiungi il dominio definitivo quando lo avrai.

## 3. Deploy delle Cloud Functions

Le nuove funzioni richiedono un deploy delle functions (`firebase deploy --only functions`):

- `deleteAccount` (europe-west8): eliminazione account dall'app.

## 4. Sicurezza (console)

- **App Check** (Console Firebase › App Check): registra l'app web con **reCAPTCHA Enterprise**, copia la chiave del sito in
  `VITE_APPCHECK_SITE_KEY` nel `.env` di build e ripubblica. Lascia per una o due settimane in modalità *monitoraggio*;
  quando le metriche mostrano solo richieste verificate, attiva **Enforce** per Firestore, Authentication e Cloud Functions.
- **Content-Security-Policy**: è in `firebase.json`. Prima di pubblicarla in produzione provala su un canale di anteprima
  (`firebase hosting:channel:deploy prova`) e controlla login con Google, notifiche e creazione impegni. Se aggiungi un
  dominio personalizzato per il login (`authDomain`), aggiungilo a `frame-src`.
- **Backup**: Firestore › Disaster recovery › pianificazione backup giornaliera con conservazione 30 giorni
  (oppure `gcloud firestore backups schedules create --database='(default)' --recurrence=daily --retention=30d`)
  e attiva il **Point-in-time recovery** (7 giorni).
- **Accesso alla console**: verifica in due passaggi sull'account Google proprietario del progetto e nessun altro proprietario.
- **Avvisi di budget**: Google Cloud › Fatturazione › Budget e avvisi (es. 20 € al mese, avviso al 50/90/100%).
