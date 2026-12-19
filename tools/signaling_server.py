import asyncio
import json
import os
import random
import re
import sys
import time
import uuid
import websockets
from collections import deque

# Alle Tische: room_code -> {"host": websocket, "guests": {token: websocket | None}}
#   None = Gast ist weg, der Sitzplatz bleibt aber noch reserviert (wartet auf RESUME)
rooms = {}
# Sitzungen: playerToken -> room_code (ermoeglicht RESUME nach einem Reload)
sessions = {}
# Laufende Timeout-Tasks: playerToken -> asyncio.Task
seat_timers = {}
# Alle aktiven Verbindungen (Hosts + Gaeste) - fuer die Push-Raumliste
connections = set()

# --- Chat (3 Ebenen: global / Tisch / privat) ---
# Alles fluechtig - lebt und stirbt mit dem Server (wie die Raeume).
CHAT_GLOBAL_MAX = 100      # Historie global
CHAT_ROOM_MAX = 50         # Historie pro Tisch (wird beim Schliessen geleert)
CHAT_DM_MAX = 100          # Historie pro Paar
CHAT_RATE_LIMIT = 5        # Hoechstens ...
CHAT_RATE_WINDOW = 10.0    # ... 5 Nachrichten pro 10 Sekunden pro Verbindung
CHAT_MAX_LEN = 300         # Zeichen pro Nachricht

chat_global = deque(maxlen=CHAT_GLOBAL_MAX)
chat_rooms = {}    # roomCode -> deque(maxlen=CHAT_ROOM_MAX)
chat_dms = {}      # Paar-Schluessel -> deque(maxlen=CHAT_DM_MAX)
peers = {}         # peerId -> {"ws": websocket, "name": str} (fuer Praenz + DMs)

# Wie lange ein Sitzplatz nach Disconnect reserviert bleibt (Sekunden)
SEAT_TIMEOUT = int(os.environ.get("SEAT_TIMEOUT", "300"))

# Bind-Adresse und Port. Defaults unveraendert (0.0.0.0:8080), damit
# der lokale Ablauf wie bisher funktioniert. Fuer den Server-Betrieb
# hinter nginx auf 127.0.0.1 binden, damit 8080 NICHT oeffentlich
# erreichbar ist:
#     Environment=SIGNALING_BIND=127.0.0.1
# Alternativ als Argument:  python tools/signaling_server.py 9090
SIGNALING_BIND = os.environ.get("SIGNALING_BIND", "0.0.0.0")
SIGNALING_PORT = int(os.environ.get(
    "SIGNALING_PORT",
    sys.argv[1] if len(sys.argv) > 1 else "8080"
))

def generate_room_code():
    chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    while True:
        code = "".join(random.choices(chars, k=4))
        if code not in rooms:
            return code

# --- L1-Zertifizierung ---
# Zertifikate liegen als certs/<zipHash>.json im Web-Root (wird von
# certify.js erzeugt). Der Server prueft NUR die Dateiexistenz fuer
# das Flag "certified" in der Raumliste - die eigentliche Inhalts-
# pruefung (sha256 je Datei gegen die Signatur) macht der Service
# Worker im Browser des Gastes.
# tools/ liegt unter dem Projekt-Root, die certs/ eine Ebene hoeher.
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CERT_DIR = os.path.join(ROOT, "certs")
ZIP_HASH_RE = re.compile(r"^[0-9a-f]{64}$")

def normalize_zip_hash(value):
    """Zip-Hash aus einer Host-Nachricht: 64er-hex oder leer."""
    h = str(value or "")
    return h if ZIP_HASH_RE.match(h) else ""

def is_certified(zip_hash):
    """TRUE, wenn die Instanz ein Zertifikat fuer diesen Hash besitzt."""
    return bool(zip_hash) and os.path.isfile(os.path.join(CERT_DIR, zip_hash + ".json"))

