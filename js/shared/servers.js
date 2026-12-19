// ============================================================
// shared/servers.js - DIE Server-Liste der Rail (guest + host).
//
// MODELL: Jedes System ist vollstaendig - sein Web-Server liefert
// host.html/guest.html UND betreibt /signaling. Deshalb ist ein
// Server-Wechsel kein Umbau der laufenden Verbindung, sondern ein
// RELOAD auf die Basis-URL des Zielsystems. config.js leitet dort
// die Signaling-URL automatisch aus location.host ab; Service
// Worker, Zertifikate und Raumliste kommen ohnehin vom Zielsystem
// mit. Gast und Host eines Tisches sind dadurch immer auf derselben
// Version (kein Versionskonflikt mehr, s. docs/deployment.md §5).
//
// SPEICHERORT: localStorage DIESER Origin.
//   Schluessel 'bgz_servers_v1' -> [{name,url}, ...]
//   Das ist "im Browser des Nutzers", ueberlebt den Neustart und
//   braucht keinen Server. ABER localStorage ist PRO ORIGIN:
//   localhost:8000, localhost:8010 und free.brettspiel.digital haben
//   JEDE einen eigenen Speicher. Nach dem ersten Wechsel waere die
//   Liste auf dem Ziel leer - man haette keinen Rueckweg mehr.
//
// DESHALB: die Liste reist IM URL-HASH mit.
//   Beim Wechsel:  <ziel>/guest.html#bgz=<json>
//   Der Hash geht nie an den Server (nur clientseitig), die Ziel-
//   Seite liest ihn beim Laden, mischt ihn in ihre localStorage-Liste
//   und loescht ihn danach aus der Adressleiste (replaceState).
//   Kein Zentralstelle, keine Server-Aenderung, keine Einsicht
//   Dritter. Dabei reisen ausserdem mit: Spielername und Sprache
//   (beide ebenfalls pro Origin gespeichert - sonst mussten sie auf
//   jedem System neu eingetragen werden).
//
// REIHENFOLGE: NACH log.js, VOR i18n.js!
//   Der Hash-Transfer muss in localStorage stehen, BEVOR i18n.js
//   bgz_lang aufloest und BEVOR sessions.js bzw. host/main.js den
//   Namen (p2p_player_name) fuer Chip/Chat auslesen.
//   Beim Laden laeuft deshalb NUR serverTransferApply() auf Top-Level
//   (bewusste Ausnahme wie in webrtc-bridge.js): reines localStorage-
//   Schreiben, keine Abhaengigkeit von t() oder log(). Alles andere
//   ist Deklaration; initServerRail() ruft main.js auf.
// ============================================================
const SERVERS_KEY = 'bgz_servers_v1';   // localStorage: die Liste
const SERVERS_HASH_KEY = 'bgz';         // Hash-Parameter beim Umschalten
const SERVERS_MAX = 20;                 // haelt die Hash-URL kurz
// Doppelt zu I18N_LANGS in i18n.js - denn i18n.js laeuft JEDOCH ERST
// NACH DIESER DATEI (sie muss den empfangenen Wert schon vorfinden).
const SERVER_LANGS = ['de', 'en', 'fr', 'es'];

let serverList = [];             // vollstaendige Liste, inkl. "diese Seite"
let serverPageFile = 'index.html'; // von initServerRail gesetzt
let serverInitDone = false;

// ------------------------------------------------------------
// Hilfen
// ------------------------------------------------------------
function hostOf(url) {
    try { return new URL(url).host; } catch (e) { return String(url || ''); }
}

// Basis-URL DIESES Systems (ohne Seitennamen, ohne Slash):
//   https://host/                 -> https://host
//   https://host/index.html       -> https://host
//   https://host/spiel/index.html -> https://host/spiel
// guest.html zaehlt mit: der Stub leitet auf index.html weiter, alte
// Links und Ziele im Server-Rail nennen aber noch den alten Namen.
function serverBaseUrl() {
    const path = location.pathname
        .replace(/\/+(?:index|guest|host)\.html\/?$/i, '')
        .replace(/\/+$/, '');
    return location.origin + path;
}

