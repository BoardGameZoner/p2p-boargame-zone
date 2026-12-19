# Server betreiben — Betriebswissen für einen eigenen Spielserver

> Dieses Dokument ist am 2026-12-12 aus `docs/clanserver-konzept.md`
> herausgelöst worden, als der Server-Umschalter auf **reine Navigation**
> umgestellt wurde (Klick in der Rail → Reload auf die Basis-URL des
> Zielsystems). Die sidebar-, kuratierungs- und listenbezogenen Abschnitte
> des alten Konzepts sind damit gegenstandslos und entfallen.
>
> Was hier bleibt, ist das Wissen, das **jeder Betreiber** braucht —
> unabhängig davon, wie Clients zwischen Systemen wechseln.

---

## 1. Struktur eines Spielserver

Ein Server ist kein einzelner Signaling-Dienst, sondern eine vollständige,
am besten dockerisierte Einheit:

```
Spielserver (eine Domain, ein Docker Compose)
├── web        Caddy/nginx — index.html, host.html, login.html, guest.html (Stub), js/, sw.js, clan.png
├── signaling  tools/signaling_server.py — Raumliste, Beitritt, ICE-Relay
└── turn       coturn (optional, eigenes Compose-Profil) — STUN + TURN
```

### Warum das trägt

- **Same-Origin ist der Normalfall.** Web und Signaling auf derselben Domain →
  `config.js` leitet `wss://<domain>/signaling` automatisch ab. **Pro Server
  null Konfiguration.**
- **Service Worker hängt an der Origin der Seite**, nicht am Server.
  `/game/*` läuft immer über den SW und WebRTC.
- **Cartridges laufen nie über den Server.** Die ZIP wandert vom
  Host-Browser per WebRTC zum Gast. Der Server liefert *nur* die Seiten
  und das Signaling — keine Spielinhalte, keine Datenbank, kein State.
- **Die Spiel-„Host"-Rolle liegt beim Spieler im Browser**, nicht beim
  Server-Betreiber.

### Argument für Freiwillige

1. Dein Server transportiert **keine Spielinhalte** (keine ZIP, keine Züge).
   Er vermittelt Raumcode, Spielname, Icon, Spielernamen und ICE-Kandidaten
   (damit IP-Adressen) — aber nie den Spielinhalt.
2. **Kein State, keine DB, kein Redis** — ~320 Zeilen Python, ein Prozess.
3. **Dein Ausfall betrifft nur dich.** Niemand anders verliert sein Spiel.
4. **Niemand kann dich zur Verantwortung für andere zwingen.**
5. „Ein `docker compose up` — und du hast deinen eigenen Brettspiel-Server
   mit eigener URL, Lobby und TURN."

---

## 2. TURN

### Entscheidung: erst statisch, später REST

- **Stufe 1:** feste Credentials, aus `/ice.json`, die der eigene Webserver
  ausliefert. Nie in Git. Nachteil: Wer die Credentials kennt, kann durch den
  Relais laufen → **coturn-Bandbreitenlimit setzen.**
- **Stufe 2:** coturn REST-API, zeitlich begrenzte HMAC-Credentials.
  Kein dauerhafter Relay-Zugriff, mehr Konfiguration, eigener kleiner Endpunkt.

TURN-Secret ausschließlich aus `.env`, beim Start zu `ice.json` gerendert —
**nie im Repo.**

### TURN ist optional (Compose-Profil)

Der größte Hebel für die Rekrutierung: Wenn `coturn` Pflicht ist, braucht
jeder Freiwillige **UDP 3478 nach außen** und scheitert bei CGNAT garantiert.

```yaml
turn:
  profiles: ["turn"]     # erst mit: docker compose --profile turn up -d
```

Ohne TURN reichen **443 und 80** — kein Router-Portforwarding für UDP, kein
Zertifikat für 5349. TURN wird zum Ausbauschritt. Viele Partien laufen über
STUN oder Host-Kandidaten; TURN braucht man nur für harte NAT-Fälle.

**Optionaler gemeinsamer Fallback-Relais** für Server ohne TURN: widerspricht
dem Ziel nicht — ein Relay *kontrolliert* nichts, es transportiert Bytes.
Verfügbarkeit ≠ Autorität. Aber: Jemand zahlt die Bandbreite, es ist eine
Ausfallstelle. Bewusste Entscheidung treffen, nicht beiläufig.

---

## 3. Docker-Aufbau

```yaml
name: clanserver

services:
  web:                        # Caddy: statisch + /signaling-Proxy + TLS
    image: caddy:2-alpine
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./site:/srv:ro                # index.html, host.html, login.html, js/, sw.js
      - caddy_data:/data              # Zertifikate
    depends_on: [signaling]
    restart: unless-stopped

  signaling:                  # KEIN ports:-Eintrag -> nur im Compose-Netz
    build: ./signaling
    environment:
      SIGNALING_BIND: 0.0.0.0
      SIGNALING_PORT: 8080
      SEAT_TIMEOUT: "300"
    restart: unless-stopped

  turn:
    image: coturn/coturn:latest
    profiles: ["turn"]
    network_mode: host        # Absicht: Bridge-NAT macht Kandidaten unbrauchbar
    restart: unless-stopped
```

