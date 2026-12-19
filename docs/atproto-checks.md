# AT-Proto-Test-Checkliste (manuell)

Pflichtdurchlauf für Identität und Ergebnis-Pods. Hintergrund und
Betriebswissen: **`deployment.md` §9 (Ergebnisse) und §11 (Identität)**.

## Voraussetzungen

- Dev-Server im Projektordner: `python -m http.server 8000`
- Für echte Runden zusätzlich: `python tools/signaling_server.py` (:8080)
- **Immer `http://127.0.0.1:8000` benutzen, nie `localhost`**
  (Loopback-Regel + localStorage/IndexedDB sind pro Origin,
  s. deployment.md §11)
- DevTools-Konsole offen; harte Reloads mit `?cb=<ts>` (der
  Dev-Server liefert keine Cache-Header)
- Zum Prüfen der Records ein **PDS-Viewer/Explorer** (z. B. PDSls)
  oder direkt `GET /xrpc/com.atproto.repo.listRecords?repo=<did>
  &collection=zone.boardgame.gameResult`

**Status:** T1 ✅ · T2 ✅ · T4 (Speichern) ✅ · T10 ✅ · Rest offen
(braucht einen erneuten Consent bzw. eine echte Runde)

| # | Test | Status |
|---|---|---|
| T1 | Ohne Login: Name → Redirect → Chip | ✅ |
| T2 | Login per Handle + Rückweg | ✅ |
| T3 | Identity-Record schreiben + Read-Back | offen |
| T4 | Ergebnis-Record + Dedupe | teilweise (Speichern ✅, Dedupe offen) |
| T5 | Ausloggen + neuer Login | offen |
| T6 | Namenswechsel im zweiten Tab | offen |
| T7 | Portabilität: zweiter Origin | offen |
| T8 | `localhost` → `127.0.0.1` | offen |
| T9 | PDS/Netz weg → stiller No-Op | offen |
| T10 | `games.html`: Auswertung ohne Indexer | ✅ (2026-12-19) |

---

## T1 — Ohne Login weiter ✅

**Schritte:** `http://127.0.0.1:8000/index.html?cb=<ts>` →
Weiterleitung auf `login.html?next=…` → Namen eintragen →
„Ohne Anmeldung weiter →".

**Erwartet:** Zurück auf `index.html?next=…`, Name-Chip zeigt den
Namen, Status „Nur lokal (ohne Login)", grüner Punkt aus.

**Verifikation:** Konsole fehlerfrei; `localStorage.p2p_player_name`
gesetzt; `p2p_atproto` fehlt.

## T2 — Login per Handle ✅

**Schritte:** `login.html` → Handle eingeben (z. B.
`mik.bsky.social` oder `mik.tngl.sh`) → „Einloggen" → beim Provider
anmelden und zustimmen → Rückkehr.

**Erwartet:** Auto-Weiterleitung auf das `?next`-Ziel (wenn ein
Name gesetzt ist), Chip mit **grünem Punkt**, Status
„Angemeldet als \<handle\>". Ohne `?next` bleibt man auf
`login.html`, der Knopf zeigt dann „Zur Lobby →".

**Verifikation:** `localStorage.p2p_atproto` enthält
`{did, handle, displayName}`; `p2p_atproto_pending` ist danach
**gelöscht** (wurde beim Rundlauf konsumiert); Konsole fehlerfrei.
Ist am 2026-12-18 so beobachtet worden (Chip „Angemeldet als
brettspielwelt.bsky.social").

## T3 — Identity-Record (rkey `account`)

**Schritte:** Eingeloggt auf `login.html` → Anzeigename + beliebige
Plattform-Handles ausfüllen → „Identität speichern".

**Erwartet:** Meldung „Gespeichert." (bei Pod-Problem stattdessen
„Lokal gespeichert, Pod nicht erreichbar." in Gelb – dann ist nur
das localStorage aktualisiert).

**Verifikation:**
1. Im PDS-Viewer den Record `zone.boardgame.identity` mit rkey
   `account` prüfen: `$type`, `displayName`, `createdAt`, ggf.
   `platformIds` (mindestens ein Handle, sonst fehlt das Feld).