# --- Lokalisierung (info.json der ZIP, s. docs/cartridge-api.md) ---
# Ein Host kann pro Raum lokalisierte Namen/Icons pro Sprache-/
# Laendercode mitschicken; die Gaeste (Galerie/Tischliste/Lobby)
# waehlen ihre eigene Sprache daraus. Alte Hosts senden die Felder
# nicht (-> None), alte Gaeste ignorieren sie - beidseitig kompatibel.
# Harte Caps: die ROOM_LIST wird bei jeder Aenderung an ALLE Gaeste
# gebroadcastet, ihr Wachstum muss also begrenzt bleiben.
LANG_KEY_RE = re.compile(r"^[a-z]{2}(-[A-Za-z]{2})?$")
LOCAL_NAME_MAX = 8          # Namen pro Raum
LOCAL_NAME_LEN = 100        # Zeichen je Anzeigename
LOCAL_ICON_MAX = 4          # lokalisierte Icons pro Raum
LOCAL_ICON_LEN = 16000      # Zeichen je Data-URL (128px-JPEG ~3-10KB)

def clean_local_names(value):
    """{code: Anzeigename} mit Caps - sonstige Eintraege werden verworfen."""
    if not isinstance(value, dict):
        return None
    out = {}
    for k, v in value.items():
        if len(out) >= LOCAL_NAME_MAX:
            break
        if not isinstance(k, str) or not LANG_KEY_RE.match(k):
            continue
        if not isinstance(v, str) or not v.strip():
            continue
        out[k] = v.strip()[:LOCAL_NAME_LEN]
    return out or None

def clean_local_icons(value):
    """{code: Data-URL} - nur image/-Data-URLs bis LOCAL_ICON_LEN Zeichen."""
    if not isinstance(value, dict):
        return None
    out = {}
    for k, v in value.items():
        if len(out) >= LOCAL_ICON_MAX:
            break
        if not isinstance(k, str) or not LANG_KEY_RE.match(k):
            continue
        if not isinstance(v, str) or not v.startswith("data:image/"):
            continue
        if len(v) > LOCAL_ICON_LEN:
            continue
        out[k] = v
    return out or None

# AT-Proto-DID wie did:plc:... oder did:web:... (Zeichensatz + Laenge
# so, dass das Ergebnis unter dem Lexicon-Cap von 100 Zeichen bleibt)
DID_RE = re.compile(r"^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,90}$")

def clean_did(raw):
    """DID aus einer UNTRUSTED GAST-Meldung - Format pruefen, sonst ''.

    Der Gast behauptet seine eigene DID selbst (wie den Namen); nur die
    Formatpruefung verhindert Kram in den LOBBY-Payload und spaeter in
    den Ergebnis-Records der anderen Spieler.
    """
    did = str(raw or "").strip()
    return did if DID_RE.match(did) else ""

async def send_json(websocket, payload):
    try:
        await websocket.send(json.dumps(payload))
    except websockets.exceptions.ConnectionClosed:
        pass

def build_room_list():
    """Uebersicht aller offenen Tische (fuer die Karten-Lobby in guest.html)."""
    return {
        "type": "ROOM_LIST",
        "rooms": [
            {
                "roomCode": code,
                "name": room.get("info", {}).get("name", ""),
                "icon": room.get("info", {}).get("icon", ""),
                "players": len(room["guests"]),
                "started": bool(room.get("started")),
                # L1: Hash der angebotenen ZIP + ob die Instanz dafuer ein
                # Zertifikat besitzt (Badge in Galerie/Tischliste).
                "zipHash": room.get("info", {}).get("zipHash", ""),
                "certified": is_certified(room.get("info", {}).get("zipHash", "")),
                # Lokalisierung (info.json der ZIP): None -> {} bei alten Hosts
                "names": room.get("info", {}).get("names") or {},
                "icons": room.get("info", {}).get("icons") or {},
            }
            for code, room in rooms.items()
        ],
    }

async def broadcast_room_list():
    """Neue Raumliste an ALLE verbundenen Seiten senden (Push, kein Polling)."""
    payload = json.dumps(build_room_list())
    for ws in list(connections):
        try:
            await ws.send(payload)
        except websockets.exceptions.ConnectionClosed:
            connections.discard(ws)