Bewusste Details:

- **Signaling bekommt keinen `ports:`-Eintrag** — im Compose-Netz nur für `web`
  erreichbar, nie von außen. Sicherer als `127.0.0.1`, weil gar kein Host-Port
  existiert.
- **`network_mode: host` bei coturn** — in Bridge-Networking meldet coturn
  hinter der Docker-NAT falsche Adressen. Preis: Es gelten die Host-Ports.
- **`restart: unless-stopped`** — nach Reboot kommt der Server von selbst wieder.
- **Kein Zustand.** Signaling hält alles im Speicher. Neustart schließt die
  Lobbys (`ROOM_CLOSED` gehen raus, Clients handeln das sauber ab). Keine
  Datenbank, kein Volumen, nichts zu sichern — für Freiwillige ein Argument.

### Ports

| Dienst | Protokoll | Port | Pflicht? |
|---|---|---|---|
| Caddy HTTP | TCP | **80** | ja (ACME + Redirect) |
| Caddy HTTPS | TCP | **443** | ja |
| coturn | **UDP** | **3478** | nur mit TURN |
| coturn | TCP | 3478 | empfohlen (Fallback) |
| coturn | TCP | 5349 | optional (TLS, braucht Zertifikat) |
| coturn Relay | **UDP** | **49152–49200** | nur mit TURN — **Portbereich!** |
| Signaling | – | – | **nie öffnen** |

> **Die Relay-Portspanne ist der am häufigsten übersehene Punkt.** Ohne sie
> antwortet coturn korrekt, die Verbindung kommt zustande — und es fließt
> nichts. Kleine Spanne wählen (49 Ports) statt coturn-Default bis 65535.

### Was der Freiwillige tut

1. Domain zeigen (A-Record → Server-IP)
2. Docker + Compose installieren
3. Repo klonen, `.env` ausfüllen: `DOMAIN`, `LETSENCRYPT_EMAIL`, `CLAN_NAME`,
   `CLAN_DESCRIPTION`, `TURN_USER`, `TURN_PASS`
4. **Alle drei Firewalls** öffnen: ufw, Cloud-Security-Group, Router
5. `docker compose up -d`
6. Prüfen: `https://domain/` (Einstiegsseite `index.html`) läuft
7. Die eigene URL beim nächsten Mal einfach in der Rail über **＋** eintragen
   (dort wird sie im Browser gespeichert, `js/shared/servers.js`)

### Wo er scheitert — geranked

1. **Cloud-Security-Group vergessen** — ufw offen, Cloud-Firewall blockiert
   weiter. Drei Feuerebenen. Caddy meckert beim ACME-Request.
2. **DNS nicht propagiert / falscher Record** — gleiche Meldung, andere Ursache.
   Erster Prüfbefehl: `dig +short domain`.
3. **CGNAT** — Web + Signaling laufen, TURN scheitert still. Von außen sieht
   es aus wie „geht bei mir aber". Nur aktiv testbar.
4. **UDP-Relay-Portbereich nicht geöffnet** — Verbindung zustande, kein
   Datenfluss.
5. **IPv6-Dual-Stack** — nur A-Record, Client fragt AAAA (oder umgekehrt).
6. **443 belegt** — seltener, sofort sichtbar.

### Stufenmodell für die Anwerbung

| Stufe | Inhalt | Hürde |
|---|---|---|
| **1** | Web + Signaling, kein offener Port (Cloudflare Tunnel / sslip.io) | ~20 Minuten |
| **2** | Eigene Domain + 443/80 | Domain, DNS, Firewall |
| **3** | TURN mit UDP + Relay-Bereich | Router/CGNAT |

Niemand muss am ersten Tag alles können.

### Ohne eigene Domain

- **Cloudflare Tunnel** — HTTPS ohne einen offenen Port, `*.trycloudflare.com`.
  Perfekt für Stufe 1; TURN braucht weiterhin echte UDP-Ports.
- **`sslip.io` / `nip.io`** — `clan-1-2-3-4.sslip.io` resolve auf die IP,
  null Registrierung. Unscheinbar, reicht zum Testen.
- **Tailscale** — `*.ts.net`, nur für Mitglieder des Tailnets erreichbar.
  Eigentlich passend für einen geschlossenen Clan.

---

## 4. selftest.html

Eine Seite unter `https://domain/selftest.html`, die prüft und **grün/rot mit
konkretem Hinweis** ausgibt:

- TLS gültig?
- `/signaling` antwortet mit `101 Switching Protocols`?
- WebRTC-Kandidaten vom Typ `relay` kommen? (TURN erreichbar)
- Konkrete Meldungen, z. B. „UDP 3478 nicht erreichbar — Portforwarding prüfen",
  „CGNAT vermutet: keine öffentliche Adresse sichtbar"

