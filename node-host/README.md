# node-host — der Server-Host ohne Browser

Betreibt die Spielhost-Rolle (bisher `host.html` im Browser) dauerhaft
auf einem Rechner: **ein Kind-Prozess pro Cartridge-ZIP**, gesteuert
und überwacht von `hostd.js`. Gäste treten ganz normal über die
Einstiegsseite `index.html` bei — Protokoll, Lobby, AUTO-Modus, L1-Badge und das
Spiel-Icon in der Gästegalerie sind identisch zum Browser-Host,
weil dieselben Dateien laufen. Das Icon ist eine 128px-Data-URL
aus der Pflichtdatei `GameIcon.jpg` (im Node-Host per `jpeg-js`
verkleinert, im Browser per Canvas).

## Starten

```bash
# Voraussetzungen: Signaling (python tools/signaling_server.py, :8080)
# und Web-Server (python -m http.server 8000) laufen.

cd node-host
npm install            # @roamhq/wrtc (echte libwebrtc) + jpeg-js (Icon)

node hostd.js          # scannt ../cartridges und startet pro ZIP ein Kind
```

Einzelnes Spiel ohne Supervisor:

```bash
node game-host.js ../Numeri.zip      # GWT-Referenz (getestet)
node game-host.js ../Wizard.zip      # non-GWT-Referenz (getestet)
```

Vorab prüfen, ob die WebRTC-Abhängigkeit auf dieser Maschine läuft
(Loopback-Test mit DataChannel, ~3 s):

```bash
npm run smoke
```

## Verzeichnis

ZIPs einfach in `cartridges/` legen (oder `ZIPS_DIR` auf einen anderen
Ordner zeigen). Der Supervisor scannt alle 5 Sekunden:

| Ereignis | Reaktion |
|---|---|
| neue ZIP | Kindprozess startet, Tisch erscheint in der Lobby |
| ZIP entfernt | Kind wird gestoppt, offene Tische schließen (`ROOM_CLOSED`) |
| ZIP geändert (mtime) | Kind wird neu gestartet |
| Absturz | Neustart mit Backoff (1 s → 30 s; nach 60 s Laufzeit wieder 1 s) |
| Exit 3 (Struktur, z.B. `/game/server.js` fehlt) | dauerhaft übersprungen, bis die ZIP sich ändert |

Log-Zeilen tragen das Praefix `[Spielname]`.

## Env-Variablen

| Env | Default | Wirkung |
|---|---|---|
| `ZIPS_DIR` | `../cartridges` | Verzeichnis mit den ZIPs |
| `AUTO` | `1` | AUTO-Tische an (`0` = aus) |
| `AUTO_FREE` | `1` | Anzahl freier Tische (1–9) |
| `BGZ_LANG` | `de` | Sprache der Log-Ausgaben (`de/en/fr/es`) |
| `SIGNALING_URL` | abgeleitet | z.B. `ws://signaling:8080` (ohne `/signaling`) |

Beispiel:

```bash
AUTO_FREE=2 BGZ_LANG=en node hostd.js
```

## Einschränkungen

- **GWT-Cartridges laufen** (Numeri u. a.): Die GWT-Bootstrap
  `/game/bswweb/bswweb.nocache.js` ist ein Single-File-Build (die
  Spiellogik inkl. `serverStartGame` steckt komplett darin, keine
  nachzuladende Permutation). Beim Spielstart holt `shim.js` die
  Datei aus der ZIP-VFS und führt sie per `vm.runInThisContext` aus
  (`runInjectedScript`, mit `document.currentScript`- und
  `head.appendChild`-Hook) — danach `bswReady` → `serverStartGame`
  wie im Browser-Host. Die Module sind mit `user.agent=safari`
  kompiliert, deshalb stellt der Shim ein WebKit-`navigator.userAgent`
  (Node's `navigator` führt `userAgent` nur als Prototype-Getter —
  ohne den Shim wirft `$getRuntimeValue()`/`ys()` beim Spielstart
  die UserAgentAssertionError als `uncaughtException`). **Caveat:**
  Der kompilierte UI-Teil erwartet
  echtes DOM und wirft in Timer-Callbacks gelegentlich Exceptions —
  der `uncaughtException`-Guard in `game-host.js` loggt sie und
  lässt den Prozess am Leben (sonst fiele mit ihm jede laufende
  P2P-Runde). Exit 3 gibt es für ZIPs ohne `/game/server.js` oder
  ohne `GameIcon.jpg` (beides Pflichtdateien).
