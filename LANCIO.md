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
- `sendDueReminders` (europe-west1, già esistente): ora gestisce ricorrenze annuali/"ogni N" e più promemoria per impegno.
- `notifyMembersOnItemChange`, `notifyMembersOnItemDelete`, `notifyMembersOnComment` (europe-west8): avvisi su modifiche,
  eliminazioni e commenti negli spazi condivisi. Pubblica le regole Firestore insieme (`--only functions,firestore:rules`).
- Indici Firestore nuovi (finestra dello storico per i dipendenti): `firebase deploy --only firestore:indexes`
  **prima** di pubblicare l'app, altrimenti le query dei dipendenti falliscono finché gli indici non sono pronti.
- `calendarFeed` (HTTP pubblico, europe-west8) e `rotateCalendarFeed`: feed iCal per Google/Apple/Outlook.
  Servono anche il rewrite di Hosting `/feed/**` (già in firebase.json): pubblica `functions` **prima** di `hosting`.
  Prova: Impostazioni › Calendari › Collega il calendario, poi apri il link copiato: deve scaricare un file .ics.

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

## 5. Abbonamenti con Stripe

Il codice è pronto ma spento: in beta l'app è tutta gratuita e i limiti non si applicano.

1. **Account Stripe** a nome della ditta (serve la P.IVA). Attiva **Stripe Tax** (registrazione IVA Italia, e OSS se vendi
   a privati in altri Paesi UE) oppure, se preferisci gestire l'IVA a mano, togli `automatic_tax` in `billing/src/index.ts`.
2. **Prodotti e prezzi** (in EUR, ricorrenti):
   - Famiglia: 2,99 €/mese e 24,99 €/anno, *IVA inclusa* (tax behavior: inclusive)
   - Lavoro: 9 €/mese e 90 €/anno, *IVA esclusa* (tax behavior: exclusive)
   - Posto extra Lavoro: 1 €/mese e 10 €/anno per persona, IVA esclusa
   - Coupon fondatori: 50%, durata *repeating* 12 mesi (facoltativo)
3. **Customer Portal** (Settings › Billing › Customer portal): consenti disdetta a fine periodo, cambio piano tra i prezzi
   sopra, aggiornamento del metodo di pagamento, download delle fatture. Lingua italiana.
4. **Email ai clienti** (Settings › Emails): ricevute, pagamento non riuscito, fine prova in arrivo, rinnovo annuale.
   **Retry automatici** (Settings › Subscriptions › Smart retries): poi "annulla l'abbonamento".
5. **Segreti e parametri delle funzioni**:
   ```
   firebase functions:secrets:set STRIPE_SECRET_KEY        # sk_live_...
   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET    # whsec_... (dal punto 6)
   cp billing/.env.example billing/.env.agendly-372bf      # e compila gli ID dei prezzi
   firebase deploy --config firebase.billing.json --only functions
   ```
6. **Webhook** (Developers › Webhooks): URL della funzione `stripeWebhook`
   (`https://europe-west8-agendly-372bf.cloudfunctions.net/stripeWebhook`), eventi
   `checkout.session.completed`, `customer.subscription.*`, `invoice.paid`, `invoice.payment_failed`.
7. **App**: nel `.env` di build `VITE_BILLING_ENABLED=true`, poi build e deploy dell'hosting.
8. **Accendi i limiti** quando vuoi che valgano: in Firestore crea il documento `config/billing` con `enforce: true`.
   Chi ha già più persone del suo piano non perde nessuno: semplicemente non può aggiungerne altre.
9. **Prova end-to-end in modalità test** prima del live: chiavi `sk_test_`, carta `4242 4242 4242 4242`,
   controlla che dopo il pagamento la pagina Piano mostri "Prova gratuita fino al…".

### Fattura elettronica

Stripe emette ricevute e fatture, ma **non le invia allo SDI**. Per la fattura elettronica serve un collegamento
(per esempio Fatture in Cloud, Aruba o un'app del marketplace Stripe che invia le fatture allo SDI).
Chiedi al commercialista quale regime e flusso usare per privati (Famiglia) e aziende (Lavoro).

## Controlli automatici (CI)

Ogni pull request esegue lint, controllo dei tipi, build e test con l'emulatore (`.github/workflows/ci.yml`).
Non pubblica nulla. Su un repository privato usa i minuti gratuiti di GitHub Actions (circa 4 minuti per esecuzione).

## Monitoraggio errori

- Gli errori dell'app arrivano a `/api/errori` (funzione `clientErrors`, europe-west8) e finiscono nei log di Google Cloud.
  Pubblica `functions` prima di `hosting` (rewrite in firebase.json).
- Console Google Cloud › **Error Reporting**: attiva le notifiche email per i nuovi errori.
- Con un dominio personalizzato aggiungilo a `ALLOWED_ORIGINS` in `functions/src/clientErrors.ts`.
- Informativa privacy: cita i log tecnici degli errori (pagina, browser, messaggio; nessun dato personale), conservati 30 giorni.

## Email

Verifica indirizzo e reset password le manda Firebase Authentication: in Console › Authentication › Modelli
imposta lingua italiana e mittente (es. `noreply@<tuo-dominio>`, con il record DNS che la console indica).
Ricevute e fatture le manda Stripe (Impostazioni › Email clienti) quando la fatturazione è attiva.