**Ersetzt 90 % der Support-Fragen** im Issues-Tracker, weil der Freiwillige die
Antwort ohne Maintainer bekommt.

---

## 5. Versions-Skew — durch reine Navigation entfallen

Ursprünglich war ein **In-Page-Umschalter** (andere Signaling-URL ohne Reload)
vorgesehen. Der brachte das Risiko mit, dass die *Seite* des einen Servers mit
der *Signaling-Version* eines anderen spricht.

**Die Umstellung auf reine Navigation hat das erledigt:** Beim Wechsel lädt der
Browser das komplette Zielsystem. Gast und Host eines Tisches sind damit immer
auf demselben System und derselben Version — es gibt keine Kreuzung mehr.
Die dafür geplante Protokoll-Version im Handshake und das `protocol`-Feld einer
kuratierten Liste sind deshalb nicht umgesetzt worden.

---

## 6. Sicherheit: die eigentliche Verantwortungsfrage — `client.js`

**`client.js` aus der ZIP wird im Browser des Gastes ausgeführt.** Ein übler
Host kann beliebigen Code bei seinen Mitspielern auslösen. **Das löst keine
Server-Architektur.**

Ansätze (alle mit Aufwand):
- **Signierte Cartridges + Community-Review** — Debian-/npm-Modell. Der Weg,
  den ein Commons-Projekt typischerweise geht. (Inzwischen als L1-Badge
  umgesetzt: Zertifikat ist Sichtbarkeit, kein Verbot.)
- **Sandboxing** von `client.js` (iframe/Worker ohne DOM) — wuchtiger Eingriff,
  würde die Bridge-Architektur umbauen.
- **Transparenz statt Kontrolle**: Inhalte sichtbar machen, damit der Gast
  *vor* dem Beitritt sieht, was er lädt.

**Gastseitiger Vertrag für `client.js`:**
- Die Lobby rendert die Plattform (`index.html #lobbyArea`, `js/guest/lobby.js`);
  `client.js` rendert sie nicht mehr.
- Die Spielbühne ist `#stage`: GWT-Cartridges hängen ihr Canvas direkt an
  (`clientInit` → `RootPanel.get("stage")`), JS-Cartridges holen sich
  `bgzSurface()` (`js/guest/surface.js`) und füllen den gelieferten
  `.game-surface`-Container. `#stage` selbst nie per Selektor/`innerHTML`
  anfassen; `#gameArea` gibt es nicht mehr.
- Kurze Systemmeldungen laufen als Plattform-Toast
  `bgzToast(text, { type })` (`js/shared/toast.js`) — z. B. fängt die
  Plattform `SPIELER_WEG` selbst ab, Cartridges müssen das nicht zeigen.

---

## 7. Bekannte technische Altlasten

- `connectSignaling` hat inzwischen `onclose` mit Backoff-Reconnect
  (`webrtc-signaling.js`) — die frühere "bewusste Entscheidung" gegen
  Reconnect ist überholt; der Reconnect wird auch vom Node-Host genutzt
  (siehe §8)
- `cartridges/src/numeri/client.js:20` `new WebSocket("ws://spielserver.local/game")`
  — lebender, aber nie erreichender Code. Unter HTTPS als Mixed-Content-Meldung
  sichtbar, harmless. Aufräumen = `Numeri.zip` neu packen. (Der Kanal bleibt
  bewusst: ohne ihn sammeln sich JSON-Nachrichten in `pendingGameMessages`.)