- **Kein Chat/keine Präsenz** für den Host — Gäste chatten
  untereinander über den Signaling-Server wie bisher.
- **Service Worker** wird vom Node-Host nicht gebraucht (der Gast
  lädt seine Assets per `HTTP_GET` über den DataChannel).

## Architektur

```
hostd.js ──(spawn pro ZIP)──▶ game-host.js
                                ├─ shim.js          Mini-DOM/window/location/Storage
                                │                    + <script>-Injektion aus der
                                │                    ZIP-VFS (GWT-Bootstrap)
                                ├─ JSZip + @roamhq/wrtc als Globals
                                └─ vm.runInThisContext in host.html-Reihenfolge:
                                   virtual-websocket → webrtc-host-server →
                                   webrtc-signaling → config → log → i18n →
                                   cert → gwt-loader → state → cartridge →
                                   tables → auto-tables → host-main.js
```

`host-main.js` ersetzt `js/host/main.js` (ZIP vom Disk statt
Datei-Dialog, kein UI). Alles andere läuft **unverändert** aus dem
Browser-Bestand — dadurch kann der Node-Host und der Browser-Host
parallel am selben Signaling betrieben werden, ohne Protokoll-Drift.

## Getestet (E2E)

| Szenario | Ergebnis |
|---|---|
| Gast beitritt → Lobby → Start → Spiel über P2P | ✅ inkl. Spielzügen hin/return |
| AUTO legt nach, wenn ein Tisch belegt wird | ✅ |
| AUTO räumt Überschüssiges nach 60 s auf | ✅ |
| Signaling-Neustart → Backoff-Reconnect | ✅, beide Hosts |
| `autoOnReconnect` baut leere tote Tische neu | ✅ (belegte P2P-Tische bleiben) |
| ZIP entfernen → Kind stirbt → Gast sieht `ROOM_CLOSED` | ✅ |
| ZIP zurücklegen → neuer Kindprozess, neuer Tisch | ✅ |
| GWT-Cartridge (Numeri): Modul laden → `serverStartGame` → GWT-Spiel über P2P | ✅ (2 Gäste, Sitz 0/1, Spiel läuft) |
| GWT-UI-Exception im Timer → Guard loggt, Kindprozess lebt weiter | ✅ |
| Spiel-Icon (`GameIcon.jpg` → 128px-Data-URL) in der Gästegalerie | ✅ (128×82, im Gast dekodiert) |
| `#gameArea` entfernt: JS-Cartridge (Wizard) rendert in `#stage` über `bgzSurface()` | ✅ (Würfel-UI, eigene Sitz-Anzeige, kein gameArea-Kasten) |
| Vollbild zeigt nur die Bühne (+ ⛶-Button, + Toasts) | ✅ (Fake-Fullscreen, Toast im Wrapper) |
| Wechsel GWT → JS-Cartridge → GWT auf derselben Seite | ✅ (`.game-surface` bzw. Alt-Canvas jeweils aufgeräumt) |
| `SPIELER_WEG` → Plattform-Toast (`bgzToast`, i18n DE/EN/FR/ES) | ✅ (Sitz-Timeout 300 s, Text mit Sitz-Nr., sichtbar im Vollbild) |
| Gast verlässt mitten im Spiel → Wiederbeitritt stellt GWT-Board wieder her | ✅ (Session-Resume, Sitz 0) |
| Neutrale `client.js` in allen ZIPs → `pendingGameMessages` bleibt leer | ✅ (10 ZIPs gepatcht, `node --check` grün) |
| Konsolenfehler | nur erwartete (GWT-Probe 404, WS-Fehler während des Signaling-Ausfalls) |
