# p2p-boargame-zone
# BoardGameZone

### A free, open and decentralized peer-to-peer network for online board gaming.

**BoardGameZone is built on the belief that digital communities and the infrastructure connecting them should belong to everyone — not to corporations, monopolies or private interests.**

---

## Our Vision

BoardGameZone is an open-source project aiming to create a free, decentralized peer-to-peer networking system for online board game portals.

We believe that playing together should not depend on centralized platforms, commercial gatekeepers or the goodwill of companies whose primary responsibility is to their shareholders.

The internet was built on the idea of connecting people. We want to help bring that idea back to online gaming.

BoardGameZone aims to provide the technical foundation for an open ecosystem in which independent communities, developers and board game portals can connect, communicate and operate together — without having to surrender control to a central authority.

## Freedom Over Profit

BoardGameZone is not designed to become another commercial platform, venture capital investment or proprietary technology waiting to be monetized.

We reject the idea that every successful community, every technological achievement and every shared resource must eventually be turned into a commercial product.

We believe that:

- **Technology should serve people, not capital.**
- **Knowledge should be shared, not monopolized.**
- **Communities should control their infrastructure, not depend on corporate platforms.**
- **Cooperation is more valuable than competition for ownership and market dominance.**
- **Free software should remain free, even when it becomes successful.**

This does not mean that commercial organizations or businesses are unwelcome. They are free to participate, operate nodes and use BoardGameZone.

What we oppose is the privatization of shared work: taking something created by a community, closing it off and turning it into an exclusive commercial advantage.

We welcome participation, not appropriation.

## Decentralization Is More Than Technology

For us, decentralization is not simply a technical feature.

A truly decentralized network should not depend on a single company, server operator or organization to survive.

No single entity should be able to decide who may participate, which communities are allowed to exist or whether the network continues to operate.

BoardGameZone aims to enable:

- Independent operation of network nodes.
- Direct peer-to-peer communication wherever possible.
- Open protocols and publicly available specifications.
- Independent board game portals and communities.
- Community-driven development and governance.
- Long-term sustainability without dependence on a single commercial entity.

The network should belong to the people who build it, operate it and use it.

## Why AGPL-3.0?

BoardGameZone is released under the **GNU Affero General Public License v3.0 (AGPL-3.0)**.

This is a deliberate philosophical and political decision.

Permissive licenses such as MIT or Apache 2.0 allow anyone to take publicly developed software, modify it, turn it into a proprietary product and withhold those improvements from the community.

We do not want that to happen to BoardGameZone.

The AGPL-3.0 protects the freedom of the software by requiring organizations and individuals who modify the covered software and make it available to others over a network to offer those users access to the corresponding source code of their modified version.

In practice, this means:

- Everyone is free to use BoardGameZone.
- Everyone is free to study, modify and improve it.
- Everyone is free to operate their own nodes and services.
- Commercial use is permitted.
- Modifications must remain available under the same license when the AGPL's distribution or network-use conditions apply.
- No one can take the community's work, create a closed derivative and withhold its source code from the people using it.

**Freedom must be preserved, not merely granted once.**

We do not believe that open-source software should become a free development resource for proprietary competitors.

The AGPL-3.0 is our way of ensuring that the freedoms we establish today remain protected as BoardGameZone grows.

Read the full license: [GNU Affero General Public License v3.0](https://www.gnu.org/licenses/agpl-3.0.html).

## A Community Project

BoardGameZone is intended to be developed openly and collaboratively.

We welcome:

- Developers and contributors.
- Independent board game portals.
- Open-source communities.
- Network operators.
- People who believe in a free and decentralized internet.

You do not need permission from a central organization to build on an open network.

You do not need to agree with every aspect of our philosophy to contribute technically. However, we ask everyone participating in the project to respect its fundamental commitment to software freedom.

Contributions to BoardGameZone are expected to be made available under AGPL-3.0.

## Our Long-Term Commitment

BoardGameZone should never become dependent on a business model that requires restricting access, introducing artificial scarcity or placing essential infrastructure behind proprietary barriers.

We want a network that can outlive its original developers, its initial contributors and even the organizations that first put it into operation.

If BoardGameZone succeeds, its success should be measured not by revenue, market share or corporate ownership, but by the number of independent communities that can connect and play together.

**A free network. A shared infrastructure. No central owner. No proprietary future.**

---

*BoardGameZone — Built together. Owned by no one. Free for everyone.*

**License:** GNU Affero General Public License v3.0 (AGPL-3.0)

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

