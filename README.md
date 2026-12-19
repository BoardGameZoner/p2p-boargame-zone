# boardgame.zone – Peer-to-Peer-Brettspiel-Plattform

Browser-basierte Plattform, auf der Gruppen Brettspiele zusammen
spielen – ganz ohne Spielserver im klassischen Sinne:

- **Der Host spielt im Browser** und lädt die Spiele als ZIP-Cartridge.
- **Cartridges laufen über WebRTC**: der Service Worker fängt
  `/game/*`-Requests ab und leitet sie per DataChannel an den Host
  weiter – der Server sieht nie Spielinhalte, nur Raumcode, Namen
  und ICE-Kandidaten.
- **Optional AT-Proto-Login**: Anzeigename, Handles und Spieler-
  ergebnisse liegen als Records im *eigenen* Pod (tngl.sh,
  bsky.social, selbst gehostet …), nie beim Spiel.

Reine HTML/CSS/JS ohne Framework, ohne CDN, ohne Build-Schritt.

## Ordnerstruktur

```
├── index.html            Einstiegsseite (Lobby, Server-Rail, Spielgalerie)
├── host.html             Host-Seite (Cartridge laden, Tische, Chat)
├── login.html            Identität: Anzeigename + optionales AT-Proto-Login
├── games.html            Auswertung: Runden, Statistik, Filter, Duelle
├── guest.html            Kompatibilitäts-Stub → index.html
├── sw.js                 Service Worker (fängt /game/* und leitet per WebRTC)
├── clan.png              Eigenes Clan-Logo (wird von /clan.png geladen)
├── css/                  theme.css (Design-Tokens, Light/Dark) + mobile.css
├── js/
│   ├── guest/            Gästeseite (Lobby, Beitritt, GWT-Lader, Galerie)
│   ├── host/             Host-Logik (Cartridge-VFS, Tische, Auto-Tische)
│   ├── shared/           Gemeinsam: config, i18n (DE/EN/FR/ES), Chat,
│   │                     AT-Proto-Store, Zertifikats-Prüfung, Server-Rail
│   ├── vendor/           Eingebettete Bibliotheken (atproto.js, jszip.min.js)
│   ├── virtual-websocket.js      Socket-Abstraktion (Phantom-WS über WebRTC)
│   ├── webrtc-bridge.js          SW-Bridge + GWT-Kommunikation (nur Gast)
│   ├── webrtc-host-server.js     Antwortet /game/* aus der ZIP (nur Host)
│   └── webrtc-signaling.js       Raum-/Tisch-/Spielprotokoll (beide Seiten)
├── cartridges/           Spiel-ZIPs (NICHT im Git, hier ablegen)
│   └── src/              Quellcode der mitgelieferten Cartridges
├── certs/                Zertifikats-Manifeste <zipHash>.json (public)
├── lexicon/              AT-Proto-Lexicon-Definitionen
├── tools/
│   ├── certify.js        Operator-Werkzeug: ZIPs signieren (L1)
│   ├── signaling_server.py  Raumliste, Beitritt, ICE-Relay (:8080)
│   └── atproto-build/    Build-Tooling für js/vendor/atproto.js
├── node-host/            Node-Variante des Hosts (CLI, Auto-Tische)
├── docs/                 Betriebswissen, Checks, Cartridge-API
└── .vscode/              Tasks (Web/Signaling/Host) + Settings
```

## Starten (lokal)

Voraussetzung: Python 3 (nur stdlib) und Node.js.

```bash
# 1) Web-Root auf :8000
python -m http.server 8000

# 2) Signaling auf :8000/8080 (eigener Prozess)
python tools/signaling_server.py
```

Danach: <http://127.0.0.1:8000/index.html> – zwei Tabs öffnen, in
Tab A hosten, in Tab B beitreten.

Optional:

```bash
# Spiel-ZIPs in cartridges/ ablegen -> Node-Host mit Auto-Tischen
node node-host/hostd.js

# Cartridge zertifizieren (Signaturschlüssel liegt ausserhalb des Repos)
node tools/certify.js sign cartridges/MeinSpiel.zip
```

In VS Code gibt es diese Schritte als Tasks
(`Strg+Shift+B` → „Web-Server …“, „Signaling …“, „Node-Host …“).

## Spiel-ZIPs

`cartridges/*.zip` ist **nicht** Teil des Repos (~41 MB Fremdinhalte);
die ZIPs kommen vom jeweiligen Betreiber bzw. aus dem Deployment.
Der Quellcode der mitgelieferten Cartridges liegt in
`cartridges/src/` und wird mit versioniert.

## Dokumentation

| Thema | Datei |
|---|---|
| Server betreiben (Signaling, TURN, Deploy) | `docs/deployment.md` |
| Cartridge-API (ZIP-Format, info.json, Icons) | `docs/cartridge-api.md` |
| Zertifizierungs-Workflow (L1) | `docs/certify_howto.md` |
| AT-Proto-Checks (Login, Daten, Runden) | `docs/atproto-checks.md` |
| Node-Host | `node-host/README.md` |

## Lizenz

Vor Veröffentlichung festlegen (siehe `LICENSE`).
