// ============================================================
// guest/surface.js - Die Spielbuehne fuer JS-Cartridges.
//
// #stage ist die EINE Buehne fuer alle Spiele: GWT haengt sein
// Canvas direkt an (RootPanel.get("stage")), JS-Cartridges
// bekommen hier ihren Container:
//
//   const surface = bgzSurface();   // <div class="game-surface">
//   surface.innerHTML = '...';      // Spiel-UI hinein
//
// Beim Aufruf wird die Buehne eingeblendet und Altbestand
// ENTFERNT (Experiment geprueft: nach resetGwtGameState laedt
// das GWT-Modul neu und baut einen frischen Widgetbaum - ein
// entferntes Alt-Canvas crasht clientInit NICHT; gwt-game.js
// raeumt seinerseits canvases/.game-surface vor dem Start auf).
//
// REGEL wie fullscreen.js/theme.css: #stage wird NIE per
// id/CSS-Selektor angesprochen - nur ueber getElementById in
// dieser Datei (Plattform-Code) bzw. den Wrapper #gameHost.
//
// DEKLARATIONEN NUR: Aufrufe kommen aus Cartridge-client.js
// (naechster Script-Lauf) - kein Top-Level-Zauber.
// ============================================================

function bgzSurface() {
    const stage = document.getElementById('stage');
    if (!stage) return null;

    // Altbestand weg: GWT-Canvas eines frueheren Spiels, Reste
    // einer JS-Cartridge, unsichtbare Reste. Entfernen ist
    // sicher (s. Kommentar oben); der naechste GWT-Start baut
    // ohnehin neu auf (gwt-game.js raeumt zusaetzlich auf).
    stage.replaceChildren();

    let surface = stage.querySelector('.game-surface');
    if (!surface) {
        surface = document.createElement('div');
        surface.className = 'game-surface';
        stage.appendChild(surface);

        // Sichtbarkeits-Signal fuer fullscreen.js: der Container
        // entsteht LEER und wird danach vom Cartridge gefuellt.
        // Der Stage-Observer laeuft mit subtree:false (GWT-DOM-
        // Updates duerfen ihn nicht triggern) - die Fuell-Aenderungen
        // bekommt dieser eigene Beobachter auf dem Container.
        if (typeof fsRefresh === 'function') {
            new MutationObserver(fsRefresh).observe(surface, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'hidden', 'class']
            });
        }
    }

    stage.style.display = ''; // Buehne ein (war beim Verlassen aus)
    return surface;
}

window.bgzSurface = bgzSurface;
