// Einstieg fuer den Browser-Bundle (js/vendor/atproto.js).
// bewusst KLEIN gehalten: nur OAuth-Client + Handle-Resolver +
// Loopback-Metadaten-Bausteine. @atproto/api brauchen wir NICHT -
// die drei XRPC-Aufrufe (putRecord/listRecords/getRecord) laufen
// ueber session.fetchHandler (signiert, DPoP) direkt in
// atproto-store.js - SDK-frei wie supabase-store.js vorher auch.
export { BrowserOAuthClient } from '@atproto/oauth-client-browser';
export { AtprotoDohHandleResolver } from '@atproto-labs/handle-resolver';
export { atprotoLoopbackClientMetadata, buildAtprotoLoopbackClientId } from '@atproto/oauth-types';
