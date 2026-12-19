// ============================================================
// guest/fullscreen.js - Vollbild-Schalter fuer den Spielbereich.
//   - #stage (Buehne fuer ALLE Cartridges: GWT-Canvas bzw.
//     .game-surface der JS-Cartridges) steckt im Wrapper
//     #gameHost (index.html). Der ⛶-Button schaltet DIESSEN
//     Wrapper: nativ via Element.requestFullscreen (Top-Layer ->
//     Kind-Button bleibt erreichbar) oder als CSS-Fallback
//     (.game-host.fs-active als fixed-Overlay, z.B. iOS-Safari).
//   - Der Button ist nur sichtbar, wenn ein Spiel laeuft
//     (MutationObserver auf #stage). Faellt das Spiel waehrend
//     des Vollbilds weg (Host hat geschlossen), wird automatisch
//     verlassen.
//   - DEKLARATIONEN NUR: Aufruf initFullscreenToggle() steht wie
//     ueblich in main.js (einzige Datei mit Top-Level-Ausfuehrung).
//
//   ACHTUNG wie theme.css: #stage wird NIE per id/CSS-Selektor
//   angesprochen - nur der Wrapper #gameHost (.game-host).
// ============================================================

let fsWanted = false;      // Nutzer will Vollbild (auch ohne natives Element)
let fsPrevNative = false;  // natives Vollbild im letzten Check aktiv?
let fsObserver = null;

// Ist ein Spiel sichtbar? GWT: sichtbares Canvas in #stage.
// JS-Cartridges: sichtbare Inhalte in .game-surface (versteckte
// Boxen zaehlen nicht - Hoehe 0). Beides sind Kinder von #stage.
function fsGameVisible() {
    const st = document.getElementById('stage');
    if (st && st.style.display !== 'none' && st.children.length &&
            st.getBoundingClientRect().height > 0) {
        return true;
    }
    return false;
}

function fsIsActive() {
    const host = document.getElementById('gameHost');
    return !!host && host.classList.contains('fs-active');
}

// Zustand anwenden: Klasse auf dem Wrapper, Body-Scrollsperre,
// Button-Beschriftung (i18n). Vom fullscreenchange-Event UND
// direkt aus fsExit() bei Fake-Fullscreen (dort gibt es kein Event).
function fsApplyState() {
    const native = !!(document.fullscreenElement || document.webkitFullscreenElement);
    // Esc/System hat das native Vollbild beendet -> Wunsch zuruecksetzen
    // (sonst wuerde fsWanted die Klasse wieder anlassen).
    if (fsPrevNative && !native) fsWanted = false;
    fsPrevNative = native;

    const active = fsWanted || native;
    const host = document.getElementById('gameHost');
    if (host) host.classList.toggle('fs-active', active);
    document.body.classList.toggle('bgz-fs-lock', active);
    fsUpdateButton(active);
}

function fsUpdateButton(active) {
    const btn = document.getElementById('fsToggle');
    if (!btn) return;
    btn.classList.toggle('on', !!active);
    const label = t(active ? 'fs.exit' : 'fs.enter');
    btn.title = label;
    btn.setAttribute('aria-label', label);
}

// Sichtbarkeit des Buttons pruefen; ist kein Spiel mehr da und
// Vollbild aktiv -> automatisch verlassen (sonst bliebe der Nutzer
// in einem leeren Overlay gefangen).
function fsRefresh() {
    const btn = document.getElementById('fsToggle');
    if (!btn) return;
    const visible = fsGameVisible();
    btn.hidden = !visible;
    // Beschriftung setzen, sobald der Button zum ersten Mal da ist
    // (fsUpdateButton laeuft sonst nur beim Vollbild-Wechsel).
    if (visible) fsUpdateButton(fsIsActive());
    if (!visible && fsIsActive()) fsExit();
}

function fsEnter() {
    const host = document.getElementById('gameHost');
    if (!host) return;
    fsWanted = true;
    host.classList.add('fs-active');
    document.body.classList.add('bgz-fs-lock');
    fsUpdateButton(true);
    const req = host.requestFullscreen || host.webkitRequestFullscreen;
    if (req) {
        try {
            const p = req.call(host);
            // Ablehnung (Berechtigung/Alter Browser) ist OK: die
            // Klasse bleibt und stellt das Fake-Fullscreen bereit.
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) { /* Fake-Fullscreen bleibt */ }
    }
}

function fsExit() {
    fsWanted = false;
    const full = document.fullscreenElement || document.webkitFullscreenElement;
    if (full) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) {
            try {
                const p = exit.call(document);
                if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch (e) { /* Klasse unten raeumt auf */ }
        }
    }
    // Ohne natives Vollbild ist das hier der einzige Aufruf; bei
    // nativem Vollbild korrigiert das folgende Event den Zustand.
    fsApplyState();
}

function fsToggle() {
    if (fsIsActive()) fsExit(); else fsEnter();
}

// Einmalige Verdrahtung: Klick, Vollbild-Events, Beobachter auf
// #stage (Spielstart/-ende kommen als DOM-Aenderungen).
function initFullscreenToggle() {
    const btn = document.getElementById('fsToggle');
    const host = document.getElementById('gameHost');
    const stage = document.getElementById('stage');
    if (!btn || !host || !stage || window.__bgzFsInit) return;
    window.__bgzFsInit = true;

    btn.addEventListener('click', fsToggle);
    document.addEventListener('fullscreenchange', fsApplyState);
    document.addEventListener('webkitfullscreenchange', fsApplyState);

    fsObserver = new MutationObserver(fsRefresh);
    // #stage: GWT haengt/entfernt das Canvas (childList),
    // JS-Cartridges legen .game-surface an (childList), join.js/
    // gwt-game.js toggelt display (style). subtree bewusst AUS -
    // GWT-Updates im Baum duerfen den Beobachter nicht triggern;
    // die .game-surface-Fuellungen beobachtet surface.js selbst
    // (eigener Observer am Container).
    fsObserver.observe(stage, {
        childList: true,
        attributes: true,
        attributeFilter: ['style', 'hidden']
    });

    fsRefresh();
}
