// virtual-websocket.js
const NativeWebSocket = window.WebSocket; // Echtes WebSocket für Signaling sichern!
const GAME_WS_PATH = '/game'; // Nur Verbindungen zu diesem Pfad über WebRTC umleiten

// Registry für den Host-Server (damit deine Java-Spiellogik Nachrichten an Gäste senden kann)
window.VirtualServer = {
    onClientConnect: (guestId) => console.log('[VirtualServer] Spieler verbunden:', guestId),
    onClientMessage: (guestId, data) => console.log('[VirtualServer] Zug von', guestId, ':', data),
    onClientClose: (guestId) => console.log('[VirtualServer] Spieler getrennt:', guestId),
    
    // Methode, die dein Host-Spielserver aufruft, um einem Gast zu antworten:
    sendToClient: (guestId, data) => {
        const channel = window.hostGuestChannels?.get(guestId);
        if (channel && channel.readyState === 'open') {
            channel.send(JSON.stringify({ type: 'WS_MSG', payload: data }));
        }
    },
    // Broadcast an alle verbundenen Mitspieler:
    broadcast: (data) => {
        window.hostGuestChannels?.forEach((channel, guestId) => {
            window.VirtualServer.sendToClient(guestId, data);
        });
    }
};

// Browser-WebSocket überschreiben
class VirtualWebSocket {
    constructor(url, protocols) {
        // 1. Echter WebSocket (z. B. für unseren Signaling-Server) -> normal durchlassen
        if (!url.includes(GAME_WS_PATH)) {
            return new NativeWebSocket(url, protocols);
        }

        // 2. Virtueller WebSocket -> über WebRTC zum Host umleiten
        this.url = url;
        this.readyState = 0; // CONNECTING
        this.onopen = null;
        this.onmessage = null;
        this.onclose = null;
        this.onerror = null;

        // Global registrieren, damit webrtc-signaling.js ankommende Pakete hier einliefern kann
        window.activeGameSocket = this;

        // Prüft sowohl die globale let-Variable aus webrtc-bridge.js als auch window.dataChannel
		const activeChannel = window.dataChannel || (typeof dataChannel !== 'undefined' ? dataChannel : null);
		if (activeChannel && activeChannel.readyState === 'open') {
			window.dataChannel = activeChannel;
			setTimeout(() => this._triggerOpen(), 50);
		}
    }

    _triggerOpen() {
        if (this.readyState === 1) return;
        this.readyState = 1; // OPEN
        if (typeof this.onopen === 'function') {
            this.onopen(new Event('open'));
        }
        // Nachrichten, die ankamen BEVOR dieser Socket existierte, jetzt zustellen
        // (z.B. Lobby-Stand oder WELCOME direkt nach dem Kanal-Aufbau)
        const queue = window.pendingGameMessages;
        if (queue && queue.length) {
            window.pendingGameMessages = [];
            for (const payload of queue) {
                this._triggerMessage(payload);
            }
        }
    }

    _triggerMessage(payload) {
        if (typeof this.onmessage === 'function') {
            this.onmessage(new MessageEvent('message', { data: payload }));
        }
    }

    send(data) {
        if (this.readyState !== 1) {
            throw new Error('VirtualWebSocket ist nicht verbunden.');
        }

        // Sonderfall: Der Host spielt selbst mit (Loopback direkt im eigenen Browser!)
        if (window.isHost) {
            window.VirtualServer.onClientMessage('LOCAL_HOST', data);
            return;
        }

        // Normalfall (Mitspieler): Nachricht verpackt über WebRTC an den Host senden
        const activeChannel = window.dataChannel || (typeof dataChannel !== 'undefined' ? dataChannel : null);
		activeChannel.send(JSON.stringify({
			type: 'WS_MSG',
			payload: data
		}));
    }

    close() {
        this.readyState = 3; // CLOSED
        if (typeof this.onclose === 'function') {
            this.onclose(new CloseEvent('close'));
        }
    }
}

window.WebSocket = VirtualWebSocket;
