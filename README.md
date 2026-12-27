# Reservatório de Estudos — RemNote plugin

Personal (unlisted) plugin that imports the flashcards I approve in my own study app,
"Reservatório de Estudos", into RemNote.

## What it does

- Every 20 seconds while RemNote is open (can be turned off in the settings), it asks my app for
  approved flashcards that were not imported yet and creates them in a "Reservatório" inbox document,
  using RemNote syntax (`>>`, `{{cloze}}`, `>>>`, `<<`, `<<<`).
- If I wrote an extra note for the card in the app, it is added under the card as an "Extra Card Detail"
  child (the same as typing `/ecd`), so it shows when the card is flipped. Images I attached to that note are added too.
- The question that originated the card (screenshot; without one, a link to it on the question bank's site, or its text if there is no link) is added as
  another "Extra Card Detail", so I can see why the card matters. Can be turned off in the settings.
- After creating a card, it tells the app the card was imported, so it is never imported twice.
- Optional "smart placement": it suggests where each new card belongs in my notes and opens a popup
  so I can confirm, pick another place, or leave it in the inbox. Nothing is moved without my confirmation.
- Cards made from a "mix-up" table (two things I keep confusing) go straight to a single "Confusões" document,
  with no placement suggestion and no popup to choose a place. If I move or rename that document, the plugin keeps using it.
- When I miss a question about something I already have a card for, I can ask in the app to reset that card.
  The plugin looks for it, shows the best matches, and resets only the card I confirm (same as `/reset` on that
  bullet: descendants are not touched and past reviews stay in the statistics).

## Data and privacy (third-party service disclosure)

This plugin talks to **one external service: my own app** (default
`https://reservatorio-estudos-28nm.vercel.app`, configurable in the plugin settings), authenticated with a
personal token that the user pastes in the settings.

- It **downloads** the user's approved flashcards from that app.
- Question screenshots and the images I attach are **not copied** into RemNote: the card stores a long, signed (unguessable) link to my app.
  Anyone who has that exact link can open that image.
- It **sends** back the ids of the cards it imported.
- If "smart placement" is on, it **sends** the card text plus the names of up to 25 candidate Rems
  (titles of the user's own notes that share words with the card) to the app, which asks Google Gemini
  to choose the best place. Turn the setting off to never send note titles.
- When I ask to reset a card, and "smart placement" is on, it **sends** the text and location of up to 25 similar
  cards to the app, which asks Google Gemini which one I forgot. It also reports back the text of the card I reset.

No data goes anywhere else. Without a token the plugin does nothing.

## Permissions

`All / ReadCreateModifyDelete` is needed to create the inbox document and the cards, to read note titles
for the placement suggestion, to move a card to the place the user confirms, and to reset a card the user confirms.

## Development

```bash
npm install
npm run dev     # http://localhost:8080 ("Develop from localhost" in RemNote)
npm run build   # creates PluginZip.zip (for "Upload plugin")
```

---

### Em português (para mim)

Importa os flashcards aprovados no Reservatório para o RemNote, sozinho, e sugere o lugar certo de cada um.
Token: Reservatório → Configurações → Plugin do RemNote → "Copiar token" → colar em RemNote → Configurações → Plugins.