# ------------------------------------------------------------
# Chat-Helfer
# ------------------------------------------------------------
def presence_list():
    """Praenz-Liste fuer die DM-Kontaktliste. Doppelte Namen (z.B. mehrere
    unbenannte "Player") bekommen eine Kurz-ID als Suffix, sonst waeren
    Kontakte ununterscheidbar. Rohe Namen in peers bleiben unveraendert
    (DM-Verlaufsschluessel haeangt daran)."""
    raw = [{"peerId": pid, "name": entry["name"]}
           for pid, entry in peers.items()]
    counts = {}
    for u in raw:
        counts[u["name"]] = counts.get(u["name"], 0) + 1
    for u in raw:
        if counts[u["name"]] > 1:
            u["name"] = f'{u["name"]} #{u["peerId"][:4]}'
    return raw

async def broadcast_all(obj):
    """JSON an ALLE offenen Verbindungen (Global-Chat, Praenz)."""
    payload = json.dumps(obj)
    for ws in list(connections):
        try:
            await ws.send(payload)
        except websockets.exceptions.ConnectionClosed:
            connections.discard(ws)

async def broadcast_presence():
    await broadcast_all({"type": "PRESENCE", "users": presence_list()})

def chat_rate_allow(stamps):
    """Token-Bucket pro Verbindung: CHAT_RATE_LIMIT Nachrichten pro Fenster."""
    now = time.time()
    while stamps and now - stamps[0] > CHAT_RATE_WINDOW:
        stamps.popleft()
    if len(stamps) >= CHAT_RATE_LIMIT:
        return False
    stamps.append(now)
    return True

def chat_entry(name, peer_id, text):
    # Wie presence_list(): doppelte Namen (z.B. mehrere unbenannte "Player")
    # bekommen die Kurz-ID als Suffix, sonst sind Absender im Chat
    # ununterscheidbar. Rohe Namen in peers bleiben unveraendert.
    disp = name or "Spieler"
    if peer_id and sum(1 for p in peers.values() if p["name"] == name) > 1:
        disp = f"{disp} #{peer_id[:4]}"
    return {"from": disp, "peerId": peer_id or "",
            "text": text, "ts": int(time.time())}

def chat_pair_key(name_a, name_b):
    """Verlaufsschluessel eines DM-Paares (namensbasiert - haelt Reloads
    aus, bis es echte Konten gibt; Ausgabe-Adressierung laeuft trotzdem
    ueber die peerId)."""
    return "|".join(sorted([name_a.strip().lower(), name_b.strip().lower()]))

def cancel_seat_timer(token):
    task = seat_timers.pop(token, None)
    if task:
        task.cancel()

async def expire_seat(token, code):
    """Timeout abgelaufen: Sitzplatz endgueltig freigeben und den Host informieren."""
    try:
        await asyncio.sleep(SEAT_TIMEOUT)
    except asyncio.CancelledError:
        return  # inzwischen wieder verbunden oder Tisch geschlossen
    seat_timers.pop(token, None)

    room = rooms.get(code)
    if room is None or token not in room["guests"]:
        return
    if room["guests"][token] is not None:
        return  # inzwischen wieder verbunden

    del room["guests"][token]
    sessions.pop(token, None)
    await send_json(room["host"], {
        "type": "GUEST_LEFT",
        "guestId": token,
        "roomCode": code
    })
    print(f"Sitzplatz {token} an Tisch {code} nach {SEAT_TIMEOUT}s freigegeben")
    await broadcast_room_list()

def start_seat_timer(token, code):
    cancel_seat_timer(token)
    seat_timers[token] = asyncio.create_task(expire_seat(token, code))

async def close_room(code, reason="HOST_DISCONNECT"):
    """Einen Tisch schliessen: Sessions/Timer aufraeumen und Gaeste informieren."""
    room = rooms.pop(code, None)
    if not room:
        return
    for token in list(room["guests"].keys()):
        sessions.pop(token, None)
        cancel_seat_timer(token)
    for guest_ws in room["guests"].values():
        if guest_ws is not None:
            await send_json(guest_ws, {
                "type": "ROOM_CLOSED",
                "roomCode": code,
                "reason": reason
            })
    chat_rooms.pop(code, None)  # Tisch-Chat lebt nur so lange wie der Tisch
    print(f"Tisch {code} geschlossen ({reason})")
    await broadcast_room_list()

