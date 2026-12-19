// ============================================================
// shared/gwt-loader.js - Das kompilierte GWT-Spiel-Modul (bswweb)
//
// Das Modul wird EINMAL pro Seite geladen und danach mehrfach genutzt:
//   Host:  serverStartGame / serverReceiveFromSocket / serverSendSocket
//   Gast:  clientInit / clientReceiveFromSocket
//
// Gemeinsamer Kern: Service-Worker-Kontrolle, Script-Injection,
// Warten auf das bswReady-Event, clientConfigure.
// Seitenspezifisch kommt als Option dazu:
//   nonGwtIsOk   - Gast: 404/heisser Ladefehler heisst "keine
//                  GWT-Cartridge" -> resolve(false). Host: Fehler
//                  ist ein Fehler -> reject.
//   afterLoaded  - Gast: vorgepuffte Byte-Arrays zustellen.
// ============================================================

// ------------------------------------------------------------
// Firefox (gecko) + GWT-Permutation "safari":
//
// Die Module in den Cartridge-ZIPs sind mit user.agent=safari
// gebaut. Die GWT-Bootstrap prueft beim Start SELBST, was der
// Browser sagt (im kompilierten Code):
//     ua = navigator.userAgent.toLowerCase();
//     'webkit' enthalten -> 'safari'   (Chrome/Safari/Edge)
//     'gecko'  enthalten -> 'gecko1_8' (Firefox)
// und wirft bei Abweichung:
//     UserAgentAssertionError: The compile time user.agent
//     value (safari) does not match the runtime user.agent
//     value (gecko1_8). Expect more errors.
// -> Das GWT-Spiel startet in Firefox NICHT.
//
// Abhilfe: VOR dem Laden des Moduls eine WebKit-UA setzen -
// dieselbe Technik wie node-host/shim.js fuer den Node-Betrieb.
// Gegriffen wird NUR, wenn die echte UA 'webkit' NICHT enthaelt
// (also Firefox); Chrome/Safari bleiben unberuehrt.
//
// Seiteneffekte: im kompilierten Modul wird navigator.userAgent
// genau zweimal gelesen - dieser Check und ein MSIE-Test (liefert
// auch mit echter Firefox-UA false). Die Plattform selbst liest
// nirgends die UA.
// ------------------------------------------------------------
let gwtUaChecked = false;
function ensureWebKitUserAgentForGwt() {
    if (gwtUaChecked) return;
    gwtUaChecked = true;
    try {
        const current = String(navigator.userAgent || '');
        if (current.toLowerCase().indexOf('webkit') !== -1) return; // passt schon

        const webkitUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
            'AppleWebKit/537.36 (KHTML, like Gecko) ' +
            'Chrome/131.0.0.0 Safari/537.36';
        const desc = { get: () => webkitUa, configurable: true };
        try {
            Object.defineProperty(navigator, 'userAgent', desc);
        } catch (e) {
            // Navigator nicht erweiterbar -> am Prototyp hngen
            if (typeof Navigator !== 'undefined') {
                Object.defineProperty(Navigator.prototype, 'userAgent', desc);
            }
        }
        console.log('🎭 [GWT] Firefox-UA -> WebKit-UA (Modul ist user.agent=safari)');
    } catch (e) {
        // Kein Eingriff moeglich: die GWT-Assertion meldet sich dann
        // laut in der Console, statt still zu scheitern.
    }
}

const GWT_ENTRY = '/game/bswweb/bswweb.nocache.js';
let gwtLoadPromise = null;

// /game/* laeuft NUR ueber den Service Worker, sonst 404 beim
// python-Http-Server. Erst sicherstellen, dass der SW kontrolliert.
async function ensureServiceWorkerControlled() {
    if (!('serviceWorker' in navigator)) return false;
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) return true;
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(!!navigator.serviceWorker.controller), 3000);
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            clearTimeout(timer);
            resolve(true);
        }, { once: true });
    });
}

/**
 * Laedt das GWT-Modul (einmalig) und wartet auf bswReady.
 * @param {object} [opts] { nonGwtIsOk: boolean, afterLoaded: function }
 * @returns {Promise<boolean>} true = GWT-Cartridge geladen,
 *                             false = normale JS-Cartridge (bswweb fehlt)
 */
function loadGwtModule(opts) {
    opts = opts || {};
    // Reihenfolge wichtig: UA-Korrektur VOR der Script-Injection,
    // sonst prueft die GWT-Bootstrap mit der echten Firefox-UA.
    ensureWebKitUserAgentForGwt();
    if (gwtLoadPromise) return gwtLoadPromise;

    gwtLoadPromise = (async () => {
        // Schon da? Beide Export-Schnittstellen stecken in derselben
        // kompilierten Datei, daher reicht "eine von beiden".
        if (typeof window.serverStartGame === 'function' ||
            typeof window.clientReceiveFromSocket === 'function') return true;

        const controlled = await ensureServiceWorkerControlled();
        if (!controlled) throw new Error('Service Worker kontrolliert die Seite nicht');

        const isGwt = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                cleanup();
                // Timeout = Ladefehler (NICHT "kein GWT"), damit der
                // Aufrufer einen Retry anstossen kann.
                reject(new Error('Timeout beim Laden des GWT-Moduls'));
            }, 30000);
            function onReady() { cleanup(); resolve(true); }
            function onScriptFail() {
                cleanup();
                if (opts.nonGwtIsOk) resolve(false); // Gast: 404 = normale JS-Cartridge
                else reject(new Error('GWT-Modul konnte nicht geladen werden: ' + GWT_ENTRY));
            }
            function cleanup() {
                clearTimeout(timer);
                window.removeEventListener('bswReady', onReady);
                s.removeEventListener('error', onScriptFail);
            }
            window.addEventListener('bswReady', onReady);
            const s = document.createElement('script');
            s.src = GWT_ENTRY;
            s.onerror = onScriptFail;
            document.head.appendChild(s);
        });

        if (!isGwt) return false;

        if (typeof window.clientConfigure === 'function') {
            // Ressourcen-Base: alles unter /game/bswweb/ aus der Host-ZIP
            window.clientConfigure(location.protocol, location.host + '/game/bswweb');
        }
        log(t('gwt.loaded'));

        if (typeof opts.afterLoaded === 'function') opts.afterLoaded();
        return true;
    })();

    gwtLoadPromise.catch((err) => {
        log('❌ ' + err.message);
        gwtLoadPromise = null; // naechster Versuch darf neu anlaufen
    });
    return gwtLoadPromise;
}