function serverSelfEntry() {
    return { id: serverBaseUrl(), name: location.host || 'Diese Seite', url: serverBaseUrl() };
}

function serverIndexOf(url) {
    for (let i = 0; i < serverList.length; i++) {
        if (serverList[i].url === url) return i;
    }
    return -1;
}

// Systemschluessel: Scheme-UNABHAENGIG. "http://host/pfad" und
// "https://host/pfad" sind dieselbe Instanz - nur anders konfiguriert.
// Ohne das wuerde man sich selbst als fremden Server einfuegen (der
// eigene Eintrag liegt als http:// vor, die Eingabe landet als https://).
function serverKeyOf(url) {
    try {
        const u = new URL(url);
        return (u.host + u.pathname).replace(/\/+$/, '').toLowerCase();
    } catch (e) {
        return String(url || '').toLowerCase();
    }
}

function serverIndexOfKey(key) {
    for (let i = 0; i < serverList.length; i++) {
        if (serverKeyOf(serverList[i].url) === key) return i;
    }
    return -1;
}

// Hostname plausibel? new URL() ist erstaunlich nachsichtig - daraus
// entstehen Eintraege wie "https://hallo%20welt". Nur echte Namen
// durchlassen: DNS-Name, IPv4 oder IPv6 (in eckigen Klammern).
function serverHostOk(host) {
    if (!host) return false;
    if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true;               // IPv6
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;          // IPv4
    return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i
        .test(host);
}

// Privater/lokal gehosteter Name? Dann ist im Zweifel http richtig
// (lokaler Dev: python -m http.server auf :8000 spricht kein TLS).
// Alles andere bekommt https - das ist bei veroeffentlichten Servern
// der Normalfall.
function serverPreferHttp(host) {
    const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h === '0.0.0.0' || h === '::1') return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    if (/\.(local|lan|home|intranet)$/.test(h)) return true;
    return false;
}

function serverListLoad() {
    try {
        const a = JSON.parse(localStorage.getItem(SERVERS_KEY));
        return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
}

function serverListSave() {
    try { localStorage.setItem(SERVERS_KEY, JSON.stringify(serverList)); } catch (e) {}
}

// ------------------------------------------------------------
// Eingabe pruefen und auf eine Basis-URL bringen.
//   - Scheme ergaenzen: privat/lokal -> http, sonst https
//   - nur http/https (blockt javascript:, data: etc.)
//   - Hostname ernsthaft pruefen (new URL ist nachsichtig)
//   - angehaengtes guest.html/host.html abtrennen
//   - Query und Hash raus, abschliessende Slashes raus
// ACHTUNG: ob die Adresse wirklich ein Spiel-System ist, laesst sich
// cross-origin NICHT pruefen (CORS liefert keinen lesbaren Status).
// Geprueft wird nur die Form.
// ------------------------------------------------------------
function serverNormalize(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return { ok: false, err: 'empty' };

    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);

    // Erst mit https:// probieren, um an den Hostnamen zu kommen -
    // daraus entscheidet sich das Schema fuer den echten Aufruf.
    let probe = null;
    try { probe = new URL((hasScheme ? '' : 'https://') + s); } catch (e) {
        return { ok: false, err: 'invalid' };
    }
    if (!hasScheme) {
        s = (serverPreferHttp(probe.hostname) ? 'http://' : 'https://') + s;
    }

    let u;
    try { u = new URL(s); } catch (e) { return { ok: false, err: 'invalid' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, err: 'invalid' };
    if (u.username || u.password) return { ok: false, err: 'invalid' };   // user:pass@host
    if (!serverHostOk(u.hostname)) return { ok: false, err: 'invalid' };

    u.pathname = u.pathname.replace(/\/+(?:index|guest|host)\.html\/?$/i, '');
    u.search = '';
    u.hash = '';

    return { ok: true, url: u.toString().replace(/\/+$/, '') };
}

// ------------------------------------------------------------
// Liste verwalten
// ------------------------------------------------------------
function serverEnsureSelf() {
    const self = serverSelfEntry();
    if (serverIndexOfKey(serverKeyOf(self.url)) >= 0) return false;
    serverList.unshift(self);      // "diese Seite" immer erster
    serverListSave();
    return true;
}

function serverMergeAdd(entries) {
    let changed = false;
    if (!Array.isArray(entries)) return false;
    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (!e) continue;
        const n = serverNormalize(e.url);
        if (!n.ok || serverIndexOfKey(serverKeyOf(n.url)) >= 0) continue;
        if (serverList.length >= SERVERS_MAX) break;
        let name = String(e.name == null ? '' : e.name).trim().slice(0, 40);
        if (!name) name = hostOf(n.url);
        serverList.push({ id: n.url, name: name, url: n.url });
        changed = true;
    }
    return changed;
}

