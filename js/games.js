// ============================================================
// games.js - games.html: vollstaendige Runden der getrackten
// Spieler als Startpunkt der Statistik-Seite.
//
// DATENWEG (rein clientseitig, KEIN SDK, KEIN Indexer):
//   Quellen (config.js stats.players + localStorage-Zusatz)
//     -> PDS je DID (plc.directory bzw. did:web-Doc)
//     -> GET /xrpc/com.atproto.repo.listRecords
//        collection=zone.boardgame.gameResult, Cursor-Pagination
//        (max. 3 Seiten a 100 - Deckel gegen Endlos-Auswertung)
//     -> nach rkey gruppieren (gleicher rkey = gleiche Runde,
//        s. atproto-store.js: rkey = matchId = <tisch>-<zeit>)
//     -> NUR vollstaendige Runden rendern:
//          >= 2 Reports pro rkey UND jede genannte
//          opponents[].did hat selbst einen Report mit diesem
//          rkey. Gegner OHNE did (nicht eingeloggt) sind erlaubt.
//        Unvollstaendige Runden werden NICHT angezeigt - nur als
//        Zahl unter der Tabelle ("N ausgeblendet"), damit
//        Test-/Lueck-Artefakte nie als Ergebnis durchrutschen.
//
// CACHE: localStorage 'bgz_games_cache'
//   {v:1, byDid:{<did>:{ts, records}}} - frisch = 10 Min.
//   Dadurch kostet ein Reload nichts; der Refresh-Knopf erzwingt
//   Neu-Laden (force). Zusatzspieler: 'bgz_games_extra'
//   [{did,label}] - rein lokal, kein Gate, keine Weitergabe.
//
// SICHERHEIT/REGELN:
//   - Nur textContent fuer alle Namen/Records (Projektregel,
//     wie chat.js) - kein innerHTML mit Netzwerkdaten.
//   - Kein Login, kein Gate: die Seite liest nur, was die PDS
//     ohnehin publiziert (bewusst, s. deployment.md §9).
//   - Keine CDN-/SDK-Abhaengigkeit, kein Re-Zip, kein GWT.
// REIHENFOLGE: NACH config.js, log.js, i18n.js (braucht t()).
// ============================================================
(function initGames() {
    'use strict';

    const RESULT_COLLECTION = 'zone.boardgame.gameResult';
    const CACHE_KEY = 'bgz_games_cache';   // {v, byDid:{did:{ts,records}}}
    const EXTRA_KEY = 'bgz_games_extra';   // [{did,label}]
    const CACHE_TTL_MS = 10 * 60 * 1000;   // 10 Minuten frisch
    const PAGE_LIMIT = 100;
    const MAX_PAGES = 3;                   // Deckel: 300 Records/Quelle
    const EXTRA_CAP = 8;                   // max. Zusatzspieler
    const DID_RE = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,90}$/;

    const statusMsg = document.getElementById('statusMsg');
    const updatedEl = document.getElementById('updated');
    const skippedEl = document.getElementById('skippedNote');
    const statCards = document.getElementById('statCards');
    const roundsWrap = document.getElementById('roundsWrap');
    const srcList = document.getElementById('srcList');
    const addInput = document.getElementById('addInput');
    const addBtn = document.getElementById('addBtn');
    const addMsg = document.getElementById('addMsg');
    const refreshBtn = document.getElementById('refreshBtn');
    const fGame = document.getElementById('fGame');
    const fTable = document.getElementById('fTable');
    const fFrom = document.getElementById('fFrom');
    const fTo = document.getElementById('fTo');
    const fReset = document.getElementById('fReset');
    const filterNote = document.getElementById('filterNote');
    const perGameBox = document.getElementById('perGameBox');
    const perGameWrap = document.getElementById('perGameWrap');
    const h2hBox = document.getElementById('h2hBox');
    const h2hWrap = document.getElementById('h2hWrap');

    // ---------------------------------------------------------
    // Kleine Helfer
    // ---------------------------------------------------------
    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;   // NUR textContent
        return n;
    }

    // Sprache fuer Datums-/Zahlenformate: html lang wird von
    // i18n.js gesetzt (Seite hat #langSelect).
    function lang() {
        return document.documentElement.lang || 'de';
    }

    function readJson(key, fallback) {
        try {
            const v = JSON.parse(localStorage.getItem(key));
            return (v == null) ? fallback : v;
        } catch (e) { return fallback; }
    }

    function writeJson(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); }
        catch (e) { /* voll/gesperrt - Seite laeuft ohne Cache weiter */ }
    }

    function fmtDay(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        try {
            return d.toLocaleDateString(lang(),
                { year: 'numeric', month: '2-digit', day: '2-digit' });
        } catch (e) { return d.toISOString().slice(0, 10); }
    }

    function fmtStamp(ms) {
        const d = new Date(ms);
        if (isNaN(d.getTime())) return '';
        try { return d.toLocaleString(lang()); }
        catch (e) { return d.toISOString(); }
    }

    function shortErr(e) {
        if (!e) return 'net';
        const m = String(e.message || e);
        return m.slice(0, 60);
    }

    // Lokales Datums-ISO (YYYY-MM-DD): playedAt ist UTC, die
    // Datums-Felder des Browsers aber lokal - sonst verschiebt sich
    // eine Mitternachts-Runde um einen Tag.
    function localDateISO(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return d.getFullYear() + '-' + m + '-' + day;
    }

    // Spieler-Identitaet ueber Runden hinweg: eigene DID, sonst der
    // Name (nicht eingeloggte Gegner haben keine DID).
    function idOf(p) {
        return p.did || ('n:' + String(p.name || '').toLowerCase());
    }

    // Spielschluessel: gameId (sha256 der genutzten ZIP) ist stabiler
    // als der freie gameName (ZIP-Dateiname, kollidierbar/aenderbar).
    function gameKey(r) {
        return r.gameId ? 'g:' + r.gameId
                        : 'n:' + String(r.gameName || '').toLowerCase();
    }

    // ---------------------------------------------------------
    // Quellen: config.js (fest) + localStorage (Eingabe)
    // ---------------------------------------------------------
    function configPlayers() {
        const s = (window.APP_CONFIG && window.APP_CONFIG.stats) || {};
        const arr = Array.isArray(s.players) ? s.players : [];
        return arr
            .filter((p) => p && DID_RE.test(String(p.did || '')))
            .map((p) => ({
                did: String(p.did),
                label: String(p.label || p.did),
                extra: false
            }));
    }

    function extraPlayers() {
        const arr = readJson(EXTRA_KEY, []);
        if (!Array.isArray(arr)) return [];
        return arr
            .filter((p) => p && DID_RE.test(String(p.did || '')))
            .map((p) => ({
                did: String(p.did),
                label: String(p.label || p.did),
                extra: true
            }));
    }

    function saveExtras(list) {
        writeJson(EXTRA_KEY, list.map((p) => ({ did: p.did, label: p.label })));
    }

    // Alle Quellen, nach DID eindeutig (config gewinnt).
    function allSources() {
        const out = [];
        const seen = new Set();
        configPlayers().concat(extraPlayers()).forEach((p) => {
            if (seen.has(p.did)) return;
            seen.add(p.did);
            out.push(p);
        });
        return out;
    }

    // ---------------------------------------------------------
    // Cache
    // ---------------------------------------------------------
    function readCache() {
        const c = readJson(CACHE_KEY, null);
        if (c && c.v === 1 && c.byDid && typeof c.byDid === 'object') return c;
        return { v: 1, byDid: {} };
    }

    // PLC-Docs schreiben den Typ teils "AtprotoPersonalDataServer"
    // (kleines p) - deshalb case-insensitiv vergleichen.
    function isPdsService(s) {
        return !!s && typeof s.serviceEndpoint === 'string' &&
            /^https?:\/\//.test(s.serviceEndpoint) &&
            String(s.type || '').toLowerCase() === 'atprotopersonaldataserver';
    }

    function pdsEndpointOf(doc) {
        const svcs = (doc && Array.isArray(doc.service)) ? doc.service : [];
        for (let i = 0; i < svcs.length; i++) {
            if (isPdsService(svcs[i])) {
                return svcs[i].serviceEndpoint.replace(/\/+$/, '');
            }
        }
        return '';
    }

    // ---------------------------------------------------------
    // DID -> PDS-Endpunkt (plc.directory / did:web)
    // ---------------------------------------------------------
    async function pdsFor(did) {
        if (did.indexOf('did:plc:') === 0) {
            const res = await fetch(
                'https://plc.directory/' + encodeURIComponent(did),
                { headers: { accept: 'application/json' } });
            if (!res.ok) throw new Error('plc-http' + res.status);
            const doc = await res.json();
            const endpoint = pdsEndpointOf(doc);
            if (endpoint) return endpoint;
            throw new Error('pds-missing');
        }
        if (did.indexOf('did:web:') === 0) {
            // did:web:host[:path...] -> https://host/[path/]did.json
            const rest = did.slice('did:web:'.length).split(':')
                .map((p) => decodeURIComponent(p)).filter(Boolean);
            if (!rest.length) throw new Error('did-web');
            const host = rest.shift();
            const path = rest.length ? '/' + rest.join('/') + '/did.json'
                                     : '/did.json';
            const res = await fetch('https://' + host + path,
                { headers: { accept: 'application/did+ld+json,application/json' } });
            if (!res.ok) throw new Error('did-web-http' + res.status);
            const doc = await res.json();
            const endpoint = pdsEndpointOf(doc);
            if (endpoint) return endpoint;
            throw new Error('pds-missing');
        }
        throw new Error('did-method');
    }

    // ---------------------------------------------------------
    // listRecords (oeffentlich, ohne Auth) mit Cursor-Limit
    // ---------------------------------------------------------
    async function fetchRecords(did) {
        const pds = await pdsFor(did);
        const out = [];
        let cursor = '';
        for (let page = 0; page < MAX_PAGES; page++) {
            let url = pds + '/xrpc/com.atproto.repo.listRecords' +
                '?repo=' + encodeURIComponent(did) +
                '&collection=' + RESULT_COLLECTION +
                '&limit=' + PAGE_LIMIT;
            if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
            const res = await fetch(url, { headers: { accept: 'application/json' } });
            if (!res.ok) throw new Error('http' + res.status);
            const data = await res.json();
            if (Array.isArray(data.records)) {
                for (let i = 0; i < data.records.length; i++) out.push(data.records[i]);
            }
            cursor = (typeof data.cursor === 'string') ? data.cursor : '';
            if (!cursor) break;
        }
        return out;
    }

    // Alle Quellen laden: frischer Cache zaehlt, sonst Netz,
    // bei Netzfehler greift ein alter Cache als Fallback.
    async function loadAll(srcs, force) {
        const cache = readCache();
        const now = Date.now();
        let ok = 0;
        let ts = 0;
        const errors = [];
        const results = await Promise.all(srcs.map(async (src) => {
            const hit = cache.byDid[src.did];
            const fresh = hit && Array.isArray(hit.records) &&
                (now - hit.ts) < CACHE_TTL_MS;
            if (!force && fresh) {
                ok++;
                ts = Math.max(ts, hit.ts || 0);
                return { src: src, records: hit.records };
            }
            try {
                const records = await fetchRecords(src.did);
                cache.byDid[src.did] = { ts: now, records: records };
                ok++;
                ts = Math.max(ts, now);
                return { src: src, records: records };
            } catch (e) {
                errors.push(shortErr(e));
                if (hit && Array.isArray(hit.records)) {
                    // alt ist besser als nichts
                    ts = Math.max(ts, hit.ts || 0);
                    return { src: src, records: hit.records, stale: true };
                }
                return { src: src, records: [] };
            }
        }));
        writeJson(CACHE_KEY, cache);
        return { results: results, ok: ok, total: srcs.length, ts: ts, errors: errors };
    }

    // ---------------------------------------------------------
    // Gruppieren + Vollstaendigkeit
    // ---------------------------------------------------------
    function authorDid(rec) {
        const uri = String((rec && rec.uri) || '');
        if (uri.indexOf('at://') !== 0) return '';
        return uri.slice(5).split('/')[0] || '';
    }

    function rkeyOf(rec) {
        const uri = String((rec && rec.uri) || '');
        const parts = uri.split('/');
        return parts.length > 3 ? parts[parts.length - 1] : '';
    }

    // Eine Runde (rkey) -> sortierte Platzierungen aller Spieler.
    function serializeRound(rkey, list) {
        const entries = new Map();    // Key -> Eintrag
        const nameIndex = new Map();  // name.toLowerCase() -> Key
        // Verschmelzen UEBER DEN NAMEN: der eine Report kann eine
        // Gegner-DID tragen, der andere (aelterer) Report nur den
        // Namen - sonst stunde dieselbe Person doppelt in der Zeile.
        function add(did, name, place, points) {
            if (!Number.isInteger(place) || place < 1) return;
            const nm = String(name || '').trim();
            const nk = nm.toLowerCase();
            const pts = (points == null || !Number.isFinite(Number(points)))
                ? null : Math.round(Number(points));

            let key = did ? 'd:' + did : (nk ? 'n:' + nk : '');
            let prev = key ? entries.get(key) : null;
            if (!prev && nk) {
                const alt = nameIndex.get(nk);
                if (alt && entries.has(alt)) {
                    const e = entries.get(alt);
                    // Nur bei fehlendem/gleichem DID verschmelzen -
                    // gleicher Name, andere DID = andere Person.
                    if (!e.did || !did || e.did === did) {
                        key = alt;
                        prev = e;
                    }
                }
            }
            if (prev) {
                if (!prev.did && did) prev.did = did;
                if (!prev.name && nm) prev.name = nm;
                if (prev.points == null && pts != null) prev.points = pts;
                return;
            }
            if (!key) return;
            const entry = { did: did || '', name: nm, place: place, points: pts };
            entries.set(key, entry);
            if (nk && !nameIndex.has(nk)) nameIndex.set(nk, key);
        }

        let playedAt = '';
        let gameName = '';
        let gameId = '';
        let roomCode = '';

        list.forEach((x) => {
            const v = x.value;
            const at = (typeof v.playedAt === 'string') ? v.playedAt : '';
            if (at && (!playedAt || at < playedAt)) playedAt = at;
            if (!gameName && typeof v.gameName === 'string' && v.gameName) {
                gameName = v.gameName;
            }
            if (!gameId && typeof v.gameId === 'string' && v.gameId) {
                gameId = v.gameId;
            }
            if (!roomCode && typeof v.roomCode === 'string' && v.roomCode) {
                roomCode = v.roomCode;
            }
            // eigener Eintrag: playerName ist der lokale Name beim
            // Spielen, Label die stabile Quellen-Beschriftung.
            add(x.did, v.playerName || x.label,
                Number.isInteger(v.place) ? v.place : null, v.points);

            const opps = Array.isArray(v.opponents) ? v.opponents : [];
            opps.forEach((o) => {
                if (!o || typeof o !== 'object') return;
                const odid = (typeof o.did === 'string' && DID_RE.test(o.did))
                    ? o.did : '';
                const name = (typeof o.name === 'string') ? o.name : '';
                if (!odid && !name) return;
                add(odid, name,
                    Number.isInteger(o.place) ? o.place : null, o.points);
            });
        });

        const players = Array.from(entries.values()).sort((a, b) => {
            if (a.place !== b.place) return a.place - b.place;
            return a.name.localeCompare(b.name, lang());
        });

        const m = /-(\d+)$/.exec(rkey);
        return {
            rkey: rkey,
            playedAt: playedAt,
            timeHint: m ? Number(m[1]) : 0,   // rkey endet mit epoch-ms
            gameName: gameName,
            gameId: gameId,
            roomCode: roomCode,
            players: players
        };
    }

    function buildRounds(results) {
        const byRkey = new Map();
        results.forEach((r) => {
            (r.records || []).forEach((rec) => {
                const did = authorDid(rec);
                const rkey = rkeyOf(rec);
                const value = rec && rec.value;
                if (!did || !rkey || !value || typeof value !== 'object') return;
                if (!byRkey.has(rkey)) byRkey.set(rkey, []);
                const list = byRkey.get(rkey);
                // ein Report pro DID und Runde (Dedupe)
                for (let i = 0; i < list.length; i++) {
                    if (list[i].did === did) return;
                }
                list.push({ did: did, value: value, label: r.src.label });
            });
        });

        const rounds = [];
        let skipped = 0;
        byRkey.forEach((list, rkey) => {
            // Regel 1: mindestens zwei Reports
            if (list.length < 2) { skipped++; return; }
            // Regel 2: jede genannte Gegner-DID hat selbst einen Report
            const authors = new Set(list.map((x) => x.did));
            let complete = true;
            for (let i = 0; i < list.length && complete; i++) {
                const opps = Array.isArray(list[i].value.opponents)
                    ? list[i].value.opponents : [];
                for (let j = 0; j < opps.length; j++) {
                    const odid = opps[j] && opps[j].did;
                    if (typeof odid === 'string' && odid && !authors.has(odid)) {
                        complete = false;
                        break;
                    }
                }
            }
            if (!complete) { skipped++; return; }
            rounds.push(serializeRound(rkey, list));
        });

        rounds.sort((a, b) => {
            const at = a.playedAt ? Date.parse(a.playedAt) : a.timeHint;
            const bt = b.playedAt ? Date.parse(b.playedAt) : b.timeHint;
            if (at !== bt) return (bt || 0) - (at || 0);
            return a.rkey < b.rkey ? 1 : -1;
        });

        return { rounds: rounds, skipped: skipped };
    }

    // ---------------------------------------------------------
    // Filter (Spiel / Tisch / Zeitraum) - wirkt auf ALLE
    // Auswertungen: Statistik-Karten, Tabelle, je Spiel, Duelle.
    // ---------------------------------------------------------
    let allRounds = [];      // alle vollstaendigen Runden (vom Load)
    let skippedCount = 0;    // global, nicht filterbar (Datenstand)
    const filter = { game: '', table: '', from: '', to: '' };

    function filterActive() {
        return !!(filter.game || filter.table || filter.from || filter.to);
    }

    function matchesFilter(r) {
        if (filter.game && gameKey(r) !== filter.game) return false;
        if (filter.table && r.roomCode !== filter.table) return false;
        if (filter.from || filter.to) {
            const d = localDateISO(r.playedAt);
            if (!d) return false;            // Zeitraum gesetzt, Datum fehlt
            if (filter.from && d < filter.from) return false;
            if (filter.to && d > filter.to) return false;
        }
        return true;
    }

    function fillSelect(sel, entries, current, allLabel) {
        sel.textContent = '';
        const all = document.createElement('option');
        all.value = '';
        all.textContent = allLabel;
        sel.appendChild(all);
        entries.forEach((e) => {
            const o = document.createElement('option');
            o.value = e.value;
            o.textContent = e.label;
            sel.appendChild(o);
        });
        sel.value = current;
        if (sel.value !== current) sel.value = '';   // Wert war nicht dabei
    }

    // Auswahloptionen aus ALLEN vollstaendigen Runden - der aktive
    // Filter schraenkt die Optionen NICHT ein (sonst klickt man sich
    // fest und kommt nicht mehr zurueck).
    function rebuildFilterOptions() {
        const games = new Map();
        const tables = new Map();
        allRounds.forEach((r) => {
            const k = gameKey(r);
            if (!games.has(k)) games.set(k, r.gameName || '–');
            if (r.roomCode && !tables.has(r.roomCode)) tables.set(r.roomCode, r.roomCode);
        });
        if (filter.game && !games.has(filter.game)) filter.game = '';
        if (filter.table && !tables.has(filter.table)) filter.table = '';

        fillSelect(fGame,
            Array.from(games.entries())
                .map((e) => ({ value: e[0], label: e[1] }))
                .sort((a, b) => a.label.localeCompare(b.label, lang())),
            filter.game, t('games.filterAll'));
        fillSelect(fTable,
            Array.from(tables.keys()).sort()
                .map((v) => ({ value: v, label: v })),
            filter.table, t('games.filterAll'));
    }

    function onFilterChange() {
        filter.game = fGame.value;
        filter.table = fTable.value;
        filter.from = fFrom.value;
        filter.to = fTo.value;
        renderAll();
    }

    // ---------------------------------------------------------
    // Rendern (alles textContent)
    // ---------------------------------------------------------
    function setStatus(kind, text) {
        statusMsg.className = 'msg' + (kind ? ' ' + kind : '');
        statusMsg.textContent = text || '';
    }

    function renderStats(rounds, srcs) {
        statCards.textContent = '';
        srcs.forEach((src) => {
            let n = 0;
            let wins = 0;
            let placeSum = 0;
            rounds.forEach((r) => {
                r.players.forEach((p) => {
                    if (p.did !== src.did) return;
                    n++;
                    if (p.place === 1) wins++;
                    placeSum += p.place;
                });
            });

            const card = el('div', 'stat-card');
            card.appendChild(el('div', 'stat-name', src.label));
            const rows = [
                [t('games.statRounds'), String(n)],
                [t('games.statWins'), String(wins)],
                [t('games.statAvg'), n ? (placeSum / n).toFixed(1) : '–']
            ];
            rows.forEach((row) => {
                const r = el('div', 'stat-row');
                r.appendChild(el('span', null, row[0]));
                r.appendChild(el('b', null, row[1]));
                card.appendChild(r);
            });
            statCards.appendChild(card);
        });
        if (!srcs.length) {
            statCards.appendChild(el('div', 'msg', t('games.noConfig')));
        }
    }

    function renderRounds(rounds, skipped) {
        roundsWrap.textContent = '';
        skippedEl.textContent = skipped > 0
            ? t('games.skipped', { n: String(skipped) }) : '';

        if (!rounds.length) {
            roundsWrap.appendChild(el('div', 'msg', t('games.empty')));
            return;
        }

        const table = el('table', 'rounds');
        const thead = el('thead');
        const htr = el('tr');
        [t('games.colDate'), t('games.colGame'), t('games.colTable'),
         t('games.colPlayers')].forEach((h) => htr.appendChild(el('th', null, h)));
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = el('tbody');
        rounds.forEach((r) => {
            const tr = el('tr');

            const tdDate = el('td', null, r.playedAt ? fmtDay(r.playedAt) : '–');
            tr.appendChild(tdDate);

            tr.appendChild(el('td', null, r.gameName || '–'));
            tr.appendChild(el('td', 'muted', r.roomCode || '–'));

            const tdPlayers = el('td');
            if (!r.players.length) {
                tdPlayers.appendChild(el('span', 'muted', '–'));
            }
            r.players.forEach((p) => {
                const line = el('span', 'pl');
                line.appendChild(el('span', 'pos', p.place + '.'));
                const label = p.name || (p.did ? p.did : '–');
                line.appendChild(document.createTextNode(label));
                if (p.points != null) {
                    line.appendChild(document.createTextNode(
                        ' (' + p.points + ' ' + t('games.pts') + ')'));
                }
                tdPlayers.appendChild(line);
            });
            tr.appendChild(tdPlayers);

            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        roundsWrap.appendChild(table);
    }

    function renderFilterNote(visible) {
        if (filterActive()) {
            filterNote.className = 'msg';
            filterNote.textContent = t('games.filterNote', {
                ok: String(visible.length),
                n: String(allRounds.length)
            });
        } else {
            filterNote.textContent = '';
        }
    }

    // Je Spiel: fuer jedes Spiel x Spieler -> Siege und Ø Platz.
    // Spieler-Spalten kommen aus den gefilterten Runden (alle, die
    // vorkommen - auch nicht getrackte Gegner).
    function renderPerGame(visible) {
        perGameWrap.textContent = '';
        if (!visible.length) { perGameBox.hidden = true; return; }
        perGameBox.hidden = false;

        const games = new Map();    // key -> {name, rounds:[]}
        const players = new Map();  // id -> {name, seen}
        visible.forEach((r) => {
            const k = gameKey(r);
            if (!games.has(k)) games.set(k, { name: r.gameName || '–', rounds: [] });
            games.get(k).rounds.push(r);
            r.players.forEach((p) => {
                const id = idOf(p);
                if (!players.has(id)) {
                    players.set(id, { name: p.name || p.did || '–', seen: 0 });
                }
                players.get(id).seen++;
            });
        });
        const playerList = Array.from(players.entries())
            .map((e) => ({ id: e[0], name: e[1].name, seen: e[1].seen }))
            .sort((a, b) => (b.seen - a.seen) ||
                a.name.localeCompare(b.name, lang()));

        const table = el('table', 'rounds');
        const thead = el('thead');
        const htr = el('tr');
        htr.appendChild(el('th', null, t('games.colGame')));
        htr.appendChild(el('th', null, t('games.statRounds')));
        playerList.forEach((p) => htr.appendChild(el('th', null, p.name)));
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = el('tbody');
        Array.from(games.values())
            .sort((a, b) => (b.rounds.length - a.rounds.length) ||
                a.name.localeCompare(b.name, lang()))
            .forEach((g) => {
                const tr = el('tr');
                tr.appendChild(el('td', null, g.name));
                tr.appendChild(el('td', 'muted', String(g.rounds.length)));
                playerList.forEach((pl) => {
                    let n = 0;
                    let wins = 0;
                    let sum = 0;
                    g.rounds.forEach((r) => r.players.forEach((p) => {
                        if (idOf(p) !== pl.id) return;
                        n++;
                        sum += p.place;
                        if (p.place === 1) wins++;
                    }));
                    tr.appendChild(el('td', null,
                        n ? (wins + ' · ' + (sum / n).toFixed(1)) : '–'));
                });
                tbody.appendChild(tr);
            });
        table.appendChild(tbody);
        perGameWrap.appendChild(table);
    }

    // Head-to-Head: jede Spielerpaarung einmal, Bilanz als
    // "Siege Spieler : Siege Gegner" (Reihenfolge wie die Spalten).
    function renderH2H(visible) {
        h2hWrap.textContent = '';
        const pairs = new Map();

        visible.forEach((r) => {
            const ps = r.players;
            for (let i = 0; i < ps.length; i++) {
                for (let j = i + 1; j < ps.length; j++) {
                    const ia = idOf(ps[i]);
                    const ib = idOf(ps[j]);
                    const swapped = ia > ib;
                    const aId = swapped ? ib : ia;
                    const bId = swapped ? ia : ib;
                    const key = aId + '|' + bId;
                    let p = pairs.get(key);
                    if (!p) {
                        const a = swapped ? ps[j] : ps[i];
                        const b = swapped ? ps[i] : ps[j];
                        p = {
                            aId: aId, bId: bId,
                            aName: a.name || a.did || '–',
                            bName: b.name || b.did || '–',
                            duels: 0, aWins: 0, bWins: 0
                        };
                        pairs.set(key, p);
                    }
                    p.duels++;
                    if (ps[i].place < ps[j].place) {
                        if (ia === aId) p.aWins++; else p.bWins++;
                    } else if (ps[j].place < ps[i].place) {
                        if (ib === bId) p.bWins++; else p.aWins++;
                    }
                    // gleichauf = Unentschieden, kein Sieg gezaehlt
                }
            }
        });

        if (!pairs.size) { h2hBox.hidden = true; return; }
        h2hBox.hidden = false;

        const rows = Array.from(pairs.values()).sort((a, b) =>
            (b.duels - a.duels) || a.aName.localeCompare(b.aName, lang()));

        const table = el('table', 'rounds');
        const thead = el('thead');
        const htr = el('tr');
        [t('games.colPlayers'), t('games.colOpp'),
         t('games.headH2H'), t('games.statWins')].forEach((h) => {
            htr.appendChild(el('th', null, h));
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = el('tbody');
        rows.forEach((p) => {
            const tr = el('tr');
            tr.appendChild(el('td', null, p.aName));
            tr.appendChild(el('td', 'muted', p.bName));
            tr.appendChild(el('td', null, String(p.duels)));
            tr.appendChild(el('td', null, p.aWins + ' : ' + p.bWins));
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        h2hWrap.appendChild(table);
    }

    // Alles neu zeichnen - Filter greift auf jede Auswertung zu.
    function renderAll() {
        const visible = allRounds.filter(matchesFilter);
        renderFilterNote(visible);
        renderStats(visible, allSources());

        if (!visible.length && allRounds.length) {
            // Daten da, aber nichts im Filter: Hinweis statt "leer"
            roundsWrap.textContent = '';
            skippedEl.textContent = t('games.skipped',
                { n: String(skippedCount) });
            roundsWrap.appendChild(el('div', 'msg',
                t('games.filterNote',
                    { ok: '0', n: String(allRounds.length) })));
        } else {
            renderRounds(visible, skippedCount);
        }

        renderPerGame(visible);
        renderH2H(visible);
    }

    function renderSources() {
        const srcs = allSources();
        srcList.textContent = '';
        srcs.forEach((src) => {
            const li = el('li', 'src-item');
            li.appendChild(el('span', null, src.label));
            if (src.label !== src.did) {
                li.appendChild(el('span', 'did', src.did));
            }
            if (src.extra) {
                const rm = el('button', null, '✕');
                rm.type = 'button';
                rm.title = t('games.remove');
                rm.setAttribute('aria-label',
                    t('games.remove') + ': ' + src.label);
                rm.addEventListener('click', () => {
                    saveExtras(extraPlayers().filter((p) => p.did !== src.did));
                    addMsg.textContent = '';
                    renderSources();
                    refresh(false);
                });
                li.appendChild(rm);
            }
            srcList.appendChild(li);
        });
        if (!srcs.length) {
            const li = el('li', 'src-item');
            li.appendChild(el('span', 'did', t('games.noConfig')));
            srcList.appendChild(li);
        }
    }

    // ---------------------------------------------------------
    // Handle/DID der Eingabe aufloesen (ohne SDK)
    // ---------------------------------------------------------
    async function resolveInput(raw) {
        const s = String(raw || '').trim().replace(/^@/, '');
        if (!s) throw new Error('bad');

        if (s.indexOf('did:') === 0) {
            if (!DID_RE.test(s)) throw new Error('bad');
            return { did: s, label: s };
        }

        // Handle: URLs/Wege/Pfade weg, klein schreiben
        const handle = s.replace(/^https?:\/\//i, '')
            .replace(/\/.*$/, '').toLowerCase();
        if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
                .test(handle)) {
            throw new Error('bad');
        }

        // 1) primär: https://<handle>/.well-known/atproto-did
        try {
            const res = await fetch('https://' + handle + '/.well-known/atproto-did',
                { redirect: 'follow' });
            if (res.ok) {
                const txt = (await res.text()).trim();
                if (DID_RE.test(txt)) return { did: txt, label: handle };
            }
        } catch (e) { /* CORS/weg -> DoH-Fallback */ }

        // 2) Fallback: DoH-TXT _atproto.<handle> (did=...)
        const a = (window.APP_CONFIG && window.APP_CONFIG.atproto) || {};
        const doh = a.dohEndpoint || 'https://cloudflare-dns.com/dns-query';
        try {
            const res = await fetch(doh + '?name=' +
                encodeURIComponent('_atproto.' + handle) + '&type=TXT',
                { headers: { accept: 'application/dns-json' } });
            const data = await res.json();
            const answers = Array.isArray(data.Answer) ? data.Answer : [];
            for (let i = 0; i < answers.length; i++) {
                const txt = String((answers[i] && answers[i].data) || '')
                    .replace(/"/g, '');
                if (txt.indexOf('did=') === 0) {
                    const did = txt.slice(4);
                    if (DID_RE.test(did)) return { did: did, label: handle };
                }
            }
        } catch (e) { /* beide Wege tot -> unten Fehler */ }

        const err = new Error('resolve');
        err.handle = handle;
        throw err;
    }

    async function addPlayer() {
        const raw = addInput.value;
        addMsg.className = 'msg';
        addMsg.textContent = '';
        if (!String(raw).trim()) return;

        let parsed;
        try {
            parsed = await resolveInput(raw);
        } catch (e) {
            addMsg.className = 'msg err';
            addMsg.textContent = (e && e.message === 'resolve')
                ? t('games.resolveFail', { handle: String(e.handle || raw) })
                : t('games.badInput');
            return;
        }

        const cur = allSources();
        if (cur.some((p) => p.did === parsed.did)) {
            addMsg.className = 'msg err';
            addMsg.textContent = t('games.dup', { label: parsed.label });
            return;
        }
        const extras = extraPlayers();
        if (extras.length >= EXTRA_CAP) {
            addMsg.className = 'msg err';
            addMsg.textContent = t('games.cap', { n: String(EXTRA_CAP) });
            return;
        }

        extras.push({ did: parsed.did, label: parsed.label });
        saveExtras(extras);
        addInput.value = '';
        addMsg.className = 'msg';
        addMsg.textContent = t('games.added', { label: parsed.label });
        renderSources();
        await refresh(false);   // neue Quelle hat noch keinen Cache
    }

    // ---------------------------------------------------------
    // Gesamt-Ablauf
    // ---------------------------------------------------------
    let busy = false;

    async function refresh(force) {
        if (busy) return;
        busy = true;
        refreshBtn.disabled = true;
        setStatus('', t('games.loading'));
        updatedEl.textContent = '';
        statCards.textContent = '';
        roundsWrap.textContent = '';

        try {
            const srcs = allSources();
            if (!srcs.length) {
                allRounds = [];
                skippedCount = 0;
                rebuildFilterOptions();
                renderAll();
                setStatus('err', t('games.noConfig'));
                return;
            }

            const loaded = await loadAll(srcs, force);
            const built = buildRounds(loaded.results);
            allRounds = built.rounds;
            skippedCount = built.skipped;
            rebuildFilterOptions();
            renderAll();

            if (loaded.ok === 0) {
                setStatus('err', t('games.error',
                    { err: loaded.errors[0] || 'net' }));
            } else if (loaded.ok < loaded.total) {
                setStatus('warn', t('games.partial',
                    { ok: String(loaded.ok), n: String(loaded.total) }));
            } else {
                setStatus('', '');
            }
            if (loaded.ts) {
                updatedEl.textContent = t('games.updated',
                    { zeit: fmtStamp(loaded.ts) });
            }
        } catch (e) {
            allRounds = [];
            skippedCount = 0;
            rebuildFilterOptions();
            renderAll();
            setStatus('err', t('games.error', { err: shortErr(e) }));
        } finally {
            busy = false;
            refreshBtn.disabled = false;
        }
    }

    // ---------------------------------------------------------
    // Verdrahtung
    // ---------------------------------------------------------
    refreshBtn.addEventListener('click', () => refresh(true));
    [fGame, fTable, fFrom, fTo].forEach((s) => {
        s.addEventListener('change', onFilterChange);
    });
    fReset.addEventListener('click', () => {
        filter.game = '';
        filter.table = '';
        filter.from = '';
        filter.to = '';
        fGame.value = '';
        fTable.value = '';
        fFrom.value = '';
        fTo.value = '';
        renderAll();
    });
    addBtn.addEventListener('click', () => { addPlayer(); });
    addInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            addPlayer();
        }
    });

    renderSources();
    refresh(false);
})();
