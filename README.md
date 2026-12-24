# MiniTimer

Kompakte, schwebende Timer-Anwendung auf Basis von **React, TypeScript und Vite** — bestehend aus zwei Teilen in einem Repository mit gemeinsam genutzter Timer-Komponente (`src/shared/`):

1. **Eigenständige Web-App (installierbare PWA)** für GitHub Pages — ruhige, ablenkungsfreie Arbeitsfläche ohne Navbar/Footer inkl. direktem Download der Chrome Extension und optionalem **Document Picture-in-Picture** („Abkoppeln“).
2. **Chrome Extension (Manifest V3)** — injiziert verschiebbare Timer via **Shadow DOM** direkt auf beliebigen Websites mit **kontextbezogenem Pinning**:
   - **Normale Websites:** Pinning an die Dokument-Position (`position: absolute`, scrollt mit der Seite).
   - **Google Slides** (`docs.google.com/presentation/...`, Editor & Präsentation): Pinning an die aktuelle Folien-ID — ausgeblendet auf anderen Folien, läuft im Hintergrund exakt über `targetEndTime` weiter.

---

## Features des Timer-Mini-Fensters

- **Frei verschiebbar** per Maus & Touch (Viewport-Clamping).
- **Flüssiger SVG-Fortschrittsring** (`requestAnimationFrame`), pulsiert bei Ablauf rot/amber mit optionalem Web-Audio-Signalton (stummschaltbar).
- **Präzise Zeitlogik** über absoluten Ziel-Zeitstempel (`targetEndTime = Date.now() + remainingMs`).
- **Doppelklick (oder Doppeltipp) auf die Zeitanzeige** zur Inline-Bearbeitung (z. B. `5`, `2.5`, `05:30`, `1:02:30`, `90s`). `Enter`/Blur speichert, `Escape` bricht ab.
- **Kompakte Controls:** Start/Pause, `+` (neuer Timer), `×` (schließen), Ton an/aus, sowie in der Extension der kontextbezogene **Pin-Button**.
- **Tastenkombination:** Mit `Alt+T` (Web-App & Seiten) bzw. `Alt+Shift+T` (globaler Chrome-Extension-Shortcut, anpassbar unter `chrome://extensions/shortcuts`) sofort einen neuen Timer öffnen.
- **DSGVO-konform & lokal:** Keinerlei Verbindung zu externen Servern (keine Google Fonts, keine CDNs, kein Tracking). Systemschriften, lokale Web-Audio-Klänge, strenge `default-src 'self'`-CSP im Produktions-Build und rein lokale Speicherung (`localStorage` bzw. `chrome.storage.local`).

---

## Lokale Entwicklung

```bash
npm install
npm run dev
```

Vor dem ersten Test des Extension-Downloads im Dev-Server einmalig den Gesamt-Build ausführen (erzeugt Icons, `dist-extension/` und `public/downloads/minitimer-extension.zip`):

```bash
npm run build
```

### NPM-Scripts

| Script | Zweck |
| --- | --- |
| `npm run dev` | Startet die Web-App lokal auf Port `3000` |
| `npm run generate:icons` | Erzeugt alle PNG-Icons für PWA (`180`, `192`, `512`, `maskable 512`) und Extension (`16`, `48`, `128`) |
| `npm run build:extension` | Baut die MV3-Extension nach `dist-extension/` (Content Script als einzelnes IIFE-Bundle) |
| `npm run zip:extension` | Packt `dist-extension/` nach `public/downloads/minitimer-extension.zip` |
| `npm run build:web` | Baut die Web-App/PWA nach `dist/` (inkl. `downloads/minitimer-extension.zip`) |
| `npm run build` | Führt alle Schritte sequenziell aus |
| `npm run lint` | Prüft TypeScript-Typen (`tsc --noEmit`) |

---

## PWA installieren

1. Die Web-App im Browser öffnen (z. B. via GitHub Pages oder lokalem HTTPS-Host).
2. Unten rechts auf **„App installieren“** klicken (alternativ Browser-Menü → *MiniTimer installieren* / Safari iOS → *Teilen → Zum Home-Bildschirm*).
3. MiniTimer startet im eigenen Fenster (`display: "standalone"`) ohne Browser-Leisten und funktioniert offline.

---

## Chrome Extension lokal testen

1. `npm run build` ausführen (oder `minitimer-extension.zip` über die Web-App herunterladen und entpacken).
2. In Chrome `chrome://extensions` öffnen.
3. Oben rechts den **Entwicklermodus** aktivieren.
4. Auf **„Entpackte Erweiterung laden“** klicken und den Ordner `dist-extension/` (bzw. den entpackten ZIP-Ordner mit `manifest.json`) auswählen.
5. Auf einer beliebigen Website oder in Google Slides über das MiniTimer-Icon einen oder mehrere Timer hinzufügen.

---

## GitHub Pages aktivieren

Der Workflow liegt unter `.github/workflows/deploy.yml` und setzt `VITE_BASE_PATH=/${{ github.event.repository.name }}/` automatisch beim Build.

1. Repository auf GitHub öffnen.
2. **Settings → Pages** aufrufen.
3. Unter **Build and deployment → Source** den Eintrag **GitHub Actions** auswählen.
4. Bei jedem Push auf `main` (oder manuell über *Actions → workflow_dispatch*) werden Extension, ZIP-Archiv und Web-PWA gebaut und auf GitHub Pages veröffentlicht.

---

## Lizenz

Siehe [LICENSE](./LICENSE) (GNU AGPL v3).