function serverAdd(raw) {
    const n = serverNormalize(raw);
    if (!n.ok) return n;
    const key = serverKeyOf(n.url);
    if (key === serverKeyOf(serverBaseUrl())) return { ok: false, err: 'dupe' };
    if (serverIndexOfKey(key) >= 0) return { ok: false, err: 'dupe' };
    if (serverList.length >= SERVERS_MAX) return { ok: false, err: 'full' };
    serverList.push({ id: n.url, name: hostOf(n.url), url: n.url });
    serverListSave();
    return { ok: true, url: n.url };
}

function serverRemove(url) {
    const i = serverIndexOf(url);
    if (i < 0) return false;
    serverList.splice(i, 1);
    serverListSave();
    serverRender();
    return true;
}

// ------------------------------------------------------------
// Wechsel
// ------------------------------------------------------------
// Waehrend ein Tisch offen ist, darf nicht umgeschaltet werden -
// sonst ist der Sitzplatz hinterher weg. Gast: laeuft ein Spiel,
// Host: sind Tische offen?
function serverSwitchBlocked() {
    if (typeof guestInRoom !== 'undefined' && guestInRoom) return true;
    if (typeof tables !== 'undefined' && tables && tables.size > 0) return true;
    return false;
}

// Welche Seite bin ich gerade? (index.html / host.html)
// Gast-Seite: IMMER guest.html als Transfer-Ziel - der Stub auf
// leitet auf index.html weiter und existiert auch bei Zielsystemen
// mit altem Code (dort ist guest.html die echte Lobby). So bleibt
// der Server-Wechsel in BEIDE Richtungen kompatibel.
function serverTargetFile() {
    const base = location.pathname.split('/').pop() || '';
    if (/^host\.html$/i.test(base)) return 'host.html';
    return 'guest.html';
}

function serverSwitch(url) {
    const n = serverNormalize(url);
    if (!n.ok || serverKeyOf(n.url) === serverKeyOf(serverBaseUrl())) return;

    if (serverSwitchBlocked()) {
        const msg = '⚠️ ' + t('rail.switchBlocked');
        // guest.html: Statuszeile unter dem Beitrittsblock. host.html
        // hat kein #joinStatus (setStatus waere dort ein stiller
        // No-Op) -> dort ins System-Log, das beide Seiten haben.
        if (document.getElementById('joinStatus') && typeof setStatus === 'function') {
            setStatus(msg);
        } else if (typeof log === 'function') {
            log(msg);
        }
        return;
    }

    // Die GANZE Liste mitgeben (inkl. des eigenen Systems, damit das
    // Ziel einen Rueckweg hat) plus Name und Sprache.
    const payload = { v: 1, servers: [], name: '', lang: '' };
    payload.servers = serverList.map(function (x) {
        return { name: x.name, url: x.url };
    });
    if (!payload.servers.some(function (x) { return x.url === serverBaseUrl(); })) {
        payload.servers.push(serverSelfEntry());
    }
    try { payload.name = (localStorage.getItem('p2p_player_name') || '').trim(); } catch (e) {}
    try { payload.lang = localStorage.getItem('bgz_lang') || ''; } catch (e) {}

    const hash = SERVERS_HASH_KEY + '=' + encodeURIComponent(JSON.stringify(payload));
    location.href = n.url + '/' + serverTargetFile() + '#' + hash;
}

