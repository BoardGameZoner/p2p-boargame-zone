// ============================================================
// node-host/shim.js - Browser-Miniaturen fuer den Node-Host.
//
// Installiert auf globalThis, BEVOR die Browser-Skripte geladen
// werden (log.js und i18n.js greifen beim Laden darauf zu):
//   window (= globalThis), document (Mini-DOM), location,
//   history, localStorage/sessionStorage, EventTarget-Mixin.
//
// NICHT hier: JSZip, RTCPeerConnection - die haengt game-host.js
// als Globals ein (kommen aus Paketen, nicht aus der Shim).
//
// Mini-DOM-Regel: getElementById liefert pro ID ein Stub-Element
// (nie null). Zwei IDs schreiben ihre Aenderungen in die Konsole,
// weil es keine UI gibt:
//   #log        -> innerHTML (System-Log von log())
//   #autoStatus -> textContent (AUTO-Statuszeile)
// ============================================================
'use strict';

const PRINT_CONSOLE = new Set(['log', 'autoStatus']);

function stripTags(s) {
    return String(s).replace(/<\/?div>/g, '');
}

function makeElement(tag, id) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        id: id || '',
        className: '',
        value: '',
        disabled: false,
        checked: false,
        title: '',
        alt: '',
        src: '',
        dataset: {},
        style: { cssText: '', display: '' },
        children: [],
        _html: '',
        _htmlAt: 0,
        _text: '',
        get innerHTML() {
            return this._html;
        },
        set innerHTML(v) {
            v = String(v);
            if (PRINT_CONSOLE.has(this.id)) {
                const delta = v.length >= this._htmlAt ? v.slice(this._htmlAt) : v;
                if (v.length < this._htmlAt) this._htmlAt = 0; // Reset ('')
                if (delta.trim()) console.log(stripTags(delta));
            }
            this._html = v;
            this._htmlAt = v.length;
        },
        get textContent() {
            return this._text;
        },
        set textContent(v) {
            v = String(v);
            if (PRINT_CONSOLE.has(this.id) && v !== this._text && v.trim()) console.log(v);
            this._text = v;
        },
        append(...nodes) {
            this.children.push(...nodes);
        },
        appendChild(node) {
            this.children.push(node);
            return node;
        },
        removeChild() {
            return null;
        },
        remove() {},
        addEventListener() {},
        removeEventListener() {},
        setAttribute(k, v) {
            this[k] = v;
        },
        getAttribute(k) {
            return this[k] === undefined ? null : this[k];
        },
        removeAttribute(k) {
            delete this[k];
        },
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        focus() {},
        click() {},
        scroll() {},
        getBoundingClientRect() {
            return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
        },
        get scrollHeight() {
            return 0;
        },
        get scrollTop() {
            return 0;
        },
        set scrollTop(v) {},
    };
}

// ---- Script-Injektion: <script src=...> aus der ZIP ausfuehren ----
// loadGwtModule (gwt-loader.js) haengt die GWT-Bootstrap per
// <script src="/game/bswweb/bswweb.nocache.js"> an document.head.
// Der Browser laedt die Datei ueber den Service Worker aus der Host-
// ZIP; hier holen wir sie aus dem virtualFileSystem (setzt
// webrtc-host-server.js als window.virtualFileSystem) und fuehren
// sie im SELBEN vm-Kontext aus wie alle anderen Browser-Skripte -
// dann landen die von der GWT-Logik gesetzten Globals
// (serverStartGame, ...) auf globalThis, wie in der Host-Seite.
function runInjectedScript(el) {
    const raw = String(el.src || '');
    const key = raw.startsWith('/') ? raw : '/' + raw;
    const vfs = globalThis.virtualFileSystem;
    const entry = vfs && typeof vfs.get === 'function' ? vfs.get(key) : null;
    if (!entry || !entry.buffer) {
        console.log(`[shim] Script nicht in der ZIP: ${key}`);
        if (typeof el.onerror === 'function') {
            try { el.onerror(new Error('404 ' + key)); } catch (e) { /* egal */ }
        }
        return;
    }
    const src = new TextDecoder().decode(entry.buffer);
    const doc = globalThis.document;
    doc.currentScript = el; // GWT-Bootstrap (hb) sucht sich selbst darueber
    try {
        require('vm').runInThisContext(src + `\n//# sourceURL=${key}`, { filename: key });
    } catch (err) {
        console.log(`[shim] Fehler in ${key}: ${err && err.stack ? err.stack : err}`);
        if (typeof el.onerror === 'function') {
            try { el.onerror(err); } catch (e) { /* egal */ }
        }
        return;
    } finally {
        doc.currentScript = null;
    }
    if (typeof el.onload === 'function') {
        setTimeout(() => { try { el.onload({ type: 'load' }); } catch (e) {} }, 0);
    }
}

function makeStorage() {
    const m = new Map();
    return {
        getItem(k) {
            const key = String(k);
            return m.has(key) ? m.get(key) : null;
        },
        setItem(k, v) {
            m.set(String(k), String(v));
        },
        removeItem(k) {
            m.delete(String(k));
        },
        clear() {
            m.clear();
        },
        key(i) {
            const keys = [...m.keys()];
            return i >= 0 && i < keys.length ? keys[i] : null;
        },
        get length() {
            return m.size;
        },
    };
}

