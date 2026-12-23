# Noteringar

En anteckningsapp för iPad och telefon, gjord för att skriva för hand. Den körs i webbläsaren och läggs på hemskärmen.

- Anteckningarna sparas bara på enheten, i webbläsarens databas. Det finns ingen server, och sidan är spärrad från att skicka data (`connect-src 'none'` i `index.html`).
- Appen fungerar offline.
- Säkerhetskopian är en okrypterad JSON-fil som du själv sparar.

Lägg aldrig säkerhetskopior i det här repot. Det är öppet för alla.

## Ändra appen

Det finns inget byggsteg. Höj `VERSION` i `sw.js` vid varje ändring, annars får enheterna inte den nya versionen. Lägg till nya filer i listan `FILES` i samma fil.

Strecken ritas med [perfect-freehand](https://github.com/steveruizok/perfect-freehand) (MIT).