// ------------------------------------------------------------
// Beim Laden: Uebertragungs-Hash auswerten (Top-Level, s. Kopf).
// ------------------------------------------------------------
function serverTransferApply() {
    let h = location.hash || '';
    if (h.charAt(0) === '#') h = h.slice(1);
    if (h.indexOf(SERVERS_HASH_KEY + '=') !== 0) return false;

    const raw = h.slice(SERVERS_HASH_KEY.length + 1);
    // Hash IMMER raus - auch bei unlesbarem Inhalt. Sonst haengt er in
    // der Adressleiste und waere beim naechsten Laden wieder da.
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}

    let data = null;
    try { data = JSON.parse(decodeURIComponent(raw)); } catch (e) { data = null; }
    if (!data || typeof data !== 'object') return false;

    serverList = serverListLoad();
    serverMergeAdd(data.servers);
    serverEnsureSelf();          // der eigene Eintrag des Ziels fehlt noch
    serverListSave();

    const name = (typeof data.name === 'string') ? data.name.trim().slice(0, 20) : '';
    if (name) { try { localStorage.setItem('p2p_player_name', name); } catch (e) {} }

    const lang = (typeof data.lang === 'string') ? data.lang : '';
    if (SERVER_LANGS.indexOf(lang) >= 0) {
        try { localStorage.setItem('bgz_lang', lang); } catch (e) {}
    }
    return true;
}

// ------------------------------------------------------------
// Rail malen: die fremden Eintraege zwischen #railSelf und der
// Trennlinie einhaengen. #railSelf selbst ist statisches Markup
// und steht schon da - deshalb wird es hier NICHT erzeugt.
// ------------------------------------------------------------
function serverRender() {
    const nav = document.querySelector('.rail');
    const sep = nav ? nav.querySelector('.rail-sep') : null;
    if (!nav || !sep) return;

    // Alte dynamische Eintraege weg (idempotent)
    Array.prototype.slice.call(nav.querySelectorAll('.rail-item.server'))
        .forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); });

    const selfKey = serverKeyOf(serverBaseUrl());
    serverList.forEach(function (s) {
        if (serverKeyOf(s.url) === selfKey) return;   // "diese Seite" nicht doppelt

        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'rail-item server';
        item.title = (s.name || '') + ' — ' + s.url;
        item.setAttribute('aria-label', s.name || s.url);

        // Zuerst der Buchstabe: sofort da, kein leeres Kaeastchen, wenn
        // der Server kein clan.png liefert (oder gar nicht erreichbar ist).
        const letter = document.createElement('span');
        letter.className = 'rail-letter';
        letter.textContent = (s.name || s.url).replace(/^www\./, '')
            .charAt(0).toUpperCase();
        item.appendChild(letter);

        // Das Logo ersetzt den Buchstaben NUR bei Erfolg. Der img haengt
        // dabei nicht im DOM, bis es geladen ist - damit erscheint nie
        // ein kaputtes Bild und der Fallback bleibt stehen.
        // (Misch-Inhalts-Verbot: http://-Server von einer https://-Seite
        // aus -> Ladefehler -> Buchstabe bleibt.)
        const img = document.createElement('img');
        img.className = 'rail-logo';
        img.alt = '';
        img.addEventListener('load', function () {
            if (letter.parentNode === item) item.replaceChild(img, letter);
        }, { once: true });
        img.src = s.url + '/clan.png';   // erst NACH dem Listener setzen
        // WICHTIG: das img NICHT anhaengen, bevor es geladen ist - sonst
        // steht das kaputte Bild neben dem Buchstaben. Erst der load-
        // Handler tauscht es ein (abhaengige Bilder laden auch losgeloest).

        // Entfernen: eigener Knopf IM Eintrag. stopPropagation, damit
        // nicht versehentlich gewechselt wird.
        const x = document.createElement('span');
        x.className = 'rail-x';
        x.textContent = '\u00d7';
        x.title = t('rail.removeTitle');
        x.addEventListener('click', function (ev) {
            ev.stopPropagation();
            ev.preventDefault();
            serverRemove(s.url);
        });
        item.appendChild(x);

        item.addEventListener('click', function () { serverSwitch(s.url); });
        nav.insertBefore(item, sep);
    });
}