function installShim() {
    const g = globalThis;
    if (g.__bgzShimInstalled) return;
    g.__bgzShimInstalled = true;

    // window = globalThis: Browser-Dateien haengen alles an window
    // (window.tables, window.isHost, ...), Zugriffe auf freie Namen
    // (tables, isHost) landen ueber den globalen Scope dieselben Stellen.
    g.window = g;

    // EventTarget-Mixin: window.dispatchEvent(new CustomEvent(...))
    // (webrtc-signaling.js: p2p-state-changed) und
    // window.addEventListener (host-main.js) brauchen echte Events.
    const et = new EventTarget();
    g.addEventListener = et.addEventListener.bind(et);
    g.removeEventListener = et.removeEventListener.bind(et);
    g.dispatchEvent = et.dispatchEvent.bind(et);

    // location: hostname 'localhost' laeutet in config.js die
    // Dev-Ableitung an -> ws://localhost:8080/signaling. Fuer
    // Remote-Betrieb setzen wir APP_CONFIG.signaling aus der Env
    // (siehe host-main.js).
    g.location = {
        protocol: 'http:',
        hostname: 'localhost',
        host: 'localhost:8000',
        href: 'http://localhost:8000/host.html',
        hash: '',
        search: '',
        reload() {},
        replace() {},
        assign() {},
    };
    g.history = {
        replaceState() {},
        pushState() {},
        forward() {},
        back() {},
    };

    // Speicher (i18n liest bgz_lang, auto-tables bgz_auto_* beim Start)
    g.localStorage = makeStorage();
    g.sessionStorage = makeStorage();

    // Mini-DOM
    const elements = new Map();
    g.document = {
        readyState: 'complete',
        getElementById(id) {
            const key = String(id);
            if (!elements.has(key)) elements.set(key, makeElement('div', key));
            return elements.get(key);
        },
        createElement(tag) {
            return makeElement(tag, '');
        },
        createTextNode(text) {
            const t = makeElement('#text', '');
            t.textContent = text;
            return t;
        },
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        addEventListener() {},
        removeEventListener() {},
        head: makeElement('head', ''),
        body: makeElement('body', ''),
        documentElement: makeElement('html', ''),
        // GWT-Bootstrap (hb) wuerde ohne document.currentScript per
        // document.write ein Marker-Script setzen - wir laufen mit
        // currentScript, fangen write trotzdem still ab.
        write(html) {
            console.log('[shim] document.write aufgefangen: ' +
                String(html).slice(0, 120));
        },
        writeln(html) {
            console.log('[shim] document.writeln aufgefangen: ' +
                String(html).slice(0, 120));
        },
    };

    // ---- Script-Injektion (loadGwtModule / gwt-loader.js) ----
    // Die GWT-Bootstrap wird per <script src=...> "geladen". Hier wird
    // sie stattdessen sofort aus der ZIP ausgefuehrt (runInjectedScript).
    const scriptRegistry = [];
    g.document.currentScript = null;
    g.document.createElement = function (tag) {
        const el = makeElement(tag, '');
        if (String(tag).toLowerCase() === 'script') el.__isScript = true;
        return el;
    };
    g.document.head.appendChild = function (el) {
        if (el && el.__isScript && el.src) {
            scriptRegistry.push(el);
            runInjectedScript(el);
            return el;
        }
        g.document.head.children.push(el);
        return el;
    };
    g.document.getElementsByTagName = function (tag) {
        if (String(tag).toLowerCase() === 'script') return scriptRegistry.slice();
        return [];
    };

    // gwt-loader fragt ZUERST nach Service-Worker-Kontrolle (/game/*
    // laeuft im Browser nur ueber den SW; im Node-Host kommt der Code
    // direkt aus der VFS) - wir beantworten die Frage mit "kontrolliert".
    const swStub = {
        ready: Promise.resolve({ scope: 'node-host' }),
        controller: { scope: 'node-host' }, // truthy = kontrolliert
        addEventListener() {},
        removeEventListener() {},
        register() { return Promise.resolve(null); },
    };

    // navigator: Die GWT-Module sind mit user.agent=safari kompiliert
    // ($getRuntimeValue bzw. ys() pruefen ua.indexOf('webkit') und
    // werfen sonst die UserAgentAssertionError - sichtbar als
    // uncaughtException beim Spielstart). Node's navigator fuehrt
    // userAgent als Prototype-Getter, Object.assign() kopiert nur
    // eigene Eigenschaften - daher die WebKit- UA explizit setzen.
    const nav = Object.assign({}, g.navigator || {}, {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
            'AppleWebKit/537.36 (KHTML, like Gecko) ' +
            'Chrome/120.0.0.0 Safari/537.36',
        serviceWorker: swStub,
    });
    try {
        Object.defineProperty(g, 'navigator', {
            value: nav,
            configurable: true, writable: true,
        });
    } catch (e) {
        try { g.navigator = nav; } catch (e2) { /* egal */ }
    }

    // Falls eine Cartridge doch mal eine UI-Einladung antippt:
    // stille No-Ops statt ReferenceError.
    g.alert = () => {};
    g.confirm = () => false;
    g.prompt = () => null;
    g.print = () => {};
}

module.exports = installShim;
