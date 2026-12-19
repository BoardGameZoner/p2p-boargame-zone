# atproto-build — Build-Verzeichnis für `js/vendor/atproto.js`

Dieser Ordner baut **eine** Datei: den OAuth-Bundle, den `login.html`
und `atproto-store.js` im Browser laden. Er gehört zum Repo, sein
`node_modules` nicht (reines Werkzeug, kein Laufzeit-Code der App).

## Bauen

```powershell
cd tools/atproto-build
npm install                      # einmalig
npx esbuild entry.js --bundle --format=iife --global-name=Atproto `
        --minify --target=es2020 --outfile=../../js/vendor/atproto.js
```

`entry.js` ist die einzige Einstiegsdatei und bewusst klein:

```js
export { BrowserOAuthClient } from '@atproto/oauth-client-browser';
export { AtprotoDohHandleResolver } from '@atproto-labs/handle-resolver';
export { atprotoLoopbackClientMetadata, buildAtprotoLoopbackClientId } from '@atproto/oauth-types';
```

Ergebnis: IIFE mit globalem `Atproto` (~211 KB), das über
`<script src="js/vendor/atproto.js">` geladen wird. **Kein CDN** —
die App läuft auch offline/ohne Dritt-Abhängigkeit beim ersten
Laden (nur der Login braucht Netz).

## Pakete

| Paket | Warum |
|---|---|
| `@atproto/oauth-client-browser` | OAuth-Flow (PKCE, DPoP, Handle-Eingabe), Session im **IndexedDB** des Origins |
| `@atproto/oauth-types` | Loopback-Metadaten (`atprotoLoopbackClientMetadata`, `buildAtprotoLoopbackClientId`) |
| `@atproto-labs/handle-resolver` | `AtprotoDohHandleResolver` — Handle → DID über DNS-over-HTTPS |
| `esbuild` | Bundler (nur Build-Zeit) |

**Kein `@atproto/api`:** die App macht genau drei XRPC-Aufrufe
(`com.atproto.repo.getRecord`, `putRecord`, `listRecords`) und
schickt sie direkt über `session.fetchHandler` — das ist ein
signierter Fetch (DPoP) gegen die Token-Audience. Ein SDK bringt
dafür ~100 KB mehr und bricht das SDK-freie Prinzip von
`atproto-store.js` (siehe auch `supabase-store.js` vorher: reine
`fetch`-Aufrufe).

## Datenschutz: Handle-Auflösung per DoH

Handle → DID braucht TXT-Records (`_atproto.<handle>`); ein Browser
kann selbst kein DNS abfragen. Deshalb `AtprotoDohHandleResolver`
mit konfigurierbarem DoH-Endpunkt:

```js
APP_CONFIG.atproto.dohEndpoint   // in js/shared/config.js
// Standard: 'https://cloudflare-dns.com/dns-query'
```

Der von der Bibliothek dokumentierte `bsky.social`-Resolver leitet
Handle **und** Client-IP an Bluesky weiter — bewusst nicht benutzt.
Wer mag, betreibt einen eigenen DoH-Dienst und trägt ihn ein; dann
verlassen keine Anfragen den eigenen Betrieb.

## Loopback-Regeln (Dev)

- Gültige Redirect-URIs sind nur `http://127.0.0.1:<port>` und
  `http://[::1]:<port>` — **nicht** `localhost`.
  `login.html` leitet `localhost` deshalb sofort um (sonst sind
  localStorage/IndexedDB ein *anderer* Speicher als der der
  Redirect-URI).
- Bei Loopback sind die Metadaten **eingebaut** (Scope und
  `redirect_uri` stecken als Parameter in der `client_id`), weil die
  Authorization-Server `http://localhost/...` nicht abrufen dürfen.
  Konsequenz: Refresh-Token ~1 Tag gültig, kein Silent-Sign-in.
  Produktiv nutzt die App stattdessen
  `BrowserOAuthClient.load({ clientId: location.origin + '/.well-known/oauth-client-metadata.json' })`
  — s. `deployment.md` §9.

## Prüf-Werkzeuge (ohne Browser)

```powershell
# NSID gültig? (z. B. beim Neuanlegen eines Record-Typs)
node -e "import('./node_modules/@atproto/syntax/dist/index.js').then(m=>console.log(m.isValidNsid('zone.boardgame.gameResult')))"

# Lexicon-Datei echt parsebar? (revision = Zahl, keine 'number'-Typen …)
node -e "const fs=require('fs');import('./node_modules/@atproto/lexicon/dist/index.js').then(m=>{const p=m.parseLexiconDoc(JSON.parse(fs.readFileSync('../../lexicon/zone.boardgame.gameResult.json','utf8')));console.log('OK',p.id,Object.keys(p.defs).join(','))})"
```

`@atproto/syntax` und `@atproto/lexicon` kommen als indirekte
Abhängigkeiten mit — sie sind **nicht** im Bundle enthalten.

## Nach dem Bauen

1. `node --check ../../js/vendor/atproto.js` (Syntax).
2. Seiten mit Cache-Buster neu laden (`?cb=<ts>`) — der Dev-Server
   (`python -m http.server`) liefert keine Cache-Header.
3. Version im `<script>`-Tag hochziehen (`?v=…`), falls sich die
   Datei für andere geändert hat.
