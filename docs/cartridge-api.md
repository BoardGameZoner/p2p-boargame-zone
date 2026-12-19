# Cartridge-Schnittstelle: Spieloptionen vor dem Spielstart

Manche Spiele bieten Einstellungen, die die Spieler **vor dem Start**
in der Plattform-Lobby wählen (bei Wizard z.B. welcher Würfelwert die
Runde beendet – dort fest auf „6" codiert). Die Plattform holt sich
dazu als JSON eine Liste möglicher Optionen vom Cartridge, zeigt sie in
der Lobby an (Checkbox je Option, dazu ggf. ein Dropdown) und übergibt
die Auswahl **vor** dem Spielstart an die Spiellogik.

```
Tisch anlegen ──► serverGetOptions() ──► LOBBY-Payload {defs, sel}
                                              │
Spieler hakt in der Lobby ──► LOBBY_OPTION ────┤ (Host validiert,
                                              │  broadcastet an alle)
Start aller Bereiten ──► serverSetOptions(auswahl) ──► serverStartGame /
                                                      onSpielStart
```

**Ohne diese Funktionen ändert sich nichts** – kein Feld in der Lobby,
kein Aufruf, kein Fehler (Regression zum bisherigen Verhalten).

## Die zwei Funktionen

Beide sind **optional**. Ein Cartridge definiert, was es kennt – die
Plattform prüft beide Stile und ruft mit dem passenden Stil auf:

| | **Tisch-Stil** (JS-Cartridge, in `/game/server.js`) | **Global-Stil** (GWT-Export, wie `serverStartGame`) |
|---|---|---|
| Abfragen | `window.serverGetOptions = () => [ … ]` | `$wnd.serverGetOptions = (gameId) => [ … ]` |
| Übergeben | `window.serverSetOptions = (auswahl) => { … }` | `$wnd.serverSetOptions = (gameId, auswahl) => { … }` |
| Aufrufzeitpunkt | einmalig beim Tisch-Anlegen | dasselbe |
| Vor dem Start | – | – |
| Isolation | Die Plattform bindet die Funktionen **pro Tisch** (derselbe `window`-Shim wie bei `VirtualServer`) – mehrere Tische derselben ZIP kollidieren nicht | Ein GWT-Modul wird für alle Tische geteilt, deshalb `gameId` = Tischcode – genau wie bei `serverStartGame(game, gameId, players)` |

Regel: **Tisch-Stil hat Vorrang, Global-Stil ist der Fallback.**
Definiere die Funktion nur an EINER Stelle (nicht in Bridge-Skript *und*
GWT-Modul).

## Rückgabe von `serverGetOptions`

```json
[
  { "name": "target_dice_value", "label": "Würfelwert",
    "possibleValues": ["1", "2", "3", "4", "5", "6"], "default": "6" },
  { "name": "two_dice", "possibleValues": null }
]
```

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `name` | ja | Schlüssel in der Auswahl, `[A-Za-z0-9_]{1,64}`, eindeutig |
| `label` | nein | Anzeigetext in der Lobby (Fallback = `name`; i18n macht das Spiel selbst – die Plattform übersetzt nur ihren eigenen Rahmen) |
| `possibleValues` | ja | `null` → reine Checkbox (an/aus); Array → Checkbox **plus** Dropdown mit genau diesen Werten |
| `default` | nein | Erstzustand. **Die Checkbox startet an, genau wenn `default` gesetzt ist** (Value-Option: muss in `possibleValues` stehen, sonst wird es verworfen; Checkbox-Option: nur `true` zählt). Damit bildet `default` das heutige Verhalten ab – ohne `default` ist alles aus und das Spiel nutzt seinen eingebauten Wert |

Grenzen (von der Plattform erzwungen): max. **50 Optionen**, je max.
**50 Werte**, `label` max. 100 Zeichen. Ungültige Einträge werden
verworfen; kommt gar kein Array zurück, gilt das Spiel als „ohne
Optionen". Auch asynchrone Rückgaben (`Promise`) sind erlaubt.

## Auswahl, die `serverSetOptions` erreicht

Übergeben wird nur das **Aktive** als flaches Objekt – nicht aktive
Optionen fehlen (internes Default des Spiels):

```js
serverSetOptions({ target_dice_value: "6" })   // two_dice war aus
// Checkbox-Option an:  serverSetOptions({ two_dice: true })
```

- Aufruf **genau einmal pro Spielstart**, vor `serverStartGame` bzw.
  `onSpielStart` – nicht bei jeder Änderung in der Lobby.
- Die Auswahl bleibt über Runden bestehen (nach Spielende wieder in der
  Lobby änderbar); beim nächsten Start wird der aktuelle Stand erneut
  übergeben.
- Wer ändern darf: **jeder Spieler in der Lobby** (letzte Meldung
  gewinnt). Der Host validiert strikt gegen die Definitionen –
  unbekannte Namen/Werte werden verworfen und geloggt.

## Beispiel: Wizard (JS-Cartridge)

In `/game/server.js` der ZIP:

```js
// Mögliche Optionen für die Plattform-Lobby
window.serverGetOptions = () => ([
  { name: 'target_dice_value', label: 'Würfelwert',
    possibleValues: ['1', '2', '3', '4', '5', '6'], default: '6' }
]);

// Auswahl VOR dem Start (default bildet das alte Verhalten ab)
let ziel = 6;
window.serverSetOptions = (auswahl) => {
  ziel = Number(auswahl.target_dice_value ?? 6);
};

// ... in onClientMessage statt "wurf === 6":
if (wurf === ziel) {
  window.VirtualServer.spielBeenden(ziel + ' gewürfelt');
}
```

An die Mitspieler broadcastet die Cartridge die Auswahl selbst, wenn
das Spiel sie anzeigen muss (z.B. in die `SPIEL_START`-Nachricht) – die
Plattform spielt `serverSetOptions` nur an den Host weiter, nicht an
die Gaeste.

## Beispiel: GWT-Cartridge

Aus dem kompilierten Modul exportieren (JSNI bzw. JsInterop), analog zu
`serverStartGame`:

```java
// Zwei Exporte, gameId = Tischcode (Multiplexing wie serverStartGame)
$wnd.serverGetOptions = new Function() {            // (gameId)
    public Object call(Object gameId) { return defsArray; }
};
$wnd.serverSetOptions = new Function() {            // (gameId, auswahl)
    public Object call(Object gameId, Object auswahl) { … }
};
```

Das GWT-Modul lädt die Plattform beim **Tisch-Anlegen** (nicht erst
beim Start), damit die Definitionen schon in der Lobby stehen – die
Ladung ist einmalig pro Seite gecacht. Existieren die Exporte nicht
noch, sind einfach keine Optionen sichtbar; der Start versucht die
Ladung erneut.

Alternativ können die (statischen) Definitionen auch in der dünnen
Bridge-`server.js` als Tisch-Stil stehen – dann ist kein Früh-Laden
nötig, `serverSetOptions` läuft aber weiterhin Global-Stil (oder eben
ebenfalls in der Bridge).

## Sicherheit & Grenzen

- Die Definitionen sind Spiel-Inhalt und werden an alle Gaeste
  gesendet; die **Auswahl kommt von Gaesten** und wird gegen die
  Definitionen geprüft (Name bekannt, Wert in `possibleValues`, Typ
  korrekt) – erst danach erreicht sie `serverSetOptions`.
- Die Optionen sind **kein Attest**: Wer am Tisch sitzt, kann sie
  drehen. Ergebnisse/Stats in den Pods der Spieler sind davon
  unberührt (siehe `deployment.md` §9).
- Gerendert wird ausschließlich mit `textContent`/DOM-Bau
  (XSS-Regel der Lobby-Dateien).

---

## info.json – Name & Cover pro Sprache

Manche Spiele heißen in jedem Land anders und tragen ein anderes
Cover („Keksekaestchen" heißt irgendwo „Cookie Box"). Dazu legst du
in die ZIP – neben `server.js` und `GameIcon.jpg` – eine
**`/game/info.json`** ab. Die Plattform zeigt dann pro Gast genau
die Sprache an, die dieser in der Plattform eingestellt hat.

```json
{
  "name": "Cookie Box",
  "names": { "de": "Keksekaestchen", "en": "Cookie Box", "de-CH": "Chueschachtel" },
  "icon": "GameIcon.jpg",
  "icons": { "en": "GameIcon_en.jpg", "de-CH": "GameIcon_ch.jpg" }
}
```

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `name` | nein | Basis-Anzeigename. Die Plattform streut ihn unter den Plattform-Sprachen (`de`, `en`, `fr`, `es`), wo `names` keine explizite Übersetzung hat – so fällt der Gast nie unnötig auf den ZIP-Dateinamen zurück |
| `names` | nein | `{code: Anzeigename}` pro Sprach- **oder** Ländercode: `"de"`, `"en"`, `"de-CH"`, `"fr-FR"` … |
| `icon` | nein | Anderes Basis-Cover als `GameIcon.jpg` (Pfad relativ zu `/game/`; die Datei `GameIcon.jpg` bleibt trotzdem Pflicht) |
| `icons` | nein | `{code: Dateiname}` pro Code – JPG oder PNG, flach in `/game/` (kein `../`, keine Unterordner) |

**Anzeigekette** (pro Gast, in dessen UI-Sprache):

```
Namen:  names[exakt, „de-CH"] → names[Basissprache, „de"] → name → ZIP-Dateiname
Cover:  icons[exakt]          → icons[Basissprache]       → icon → GameIcon.jpg
```

**Wo es erscheint:** Cartridge-Galerie, Tischliste und Lobby-Kopfzeile –
jeweils in der Sprache des jeweiligen Gastes (auch bei gemischten
Sprachen am selben Tisch). Der **Host** zeigt weiter den ZIP-Dateinamen
(eine Sprachwahl hat er nicht).

**Bewusst unverändert (Originalname):** `clientInit(gameName)` in der
Cartridge und `gameName` in den Ergebnis-Records erhalten immer den
ZIP-Dateinamen – lokalisierte Namen sind reine Anzeige.

**Ohne `info.json`** (oder mit kaputter/leerer Datei) gilt exakt das
Verhalten wie bisher: ZIP-Dateiname + `GameIcon.jpg`. Einzelne
ungültige Einträge werden verworfen, der Rest gilt – die Logs zeigen
dazu eine Warnung.

**Caps** (von der Plattform erzwungen): JSON ≤ 8 KB · `name` ≤ 100
Zeichen · ≤ 8 Namen, Codes `^[a-z]{2}(-[A-Za-z]{2})?$` · ≤ 4 lokalisierte
Icons, Data-URL ≤ 16 000 Zeichen (128px-Verkleinerung, wie das
Basis-Icon).

**Übersetzungsschutz:** Die Plattform markiert alle
Spielnamen-Elemente mit `translate="no"` – der Browser übersetzt
Namen und Cover nie. UI-Rahmen textet die Plattform selbst (i18n),
Spielinhalte kommen unverändert aus der ZIP.