2. Seite neu laden: das Formular zeigt die **Pod-Werte** – „Pod
   gewinnt" gegenüber dem lokalen Speicher (derselbe Mechanismus wie
   früher „Server gewinnt").

## T4 — Ergebnis-Record + Dedupe

**Schritte:** Eingeloggt eine Runde bis zum Ende spielen
(Host + Gast, Tischcode notieren).

**Erwartet:** Toast „Ergebnis gespeichert" (`lobby.saved`), und im
Pod ein Record `zone.boardgame.gameResult`:

```json
{ "$type": "zone.boardgame.gameResult", "roomCode": "VTCK",
  "gameName": "…", "place": 2, "points": 10, "playedAt": "…" }
```

rkey = `<tisch-code>-<zeitstempel>` (rkey-sicher gemacht),
`points`/`place` **ganzzahlig** (Store rundet, Lexicon kennt kein
`float`), `opponents` ggf. mit `did` (s. u.).

**Gegner-DID prüfen (Zuordnung zum Pod):** Wenn alle Spieler
eingeloggt waren, steht in `opponents[].did` die AT-Proto-DID des
jeweiligen Gegners — gegen dessen Chip/`p2p_atproto` abgleichen:
muss exakt übereinstimmen. Nicht eingeloggte Gegner haben **kein**
`did`-Feld (dann greift nur der Name). Die DID gilt erst ab dem
Beitritt: nachträglicher Login erst nach Reload/Resume sichtbar.
`did` ist selbst-angegeben wie der Name (nur die DID des
Speichernden ist belegt).

**Dedupe prüfen:** denselben Versuch ein zweites Mal anstoßen
(zweiter Tab desselben Tisches) → **kein zweiter Toast, kein zweiter
Record**: `localStorage.bgz_saved_results` enthält die `matchId`
bereits, und selbst ohne das wäre `putRecord` mit gleichem rkey
idempotent.

**Verifikation:** `listRecords` zählt genau einen Record pro Runde;
`bgz_saved_results` (max. 50 Einträge) enthält die `matchId`.

## T5 — Ausloggen und neu einloggen

**Schritte:** Chip → Dropdown → „Ausloggen".

**Erwartet:** grüner Punkt weg, Status „Nur lokal (ohne Login)",
**Name bleibt**, keine Weiterleitung (die Lobby läuft weiter).

**Verifikation:** `localStorage.p2p_atproto` ist gelöscht; der Token
wurde am Issuer **widerrufen** (alte Session damit ungültig); ein
frischer Login (T2) funktioniert wieder und stellt den Spiegel her.

## T6 — Namenswechsel im zweiten Tab

**Schritte:** Zwei Tabs offen (z. B. `login.html` und `index.html`),
in `login.html` Namen ändern bzw. aus-/einloggen.

**Erwartet:** der Chip in der Lobby aktualisiert sich **ohne
Reload** (`storage`-Event); `chat.js` meldet den Namen per
`CHAT_HELLO` neu.

**Verifikation:** Chip-Text ändert sich im anderen Tab; Konsole
ohne Fehler.

## T7 — Portabilität: zweiter Origin (Kern-Motivation)

**Schritte:**
1. Zweiten Server starten: `python -m http.server 8010` (anderer
   Port = anderer Origin = eigener localStorage **und** eigene
   IndexedDB).
2. `http://127.0.0.1:8010/index.html` → Redirect auf `login.html` →
   Namen eingeben (lokal, pro Origin!) → Login mit **demselben
   Handle** wie in T2 → Consent.

**Erwartet:** Identity- und Ergebnis-Records sind **exakt dieselben
wie auf :8000** – sie liegen im PDS des Nutzers, nicht in der
Instanz. Der Chip zeigt denselben Handle/dieselbe DID.

**Verifikation:** `listRecords` aus der :8010-Session liefert die
Records, die auf :8000 entstanden sind; „Identität speichern" auf
:8010 überschreibt denselben rkey `account` (nichts wird doppelt).

**Gewollt und erwartet:** `p2p_player_name` ist auf :8010 leer –
der Name ist die *lokale Arbeitskopie*, der Pod ist die portable
Quelle.

