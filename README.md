# Noteringar

En anteckningsapp för iPad och telefon, gjord för att skriva för hand. Den körs i webbläsaren och läggs på hemskärmen.

- Anteckningarna sparas bara på enheten, i webbläsarens databas. Det finns ingen server, och sidan är spärrad från att skicka data (`connect-src 'none'` i `index.html`).
- Appen fungerar offline.
- Det du exporterar eller säkerhetskopierar lämnar appen bara när du själv väljer det i delningsmenyn.
- Säkerhetskopian är en okrypterad JSON-fil som du själv sparar.

Lägg aldrig säkerhetskopior i det här repot. Det är öppet för alla.

## Ändra appen

Det finns inget byggsteg. Höj `VERSION` i `sw.js` vid varje ändring, annars får enheterna inte den nya versionen. Lägg till nya filer i listan `FILES` i samma fil.

Strecken ritas med [perfect-freehand](https://github.com/steveruizok/perfect-freehand) (MIT). PDF-filer visas med [PDF.js](https://github.com/mozilla/pdf.js) 5.4.624 (Apache 2.0), som klarar Safari 16.4 och senare. Den ligger i `lib/pdfjs`, från paketet `pdfjs-dist` (`legacy/build`, `wasm`, `standard_fonts`, `iccs`), med `.mjs` ändrat till `.js`.

Anteckningar och säkerhetskopior från version 1 och 2 ska alltid gå att läsa. Ändra databasen bara genom att höja `VERSION` i `js/db.js` och lägga till ett steg i `onupgradeneeded`.
