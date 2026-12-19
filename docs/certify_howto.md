L1: Zertifizierung der Spiel-ZIPs — umgesetzt
Der Workflow (Operator)
node tools/certify.js keygen        ? Key-Paar (einmalig, erledigt)
node tools/certify.js sign cartridges/Numeri.zip  ? certs/<zipHash>.json   (beide ZIPs signiert)
node tools/certify.js verify cartridges/Numeri.zip ? ? Hash ? Signatur ? Dateien
Privatschlüssel: C:\Users\ARMistice\workspace\peerkeys\bgz-signing.pem — außerhalb des Web-Roots, also nicht per http.server abrufbar
Public Key angepinnt in js/shared/cert.js (eine Zeile; Rotation über keygen)
certify.js prüft beim Signieren selbst, ob der Schlüssel zum angepinnten Public Key passt
Die Vertrauenskette
Host: sha256(ZIP) ? ROOM_INFO(zipHash) --? Server: certified = certs/<hash>.json existiert?
                                            +-? ROOM_LIST mit zipHash+certified ? Badges
Gast: JOINED(zipHash) ? /certs/<hash>.json holen ? Signatur prüfen (angepinnter Key)
      ? Manifest an den SW (Signatur wird NOCHMAL im SW geprüft, mit Ack)
      ? SW prüft JEDE /game/*-Antwort: Pfad im Manifest? sha256 passend?
         ? sonst 403 (geändert) / 404 (gehört nicht dazu)