## T8 — `localhost` vs. `127.0.0.1`

**Schritte:** `http://localhost:8000/login.html` aufrufen.

**Erwartet:** sofortige Umleitung auf
`http://127.0.0.1:8000/login.html` (Query und Hash wandern mit).

**Verifikation:** URL ist `127.0.0.1`; Name/Session sind da, **wenn
vorher auch `127.0.0.1` genutzt wurde**. Wurde vorher `localhost`
benutzt, ist der Speicher dort verblieben (anderer Origin) – das ist
gewollt, kein Datenverlust.

## T9 — PDS/Netz weg: stiller No-Op

**Schritte:** Eingeloggt, dann in den DevTools die Netzwerkverbindung
simulieren (Offline) bzw. die PDS unerreichbar machen, Runde beenden.

**Erwartet:** **kein** Toast „Ergebnis gespeichert", stattdessen
`lobby.saveFailed` (gelb/warn); die Seite läuft normal weiter, kein
JS-Fehler, keine Fehler-Stacks.

**Verifikation:** `bgz_saved_results` enthält die `matchId` **nicht**
(`localMark` nur bei `res.ok`); Konsole fehlerfrei; ein späterer
Login holt den verpassten Stand nicht nach (bewusste Grenze,
deployment.md §9 „Grenzen").

## T10 — `games.html`: Auswertung ohne Indexer ✅

**Schritte:** `http://127.0.0.1:8000/games.html?cb=<ts>` aufrufen
(kein Login, kein Name nötig). Danach: Aktualisieren-Knopf, Eingabe
eines bereits getrackten Handles (z. B. `armistice.tngl.sh`), eine
ungültige Eingabe, Sprachwechsel (EN/FR/ES), ein harter Reload und
die Filterleiste (Tisch `VTCK` wählen, danach „Filter zurücksetzen").

**Erwartet:** Nur **vollständige** Runden in der Tabelle
(Datum · Spiel · Tisch · Platzierungen), je Spieler eine Statistik
karte (Runden/Siege/Ø Platz), darunter die Zahl der bewusst
ausgeblenden Runden. Sollwert mit dem Stand 2026-12-19:

- **sichtbar:** `VTCK-1797586902728` (2 Reports, der alte ohne
  Gegner-DIDs) und `CM7R-1797591259262` (2 Reports mit DIDs)
- **verborgen:** `SPAQ-1797590852603` sowie `CM7R-1797591054603`
  und `CM7R-1797591030866` (je 1 Report) → „3 unvollständige Runden
  ausgeblendet"

**Verifikation:** Konsole fehlerfrei; Handle-Eingabe meldet bei
bekanntem Spieler „wird schon angezeigt" (Auflösung über
`/.well-known/atproto-did` liefert die DID), ungültige Eingabe meldet
„keine gültige DID oder Handle"; Sprachwechsel übersetzt Titel,
Spalten, Knöpfe und den Ausblenden-Hinweis; der Cache
(`localStorage.bgz_games_cache`) wird beim Reload benutzt und vom
Aktualisieren-Knopf erneuert. **Filter:** Tisch `VTCK` zeigt genau
eine Runde und schaltet alle Auswertungen mit (Statistik 1/1 bzw.
0/2, „Je Spiel" 1 Runde, Duelle 1 mit 1 : 0), ohne Treffer (Datum
in der Zukunft) meldet die Seite „0 von 2 Runden im Filter." und
blendet „Je Spiel"/„Duelle" aus, „Filter zurücksetzen" stellt beide
Runden wieder her. Details: `deployment.md` §9
„Auswertung der Daten".

---

## Nicht Teil der Checkliste (bewusst später)

- **Leaderboard/Statistik über alle Spieler** – braucht einen
  eigenen Indexer/AppView (deployment.md §9 „Auswertung der Daten").
  Ohne Indexer existiert nur die Auswertung **getrackter** DIDs:
  `games.html` (T10).
- **Host-Attestation** (HMAC über das Ergebnis) – Ergebnisse sind
  eigene Eingabe.
- **Übersetzung von `login.html`** – bewusst deutsch ohne
  i18n-Loader (deployment.md §11).