// ------------------------------------------------------------
// Eingabe-Panel hinter dem "+"
// ------------------------------------------------------------
function serverPopErr(msg) {
    const el = document.getElementById('serverErr');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
}

function serverPopShow(show) {
    const pop = document.getElementById('serverPop');
    if (!pop) return;
    if (!show) { pop.hidden = true; return; }

    pop.hidden = false;
    // Rechts neben der Rail, auf Hoehe des +-Buttons - und dabei im
    // Viewport bleiben (das Panel ist unten nicht beschriftet).
    const btn = document.getElementById('railAdd');
    let top = 60;
    if (btn) {
        const r = btn.getBoundingClientRect();
        top = r.top;
        const h = pop.offsetHeight;
        if (top + h > window.innerHeight - 12) {
            top = Math.max(12, window.innerHeight - h - 12);
        }
        if (top < 12) top = 12;
    }
    pop.style.top = top + 'px';

    const input = document.getElementById('serverUrl');
    serverPopErr('');
    if (input) { input.value = ''; input.focus(); }
}

function serverPopSubmit() {
    const input = document.getElementById('serverUrl');
    const res = serverAdd(input ? input.value : '');
    if (!res.ok) {
        serverPopErr(
            res.err === 'dupe' ? t('rail.addDupe') :
            res.err === 'full' ? t('rail.addFull') :
            t('rail.addInvalid')
        );
        if (input) { input.focus(); input.select(); }
        return;
    }
    serverRender();
    serverPopErr('');               // alten Fehlertext nicht stehen lassen
    serverPopShow(false);
}

// Eigenes System: das eigene clan.png statt des mitgelieferten
// img/logo.png. Erst nach dem Laden einsetzen - schlaegt das fehl
// (Datei fehlt, Server ohne clan.png), bleibt das alte Logo stehen.
function serverLoadSelfLogo(btn) {
    const old = btn ? btn.querySelector('img.rail-logo') : null;
    if (!old) return;
    const img = document.createElement('img');
    img.className = 'rail-logo';
    img.alt = old.alt;
    img.addEventListener('load', function () {
        if (old.parentNode === btn) btn.replaceChild(img, old);
    }, { once: true });
    img.src = serverBaseUrl() + '/clan.png';
}

// ------------------------------------------------------------
// Einmalige Verdrahtung - von main.js aufgerufen.
// ------------------------------------------------------------
function initServerRail(pageFile) {
    if (serverInitDone) return;
    serverInitDone = true;
    if (pageFile) serverPageFile = pageFile;

    serverList = serverListLoad();
    serverEnsureSelf();

    const self = document.getElementById('railSelf');
    if (self) {
        self.title = location.host || serverBaseUrl();
        serverLoadSelfLogo(self);
    }

    const add = document.getElementById('railAdd');
    const pop = document.getElementById('serverPop');
    if (add && pop) {
        add.addEventListener('click', function (ev) {
            ev.stopPropagation();
            serverPopShow(pop.hidden);      // umschalten
        });
    }

    const ok = document.getElementById('serverOk');
    if (ok) ok.addEventListener('click', serverPopSubmit);

    const cancel = document.getElementById('serverCancel');
    if (cancel) cancel.addEventListener('click', function () { serverPopShow(false); });

    const input = document.getElementById('serverUrl');
    if (input) {
        input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); serverPopSubmit(); }
        });
    }

    // Aussenklick und Escape schliessen das Panel.
    document.addEventListener('click', function (ev) {
        if (!pop || pop.hidden) return;
        if (pop.contains(ev.target)) return;
        if (add && add.contains(ev.target)) return;
        serverPopShow(false);
    });
    document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') serverPopShow(false);
    });

    serverRender();
}

// Top-Level: Uebertragungs-Hash auswerten. Muss hier passieren, bevor
// i18n.js die Sprache und sessions.js den Namen liest (s. Kopf).
serverTransferApply();