async def handler(websocket):
    my_rooms = set()   # Raeume, die diese Verbindung als HOST erzeugt hat
    joined_room = None # Raum, dem diese Verbindung als GAST beigetreten ist
    guest_id = None    # playerToken dieser Verbindung (stabil ueber Reloads)
    # Chat-Zustand dieser Verbindung
    peer_id = None        # Kurz-ID fuer DM-Adressierung (einmalig pro Socket)
    chat_name = ""        # Anzeigename (kommt mit CHAT_HELLO)
    chat_stamps = deque() # Zeitstempel fuer das Rate-Limit-Fenster

    try:
        connections.add(websocket)
        # Chat: Global-Historie sofort mitschicken (Praenz folgt mit CHAT_HELLO)
        await send_json(websocket, {
            "type": "CHAT_HISTORY", "scope": "global",
            "messages": list(chat_global)
        })
        async for message in websocket:
            msg = json.loads(message)
            msg_type = msg.get("type")

            if msg_type == "CREATE_ROOM":
                # Ein Host kann beliebig viele Tische hintereinander oeffnen
                code = generate_room_code()
                rooms[code] = {
                    "host": websocket, "guests": {}, "started": False,
                    "info": {"name": "", "icon": "", "zipHash": ""},  # Name/Icon/ZIP-Hash (fuer guest.html)
                }
                my_rooms.add(code)
                await send_json(websocket, {"type": "ROOM_CREATED", "roomCode": code})
                print(f"Tisch erstellt: {code} ({len(my_rooms)} Tische dieses Hosts)")
                await broadcast_room_list()

            elif msg_type == "ROOM_INFO":
                # HOST meldet Spielname + Icon (Base64-DataURL) + ZIP-Hash
                # (fuer Karten-Anzeige und Zertifikats-Badge) sowie optional
                # lokalisierte Namen/Icons aus der info.json der ZIP
                code = (msg.get("roomCode") or "").upper()
                if code in my_rooms and code in rooms:
                    rooms[code]["info"] = {
                        "name": str(msg.get("name") or "")[:100],
                        "icon": str(msg.get("icon") or ""),
                        "zipHash": normalize_zip_hash(msg.get("zipHash")),
                        "names": clean_local_names(msg.get("names")),
                        "icons": clean_local_icons(msg.get("icons")),
                    }
                    await broadcast_room_list()

            elif msg_type == "LIST_ROOMS":
                # Jede Seite kann die Uebersicht aller Tische anfordern
                await send_json(websocket, build_room_list())

            # ---------------- Chat (global / Tisch / privat) ----------------
            elif msg_type == "CHAT_HELLO":
                # Verbindung stellt sich mit Anzeigename vor -> Praenz-Liste
                chat_name = str(msg.get("name") or "").strip()[:24] or "Spieler"
                if peer_id is None:
                    peer_id = uuid.uuid4().hex[:8]
                    peers[peer_id] = {"ws": websocket, "name": chat_name}
                else:
                    peers[peer_id]["name"] = chat_name
                await send_json(websocket, {
                    "type": "PRESENCE", "self": peer_id, "users": presence_list()
                })
                await broadcast_presence()

            elif msg_type == "CHAT_GLOBAL":
                text = str(msg.get("text") or "").strip()[:CHAT_MAX_LEN]
                if not text:
                    continue
                if not chat_rate_allow(chat_stamps):
                    await send_json(websocket, {
                        "type": "CHAT_NOTICE", "code": "RATE_LIMITED"
                    })
                    continue
                entry = chat_entry(chat_name, peer_id, text)
                chat_global.append(entry)
                await broadcast_all({"type": "CHAT_MSG", "scope": "global", **entry})

            elif msg_type == "CHAT_ROOM":
                # Nur Tischmitglieder (Host des Tischs ODER beigetretener Gast)
                code = (msg.get("roomCode") or "").upper()
                text = str(msg.get("text") or "").strip()[:CHAT_MAX_LEN]
                room = rooms.get(code)
                if room is None or not (code in my_rooms or joined_room == code):
                    await send_json(websocket, {
                        "type": "CHAT_NOTICE", "code": "NOT_IN_ROOM"
                    })
                    continue
                if not text:
                    continue
                if not chat_rate_allow(chat_stamps):
                    await send_json(websocket, {
                        "type": "CHAT_NOTICE", "code": "RATE_LIMITED"
                    })
                    continue
                entry = chat_entry(chat_name, peer_id, text)
                chat_rooms.setdefault(code, deque(maxlen=CHAT_ROOM_MAX)).append(entry)
                chat_msg = {"type": "CHAT_MSG", "scope": "room",
                            "roomCode": code, **entry}
                # an den Host + alle Gaeste dieses Tischs (None = weg)
                targets = [room["host"]] + \
                    [g for g in room["guests"].values() if g is not None]
                for target in targets:
                    await send_json(target, chat_msg)

            elif msg_type == "CHAT_DM":
                # Privatnachricht: Adressierung ueber die server-vergebene
                # peerId (Praenz-Liste), Verlauf am Namens-Paar (siehe oben)
                to = str(msg.get("to") or "")
                text = str(msg.get("text") or "").strip()[:CHAT_MAX_LEN]
                if not text:
                    continue
                if not chat_rate_allow(chat_stamps):
                    await send_json(websocket, {
                        "type": "CHAT_NOTICE", "code": "RATE_LIMITED"
                    })
                    continue
                target = peers.get(to)
                if target is None or to == peer_id:
                    await send_json(websocket, {
                        "type": "CHAT_NOTICE", "code": "UNKNOWN_PEER"
                    })
                    continue
                entry = chat_entry(chat_name, peer_id, text)
                entry["to"] = to
                key = chat_pair_key(chat_name, target["name"])
                chat_dms.setdefault(key, deque(maxlen=CHAT_DM_MAX)).append(entry)
                chat_msg = {"type": "CHAT_MSG", "scope": "dm", **entry}
                await send_json(target["ws"], chat_msg)
                if target["ws"] is not websocket:  # Echo an den Sender
                    await send_json(websocket, chat_msg)

            elif msg_type == "CHAT_HISTORY_REQ":
                # Historie nachladen: Raum beim Oeffnen des Tisch-Tabs,
                # DM beim Oeffnen einer Unterhaltung (Global kam bei Connect)
                scope = msg.get("scope")
                if scope == "room":
                    code = (msg.get("roomCode") or "").upper()
                    room = rooms.get(code)
                    if room is None or not (code in my_rooms or joined_room == code):
                        continue
                    await send_json(websocket, {
                        "type": "CHAT_HISTORY", "scope": "room", "roomCode": code,
                        "messages": list(chat_rooms.get(code, ()))
                    })
                elif scope == "dm":
                    other = str(msg.get("peer") or "")
                    other_name = peers.get(other, {}).get("name")
                    if not other_name or not chat_name:
                        await send_json(websocket, {
                            "type": "CHAT_HISTORY", "scope": "dm",
                            "peer": other, "messages": []
                        })
                        continue
                    key = chat_pair_key(chat_name, other_name)
                    await send_json(websocket, {
                        "type": "CHAT_HISTORY", "scope": "dm", "peer": other,
                        "messages": list(chat_dms.get(key, ()))
                    })
                else:
                    await send_json(websocket, {
                        "type": "CHAT_HISTORY", "scope": "global",
                        "messages": list(chat_global)
                    })

            elif msg_type == "CLOSE_ROOM":
                code = (msg.get("roomCode") or "").upper()
                if code in my_rooms:
                    my_rooms.discard(code)
                    await close_room(code, "HOST_CLOSED")

            elif msg_type == "START_GAME":
                # HOST markiert den Tisch als gestartet -> Beitritt wird ab jetzt abgelehnt
                code = (msg.get("roomCode") or "").upper()
                if code in my_rooms and code in rooms:
                    rooms[code]["started"] = True
                    print(f"Tisch {code}: Spiel gestartet - Beitritt gesperrt")
                    await broadcast_room_list()

            elif msg_type == "END_GAME":
                # HOST: Spiel ist beendet -> wieder frei betretbar (zurueck in die Lobby)
                code = (msg.get("roomCode") or "").upper()
                if code in my_rooms and code in rooms:
                    rooms[code]["started"] = False
                    print(f"Tisch {code}: Spiel beendet - Beitritt wieder frei")
                    await broadcast_room_list()

            elif msg_type == "GUEST_REMOVE":
                # HOST entfernt einen Spieler aus seinem Tisch.
                # Auch waehrend des Spiels erlaubt: Der Host ist die Autoritaet
                # (Fall: Erstbeitritt ist in der Race mit START_GAME gekommen und
                # muss noch raus; der normale Lobby-Leave ist hostseitig gesperrt).
                code = (msg.get("roomCode") or "").upper()
                target = msg.get("guestId")
                if code in my_rooms and code in rooms:
                    room = rooms[code]
                    if target in room["guests"]:
                        guest_ws = room["guests"].pop(target)
                        sessions.pop(target, None)
                        cancel_seat_timer(target)
                        if guest_ws is not None:
                            await send_json(guest_ws, {"type": "LEFT_OK", "roomCode": code})
                        await send_json(room["host"], {
                            "type": "GUEST_LEFT",
                            "guestId": target,
                            "roomCode": code
                        })
                        print(f"Gast {target} hat Tisch {code} freiwillig verlassen")
                        await broadcast_room_list()

            elif msg_type == "JOIN_ROOM":
                # Erster Beitritt: Server erzeugt ein frisches, stabiles playerToken
                code = (msg.get("roomCode") or "").upper()
                room = rooms.get(code)
                if not room or not room["host"]:
                    await send_json(websocket, {
                        "type": "ERROR",
                        "code": "ROOM_NOT_FOUND",
                        "message": "Tisch nicht gefunden"
                    })
                    continue

                # Spiel laeuft -> kein Beitritt mehr (Wiederueber RESUME bleibt moeglich)
                if room.get("started"):
                    await send_json(websocket, {
                        "type": "ERROR",
                        "code": "ROOM_STARTED",
                        "message": "Spiel läuft – kein Beitritt mehr möglich"
                    })
                    continue

                token = str(uuid.uuid4())
                room["guests"][token] = websocket
                sessions[token] = code
                cancel_seat_timer(token)

                joined_room = code
                guest_id = token

                # Ack an den Gast (enthaelt das Token fuer spaeteres RESUME)
                await send_json(websocket, {
                    "type": "JOINED",
                    "roomCode": code,
                    "playerToken": token,
                    # Spielname (ZIP-Name) -> guest.html braucht ihn fuer clientInit()
                    "name": room.get("info", {}).get("name", ""),
                    # Lokalisierte Namen (info.json) fuer die Lobby-Anzeige
                    # in DER Sprache dieses Gastes; {} bei alten Hosts
                    "names": room.get("info", {}).get("names") or {},
                    # L1: ZIP-Hash -> Gast holt davor das Zertifikat
                    "zipHash": room.get("info", {}).get("zipHash", "")
                })
                # Host informieren: WELCHER Tisch und WER ist beigetreten
                await send_json(room["host"], {
                    "type": "GUEST_JOINED",
                    "guestId": token,
                    "roomCode": code,
                    "name": str(msg.get("name") or "").strip()[:24],
                    # Nur eingeloggte Gaeste schicken eine DID (Zuordnung
                    # Gegner => deren Pod in den Ergebnis-Records)
                    "did": clean_did(msg.get("did"))
                })
                print(f"Gast {token} tritt Tisch {code} bei")
                await broadcast_room_list()

            elif msg_type == "RESUME":
                # Wiedereinstieg nach Reload: alte Sitzung wieder anhaengen
                token = msg.get("playerToken")
                code = sessions.get(token) if token else None
                room = rooms.get(code) if code else None
                if not room or not room["host"]:
                    await send_json(websocket, {
                        "type": "ERROR",
                        "code": "SESSION_NOT_FOUND",
                        "message": "Sitzung nicht gefunden oder Tisch nicht mehr aktiv"
                    })
                    continue

                # Falls noch eine alte Verbindung aktiv ist: Bescheid geben
                old_ws = room["guests"].get(token)
                if old_ws is not None and old_ws is not websocket:
                    await send_json(old_ws, {"type": "REPLACED"})
                    try:
                        await old_ws.close()
                    except websockets.exceptions.ConnectionClosed:
                        pass

                room["guests"][token] = websocket
                sessions[token] = code
                cancel_seat_timer(token)

                joined_room = code
                guest_id = token

                await send_json(websocket, {
                    "type": "JOINED",
                    "roomCode": code,
                    "playerToken": token,
                    "resumed": True,
                    "name": room.get("info", {}).get("name", ""),
                    # Lokalisierte Namen (info.json) - auch beim Wiedereinstieg
                    # (Lobby-Zeile zeigt den Anzeigename dieser Sprache)
                    "names": room.get("info", {}).get("names") or {},
                    # L1: auch beim Wiedereinstieg (neue Seite = neuer Client
                    # im SW) das Zertifikat neu anfordern
                    "zipHash": room.get("info", {}).get("zipHash", "")
                })
                await send_json(room["host"], {
                    "type": "GUEST_JOINED",
                    "guestId": token,
                    "roomCode": code,
                    "resumed": True,  # Wiedereinstieg: darf NIEMALS rausgeworfen werden
                    "name": str(msg.get("name") or "").strip()[:24],
                    # Wie beim Join: frische DID (z.B. nach Login in einem
                    # anderen Tab), sonst bleibt der alte Stand
                    "did": clean_did(msg.get("did"))
                })
                print(f"Gast {token} an Tisch {code} wiederhergestellt")

            elif msg_type == "SIGNAL":
                target_id = msg.get("targetId")
                if target_id:
                    # HOST -> GAST: Ziel-Gast gehoert zu einem der Tische dieses Hosts
                    target_room = sessions.get(target_id)
                    if target_room in my_rooms:
                        room = rooms.get(target_room)
                        guest_ws = room["guests"].get(target_id) if room else None
                        if guest_ws:
                            await send_json(guest_ws, msg)
                elif joined_room and guest_id:
                    # GAST -> HOST: immer an den Host des eigenen Tisches
                    room = rooms.get(joined_room)
                    if room and room["host"]:
                        msg["senderId"] = guest_id
                        await send_json(room["host"], msg)

    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        connections.discard(websocket)

        # Chat: aus der Praenz-Liste nehmen (wenn diese Verbindung
        # sich mit einem Namen vorgestellt hatte)
        if peer_id and peers.get(peer_id, {}).get("ws") is websocket:
            peers.pop(peer_id, None)
            await broadcast_presence()

        # HOST geht weg: ALLE seine Tische schliessen
        for code in list(my_rooms):
            await close_room(code, "HOST_DISCONNECT")

        # GAST geht weg: Sitzplatz NUR reservieren (Timeout-Timer startet),
        # damit ein spaeteres RESUME denselben Spieler wiederfindet
        if joined_room and guest_id:
            room = rooms.get(joined_room)
            if room and room["guests"].get(guest_id) is websocket:
                room["guests"][guest_id] = None
                start_seat_timer(guest_id, joined_room)
                print(f"Gast {guest_id} getrennt - Sitzplatz an Tisch {joined_room} für {SEAT_TIMEOUT}s reserviert")

async def main():
    host_for_print = "localhost" if SIGNALING_BIND in ("0.0.0.0", "::") else SIGNALING_BIND
    print(f"Python Signaling-Server laeuft auf ws://{host_for_print}:{SIGNALING_PORT}/signaling ... "
          f"(BIND={SIGNALING_BIND}, SEAT_TIMEOUT={SEAT_TIMEOUT}s)")
    async with websockets.serve(handler, SIGNALING_BIND, SIGNALING_PORT):
        await asyncio.Future()  # Laeuft dauerhaft

if __name__ == "__main__":
    asyncio.run(main())