- GWT-Cartridge-Module sind mit `user.agent=safari` gebaut. Firefox (gecko)
  würde beim Start die `UserAgentAssertionError` werfen ("compile time (safari)
  does not match runtime (gecko1_8). Expect more errors.") und das Spiel startet
  nicht. Ausgleich in `js/shared/gwt-loader.js`: `ensureWebKitUserAgentForGwt()`
  setzt VOR der Script-Injection eine WebKit-UA — nur wenn die echte UA kein
  `webkit` enthält, also nur in Firefox; Chrome/Safari bleiben unberührt
  (dieselbe Technik wie `node-host/shim.js` für den Node-Betrieb). Im
  kompilierten Modul wird `navigator.userAgent` genau zweimal gelesen (dieser
  Check und ein MSIE-Test), daher ohne Nebenwirkungen. E2E: Firefox 162,
  Baseline reproduziert den Fehler, mit Fix `bswReady` + GWT-Funktionen ohne
  Assertion.
- Cache-Busting: `?v=`-Disziplin in beiden HTMLs, `js/shared/*` von beiden geladen
- Stale `bswweb.nocache.js` aus dem Browser-Cache kann eine Nicht-GWT-Cartridge
  für GWT halten (vorbestehend, beobachtet, nicht behoben — bewusste Entscheidung)

---

## 8. Node-Host (headless) — `node-host/`

Die Spielhost-Rolle (bisher nur `host.html` im Browser) lässt sich als
eigener Dienst betreiben: **ein Kind-Prozess pro Cartridge-ZIP**,
überwacht von `node-host/hostd.js`. Gäste treten ganz normal über
`index.html` bei — dieselben Dateien laufen wie im Browser-Host
(`vm`-Ladung in host.html-Reihenfolge), nur ohne UI-Dateien; ersetzt
wird ausschließlich `js/host/main.js` durch `node-host/host-main.js`.

```bash
cd node-host && npm install   # nur @roamhq/wrtc (echte libwebrtc)
npm run smoke                 # Loopback-DataChannel-Test (~3 s)
node hostd.js                 # scannt ../cartridges alle 5 s
node hostd.js --signaling ws://meinserver:8080   # fremder Signaling-Server
```

Env: `ZIPS_DIR` (Default `../cartridges`), `AUTO` (1/0), `AUTO_FREE` (1–9),
`BGZ_LANG`, `SIGNALING_URL` (sonst Ableitung aus `location.hostname`).
Der Parameter `--signaling <url>` (auch `--signaling=…`) setzt
`SIGNALING_URL` für hostd und alle Kinder – `ws://`/`wss://` **ohne**
`/signaling`-Pfad (den hängt `config.js` automatisch an); ohne Parameter
gilt weiterhin die Env-Variable. `game-host.js` (Einzelbetrieb)
kennt denselben Parameter.

**Betriebsregeln:**

- **GWT- und non-GWT-Cartridges.** non-GWT läuft wie im Browser
  (`server.js` per `new Function`). GWT-Spiele (Single-File-Bootstrap
  `bswweb.nocache.js`, kompilierte Spiellogik darin) werden beim
  Spielstart aus der ZIP im vm-Kontext ausgeführt — `shim.js`
  `runInjectedScript` mit `document.currentScript`- und
  `head.appendChild`-Hook statt Script-Injektion über den Service
  Worker; danach `bswReady` → `serverStartGame` wie im Browser.
  Der kompilierte UI-Teil erwartet echtes DOM und wirft in
  Timer-Callbacks gelegentlich Exceptions — ein
  `uncaughtException`-Guard in `game-host.js` loggt sie und hält
  den Kindprozess am Leben (sonst fiele jede laufende P2P-Runde
  mit ihm). Exit 3 gibt es für ZIPs ohne `/game/server.js` oder
  ohne `GameIcon.jpg` (beides Pflichtdateien).
- AUTO ist standardmäßig **an** (Dauerbetrieb): hält `AUTO_FREE`
  freie Tische vor, räumt Überschüssiges nach 60 s auf, baut nach
  Signaling-Reconnect leere tote Tische neu (belegte P2P-Tische
  bleiben, mit Warnung).
- Zip-Datei entfernen → Kind wird gestoppt → offene Tische schließen
  sich beim Server (`ROOM_CLOSED`, Gäste werden gekickt). Zip
  zurücklegen → neuer Kindprozess. Zip geändert (mtime) → Neustart.
- Abstürze: Neustart mit Backoff 1 s → 30 s (nach 60 s Laufzeit
  wieder 1 s); Logs tragen das Praefix `[Spielname]`.
- Spiel-Icons laufen wie im Browser-Host als 128px-Data-URL in die
  Gästegalerie — `GameIcon.jpg` ist Pflicht (im Node-Host per
  `jpeg-js` verkleinert, fehlt sie → Exit 3).
- Kein Chat/keine Präsenz für den Host
  (Gäste chatten untereinander über den Server wie bisher).
- Ausfall des Signaling-Servers: Kind reconnectet mit Backoff und
  meldet die Warnung zu den toten Raumcodes; laufende P2P-Spiele
  setzen sich fort (Gast zeigt „Session not found … continues over
  P2P").

Details und E2E-Testmatrix: `node-host/README.md`.

## 9. Optionale Spielergebnisse im eigenen Pod (AT Proto)

Spieler können sich auf **`login.html`** mit ihrem Handle anmelden
(AT-Proto-OAuth: Handle → eigener Provider → PKCE/DPoP). Danach
speichert der Client nach Spielende **seinen eigenen** Eintrag aus
der Plattform-Lobby als Record `zone.boardgame.gameResult` in
**seinem eigenen PDS** — eingebunden als reine `fetch`-Aufrufe
**ohne SDK/CDN** (`js/shared/atproto-store.js`, die
OAuth-Bibliothek `js/vendor/atproto.js` wird lazy nachgeladen).

Es gibt **keine zentrale Datenbank**: jeder Spieler besitzt seinen
Pod, die Daten gehören ihm und sind über alle Instanzen von
boardgame.zone portabel (derselbe Handle, dieselben Records).

**Ohne Login bleibt alles wie bisher:** kein Netzwerkzugriff, kein
Fehler, keine sichtbare Änderung im Ablauf. Die Lobby zeigt dann
nur den Hinweis „🔑 Login (optional)".

**Einrichtung (einmalig):**

1. **OAuth-Metadaten** unter
   `/.well-known/oauth-client-metadata.json` ausliefern (Vorlage im
   Repo). `client_id` und `redirect_uris` müssen zur eigenen
   URL stimmen — der Provider (bsky.social o.ä.) holt diese Datei
   beim Login. Scope muss **exakt** dem entsprechen, was die App
   anfragt (`atproto repo:zone.boardgame.identity
   repo:zone.boardgame.gameResult`).
2. Konfiguration zentral in `js/shared/config.js`
   (`APP_CONFIG.atproto.dohEndpoint`): DNS-over-HTTPS für die
   Handle-Auflosung (Standard: Cloudflare). Wer mag, betreibt
   einen eigenen DoH-Dienst — dann leaken keine Handles/IPs an
   Dritte (Details und Paketliste: `tools/atproto-build/README.md`).
3. Bundle bei Änderungen an der Bibliothek neu bauen:
   `tools/atproto-build/` → `npx esbuild entry.js --bundle
   --format=iife --global-name=Atproto --minify --target=es2020
   --outfile=../../js/vendor/atproto.js`.

### Was der Spike gezeigt hat (getestet 2026-12-18)

Durchlauf: Dev-Server auf `127.0.0.1:8000`, Handle bei bsky.social,
eine komplette Runde (Tisch `VTCK`, Spiel „Brilliant"), danach im
PDS mit einem Viewer angesehen.

- **Eigene NSIDs müssen nicht registriert werden.** Die PDS hat
  `zone.boardgame.gameResult` als fremde Collection ohne jede
  Voranmeldung angenommen — der letzte offene Blocker des Spikes.
  Voraussetzung ist nur, dass `record.$type` und Collection
  übereinstimmen und der Scope in der OAuth-Metadaten-Datei passt.
- **Der ganze Weg läuft Ende-zu-Ende:** Login (Handle → Consent) →
  Lobby (`login.html?next=`-Rückweg) → Spiel → `saveOwnResult()`
  schreibt per `putRecord` in den eigenen Pod. Die Session lag dabei
  auf einer *anderen* Seite als der Login (IndexedDB + `restore(did)`).
- **Mitlesen** geht mit jedem PDS-Viewer/Explorer (z. B. PDSls) oder
  direkt über die PDS:

  ```
  GET /xrpc/com.atproto.repo.listRecords?repo=<did>&collection=zone.boardgame.gameResult
  ```

  Der so gespeicherte Record sah so aus (rkey `<tisch>-<zeitstempel>`):

  ```json
  {
    "$type": "zone.boardgame.gameResult",
    "certified": false,
    "gameId": "bd769b03…223e",
    "gameName": "Brilliant",
    "opponents": [{ "name": "BrettspielWelt", "place": 1, "points": 12 }],
    "place": 2,
    "playedAt": "2026-12-18T09:41:42.816Z",
    "playerName": "ARMistice",
    "points": 10,
    "roomCode": "VTCK"
  }
  ```

  `certified: false` (nicht `null`) heißt: Build bekannt (`gameId`
  gesetzt), Signatur vom Client **nicht** verifiziert. `points` und
  `place` sind ganzzahlig — Lexicons kennen keinen `float`-Typ,
  der Store rundet deshalb (`asInt()` in `atproto-store.js`).
- **`playerName` bleibt Teil des Records** (Entscheidung
  2026-12-19): der lokale Anzeigename beim Spielen, max. 20 Zeichen,
  freie Eingabe. `games.html` zeigt ihn als Spielernamen an und
  fällt sonst auf das Quellen-Label zurück. Er ist Anzeige, kein
  Identitätsnachweis — die einzige belegte DID ist die des
  Speichernden (steht am Record selbst).
- **Records sind öffentlich lesbar** — wer die DID oder den Handle
  kennt, sieht die Ergebnisse. Das ist die Kehrseite des Pods und
  in „Grenzen (bewusst so)" bewusst so akzeptiert.

Der manuelle Ablauf (inkl. Portabilitäts-Test mit einem zweiten
Origin) steht in **`docs/atproto-checks.md`**.

**So funktioniert die „Signatur":** Der OAuth-Flow liefert eine
Access-Token (DPoP-gebunden, nur im `IndexedDB` des Origins
gespeichert); `atproto-store.js` schreibt jeden Record über
`session.fetchHandler` — die PDS verifiziert Signatur und Token
serverseitig und erzwingt, dass nur der Inhaber der DID schreibt.
Wer nicht eingeloggt ist, kann nichts schreiben.

**Dedupe:** `pushLobby` kommt mehrfach pro Runde, deshalb trägt die
LOBBY-Payload `ergebnisId` (Tischcode + Zeitstempel, gesetzt in
`js/host/tables.js`) mit. Doppelt geschützt: lokal
`localStorage['bgz_saved_results']` (~50 IDs) **und** der
**rkey** des Records (`com.atproto.repo.putRecord` mit gleichem
rkey ist idempotent — Doppelspeichern kann nicht passieren).

**Zwei Spieler = zwei Pods:** Jede/r speichert den *eigenen*
Eintrag — gleiche `match_id` (rkey), unterschiedlicher Pod. Für
Auswertungen heißt das: pro Spiel eine Zeile pro Account, verbunden
über die `match_id` (Felder `place`/`points` sind der eigene Platz,
`opponents` ein Array der übrigen Spieler ohne mich).

**Gegner zuordnen (`opponents[].did`):** Damit ein Eintrag sich
nicht nur über den selbst gewählten Namen zuordnen lässt, schickt
jeder Spieler beim Beitreten seine AT-Proto-DID mit:
`JOIN_ROOM`/`RESUME` → `GUEST_JOINED` → LOBBY-Payload →
`opponents[].did`. Das Feld nur bei **eingeloggten** Spielern
(sonst fehlt es). Drei Grenzen: (1) die DID ist vom Gast selbst
behauptet wie der Name — kryptografisch belegt ist nur die DID des
Speichernden (Repo-Inhaber); (2) sie ist allen am Tisch sichtbar
(Broadcast, verknüpft Spiel-Identität mit Pod-Identität); (3) sie
gilt erst ab dem nächsten Join/Resume nach einem Login — also vor
dem Beitreten einloggen oder nach dem Login neu laden.

**Spiel-Zuordnung (`gameId`, `certified`):** `gameName` ist
nur der ZIP-Dateiname (`file.name` ohne Endung) – frei wählbar,
kollidierend, änderbar, damit kein brauchbarer Schlüssel. Der Client
speichert deshalb zusätzlich:

- **`gameId`** = sha256 der *genutzten* ZIP. Kommt als
  `JOINED.zipHash` vom Signaling-Server (dort aus `ROOM_INFO` des
  Hosts, `js/host/main.js`) und liegt als `window.gameZipHash` in
  `js/guest/join.js`. Bezeichnet exakt den Build, der lief – und
  derselbe Hash ist der Schlüssel des Zertifikats
  (`certs/<zipHash>.json`). Zwei gleichnamige ZIPs unterscheiden
  sich, ein Neubau derselben ZIP bekommt eine neue `gameId`.
- **`certified`** = die Signatur wurde *vom Client* gegen den
  angepinnten Schlüssel geprüft (`window.__certVerified`, gesetzt in
  `prepareCert()`). Bewusst getrennt von `__certEnforced`, weil der
  Service Worker eine gültige Signatur auch mal nicht durchsetzen
  kann. Fehlt das Feld = Build unbekannt (alter Server) – nicht
  „unzertifiziert".

**Grenzen (bewusst so):**

- Gespeichert wird nur, wenn die Session **beim Spielende** vorliegt —
  ein späterer Login holt nichts nach.
- **PDS offline / Netz weg → kein Speichern**, still und ohne Fehler
  (Toast `lobby.saveFailed`). Der Versuch wird bei der nächsten
  Runde nicht automatisch nachgeholt.
- **Records sind öffentlich lesbar** (über DID/Handle abrufbar):
  Ergebnisse und Identität enthalten keine Geheimnisse, Handles
  ohnehin nicht (die liegen ohnehin öffentlich im Handle-Record).
- Die Zeile ist eigene Eingabe (falschbar): das Token sichert die
  Identität, nicht die Wahrheit des Ergebnisses. Eine Host-Attestation
  (HMAC über das Ergebnis) wäre der nächste Schritt.
- Login-Hinweis und Toast sind i18n (DE/EN/FR/ES,
  `lobby.authNone`/`authIn`/`saved`/`saveFailed`).

### Auswertung der Daten

**Es gibt keine zentrale Datenbank — und deshalb auch kein
Leaderboard.** Ergebnisse liegen verstreut in den Pods der
Spieler. Lesen geht jederzeit über die eigene PDS:

```
GET /xrpc/com.atproto.repo.listRecords?repo=<did>&collection=zone.boardgame.gameResult
```

Fremde Pods brauchen deren DID (steht im eigenen `opponents`-Array
nicht automatisch — siehe unten); ein **globales Ranking** verlangt
später einen eigenen Indexer/AppView (z. B. ein Consumer über
Jetstream, der die Records einsammelt und in eigener Hand speichert).
Solange gilt: Auswertung immer über die eigenen Records, `opponents`
nur als Anzeige lesen.

**Beispiel-Auswertung ohne Indexer: `games.html`.** Die Seite liest
rein clientseitig die Pods der getrackten Spieler (Quellen:
`APP_CONFIG.stats.players` in `js/shared/config.js`, dazu eigene
DIDs/Handles über das Eingabefeld, lokal in `localStorage`), gruppiert
die Reports nach rkey (gleicher rkey = gleiche Runde) und zeigt
**nur vollständige Runden**: mindestens zwei Reports und jede
genannte `opponents[].did` muss selbst einen Report mit diesem rkey
haben — unvollständige Testläufe werden ausgeblendet (als Zahl
unter der Tabelle), nicht als Lücke dargestellt. PDS-Daten werden
10 Minuten in `localStorage` gecacht (`bgz_games_cache`), der
Aktualisieren-Knopf erzwingt ein Neu-Laden. Die Seite braucht
keinen Login und keine CDN-/SDK-Abhängigkeit.

**Grenze (bewusst so):** `games.html` zeigt nur Runden, in denen
**alle** eingeloggten Spieler als getrackte Quelle bekannt sind.
Ein Mitspieler, der eingeloggt war, aber nicht in der Quellenliste
steht, macht die Runde unvollständig — sie bleibt dann verborgen.
Ein globales Ranking oder eine „alle Spieler"-Sicht bleibt damit
bewusst beim späteren Indexer.

**Filter und Auswertungen (alles clientseitig, kein Indexer):**
Über die Filterleiste lassen sich Spiel (`gameId`), Tischcode und
Zeitraum einschränken; der Filter greift auf **jede** Auswertung
— Statistik-Karten, Rundentabelle, Tabelle „Je Spiel" (Siege · Ø
Platz je Spieler und Spiel) und die Duelle/Head-to-Head-Bilanz.
Die Optionen kommen aus allen vollständigen Runden, ein aktiver
Filter schränkt sie nicht ein (sonst klickt man sich fest).
Spieler-Spalten und Duell-Gegner schließen auch **nicht getrackte**
Gegner ein, soweit sie in den geladenen Runden als Name vorkommen —
mehr geht ohne ihren Pod (DID) nicht: deren Runden nachzuladen wäre
die in Stufe (a) beschriebene automatische Quellenerweiterung.

`opponents` trägt seit dem Gegner-DID-Feature (siehe oben
„Gegner zuordnen") für eingeloggte Mitspieler zusätzlich `did`.
Das ist **Client-Angabe ohne Identitätswert** — geprüft wird nur das
Format, nicht die Inhaberschaft. `games.html` nutzt das Feld
ausschließlich als Vollständigkeits-Filter (geht ein Report für diese
DID verloren bzw. existiert nie, zählt die Runde als unvollständig),
niemals als Beleg, wer gespielt hat. Namen/Punkte der Gegner sind
zudem freie Eingabe ohne Identitätswert.

---

## 10. Lokalisierte Spielnamen (`info.json`)

Cartridges können in ihrer ZIP eine `/game/info.json` mit Namen und
Covers **pro Sprach-/Ländercode** ablegen (Vertrag:
`cartridge-api.md`, Abschnitt „info.json"). Der Host schickt diese
Maps mit `ROOM_INFO` an den Signaling-Server; der speichert sie mit
harten Caps und gibt sie in `ROOM_LIST` (Galerie/Tischliste) und
`JOINED` (Lobby-Kopfzeile) an alle Seiten weiter – jeder Gast wählt
daraus seine eigene Sprache.

**Betrieb:** keine Config, kein Zusatzaufwand. `tools/signaling_server.py`
nach dem Update neu starten; die Felder sind optional und in beide
Richtungen abwärtskompatibel:

- Alter Host (ohne `names`/`icons`) → `None`/`{}`, Gaeste zeigen
  weiter den ZIP-Dateinamen (Verhalten wie bisher).
- Neuer Host + alter Server → der liest nur `name`/`icon`/`zipHash`
  explizit aus, die Lokalisierung fällt weg → gleicher Fallback.
- Neuer Gast + alter Server → fehlende Felder → Originalname.
- Alter Gast + neuer Server → fremde JSON-Felder werden ignoriert.

**Caps (serverseitig erzwungen, `clean_local_names`/
`clean_local_icons`):** ≤ 8 Namen × 100 Zeichen und ≤ 4 Icons ×
16 000 Zeichen je Raum, Codes `^[a-z]{2}(-[A-Za-z]{2})?$`, Icons nur
`data:image/*`. Die `ROOM_LIST` wird bei jeder Änderung an alle
verbundenen Seiten gebroadcastet – deshalb die harten Grenzen.

Zusätzlich markiert die Plattform ihre Spielnamen-Elemente mit
`translate="no"`: der Browser übersetzt Namen/Cover nie (Grund und
Wirkung in `cartridge-api.md`, Abschnitt „info.json“).

---

## 11. Identität: login.html, Name-Chip, Redirect

Es gibt EINEN Ort für Namen und Logins: **`login.html`**.

### Ablauf

- Die Einstiegsseite **`index.html`** (und `host.html`) leitet
  **ohne** gesetzten Namen (`p2p_player_name`) auf
  `login.html?next=<Rueckweg>` weiter. `login.html` akzeptiert als
  Rückweg nur die eigene Origin und eigene Seiten
  (`/`, `index.html`, `guest.html`, `host.html`, `login.html`) –
  kein Open-Redirect.
- Auf `login.html` steht das **Identitätsformular**: Anzeigename
  (Pflicht für die Weiterfahrt) – **als erstes Feld der Seite**, weil
  er ohne Namen keinen Weiterweg gibt – und optional die Handles für
  **BoardGameGeek**, **BrettspielWelt** und **Board Game Arena**.
  Der optionale AT-Login steht direkt darunter, die Handles und die
  Knöpfe am Ende des Formulars.
  Button **„Ohne Anmeldung weiter“** reicht – der AT-Proto-Login
  (Button **„Einloggen"**, Handle → eigener Provider) bleibt
  freiwillig. Der Button-Text ist **bewusst neutral** (kein Anbieter
  vorgegeben); der Kleintext darunter erklärt, dass Name, Identität
  und Ergebnisse als Records im *eigenen* Pod liegen und frei
  wählbare Provider wie **tngl.sh**, **bsky.social**, **bsky.network**
  oder selbst gehostete Instanzen genutzt werden können.
- **Mit Session und `?next=`** leitet `login.html` automatisch zurück
  (auch nach dem OAuth-Rundlauf; die Query geht dabei verloren,
  deshalb merkt sich `login.html` `?next=` und das Handle vorher in
  `p2p_atproto_pending`). Ohne `?next` bleibt man dort:
  Identität bearbeiten, DID ansehen, ausloggen.
- **Loopback-Regel (Dev-Wichtig):** gültige OAuth-Redirect-URIs sind
  nur `http://127.0.0.1:<port>` und `http://[::1]:<port>` — **nicht**
  `localhost`. Außerdem sind localStorage und IndexedDB pro Origin:
  `login.html` leitet `localhost` deshalb sofort auf `127.0.0.1` um
  (Query und Hash wandern mit). Im Dev bitte durchgängig
  `http://127.0.0.1:8000` benutzen, sonst wirken Name und Session
  „verschwunden" (alter Tab auf `localhost` = anderer Speicher).
- Die **Name-Chips** in den Topbars von `index.html`/`host.html`
  (`js/shared/identity-chip.js`) zeigen den Namen und den
  Login-Status (grüner Punkt = Session). Klick → Dropdown mit
  „Identität ändern“ (`login.html`, ohne `?next`) und **„Ausloggen“**
  direkt auf der Lobby-Seite (`atprotoStore.signOut()`: Token am
  Issuer widerrufen + Spiegel leeren; der Name bleibt, es gibt
  keinen Redirect).

### Speicherorte

| Daten | Ort | Leser |
|---|---|---|
| Name `p2p_player_name` | localStorage (pro Origin) | Lobby, Chat, JOIN (GWT-Spielername), Server-Transfer |
| Handles `p2p_platform_ids` | localStorage + Identity-Record `zone.boardgame.identity` (nur mit Login) | spätere Zuordnung DID ↔ Plattform-Nutzer |
| Anzeigename | Identity-Record `displayName` (nur mit Login) | `atprotoStore.getDisplayName()` → `gameResult`-Records |
| Session (Token, DPoP-Key) | IndexedDB des Origins (Bibliothek `@atproto/oauth-client-browser`) | `login.html`, `atproto-store.js` |
| Pending `{handle, next}` vor dem OAuth-Redirect | localStorage `p2p_atproto_pending` | `login.html` (nach dem Rundlauf konsumiert und gelöscht) |
| Spiegel `{did, handle, displayName}` | localStorage `p2p_atproto` | Chip, Lobby (sync, ohne Netz-Request); Änderungen in anderen Tabs über das `storage`-Event |

Ohne Handle/ohne Login funktionieren Name, Redirect und
Weiterleitung vollständig; es gibt kein Login-Feature, das blockiert.

### Betrieb und Kompatibilität

- **Keine Konfiguration, keine Migration.** Wer bisher einen Namen
  in die Topbar eingetragen hat, behält ihn (gleicher
  localStorage-Schlüssel) – kein erzwungener Umweg.
- **`guest.html` ist ein Weiterleitungs-Stub** auf `index.html`
  (alte Bookmarks, Ziele im Server-Rail, fremde Systeme mit altem
  Code). Der Server-Wechsel schickt weiterhin `guest.html` als
  Ziel; der Stub leitet um und bewahrt den `#bgz=`-Hash (die
  Server-Liste reist mit).
- **Namenswechsel in einem anderen Tab** (login.html) erreicht die
  offene Lobby über das `storage`-Event: `chat.js` meldet den Namen
  per `CHAT_HELLO` neu, der Chip rendert neu.
- **i18n:** übersetzt werden nur sichtbare Texte (DE/EN/FR/ES,
  `ident.*` und `lobby.*`). **`login.html` bleibt bewusst deutsch
  ohne i18n-Loader** — die Seite ist der eine feste Einstieg, kein
  Spiel-UI. Wer sie übersetzen will, braucht dort zuerst den
  i18n-Loader und die Keys.
- **Testen:** der vollständige manuelle Durchlauf (Login, Identity-
  Record, Ergebnis, Logout, zweiter Tab, zweiter Origin) steht in
  **`docs/atproto-checks.md`**.
