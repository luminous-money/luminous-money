Remote access: plan
==================================================================================================

> **Status: built, both parts (2026-12-03):** relayed, released as `v1.17.0`, and direct, released
> as `v1.18.0`. The public relay on Emmer is next, with Kael, then Kael's run (steps 8 and 13).
> [As built](#as-built-part-one-relayed-2026-12-02-and-03) says what changed and what's untried,
> [part two's](#as-built-part-two-direct-2026-12-03) likewise.
>
> An instance (the desktop app, or a server deployment such as a Raspberry Pi at home) is reached
> from a phone anywhere. The phone connects directly when it can (the same Wi-Fi, or a path
> through the routers) and through a relay when it can't, switching by itself as Syncthing does.
> The relay is trusted to serve the app's loader honestly, and everything it carries is sealed
> between the phone and the instance. The encryption is an endcap: the app doesn't change, and an
> instance without remote access never runs it.
>
> The first draft passed TLS through to a subdomain per desktop. Kael set it aside (it's at the
> [end](#the-first-draft-set-aside)). Kael's decisions are [below](#kaels-decisions-2026-12-02);
> [Calls to review](#calls-to-review) lists what Claude decided without asking, calls 15 to 19
> being the defaults Claude took when Kael said "continue" without picking. Kael approved the
> calls on 2026-12-02 ("all of your decisions sound good"). The [open questions](#open-questions)
> were answered when the build started (2026-12-03): the public relay runs on Emmer.
>
> **[The overview](overview.html)** (open it in a browser) explains it in pictures.

## The brief (Kael, 2026-12-01)

Remote access for a desktop deployment, modelled on Syncthing and similar apps: a public proxy
server and shared private-key encryption.

1. Kael deploys a public Luminous proxy server. Anyone can deploy their own: its installer is
   another release artifact of this repo.
2. A user installs the desktop app, sets it up and logs in.
3. In Settings → Remote Access, they turn remote access on and leave the default proxy URL
   (Kael's public proxy).
4. **Pair Device** generates a private key on the instance and registers it with the proxy. It's
   shown as a short phrase, with a QR code holding a setup link to the proxy.
5. On the phone, they scan the QR code, open the proxy's setup page and enter the phrase. That
   installs the UI and keeps the key and the proxy URL in local storage.
6. Every later API call is encrypted with the key and sent through the proxy. The proxy passes
   it on to the desktop over a persistent HTTP connection the desktop holds open to it.

After a full deployment, the user clears the proxy URL and key and points the phone at their own
server.

## Kael's revision (2026-12-02)

No subdomain per desktop ("other services don't do that and it feels clunky"). Instead:

1. The desktop generates a private key.
2. It registers with the proxy, without sharing the key, and the proxy issues a pairing ID.
3. The desktop shows a QR code of a URL with the pairing ID.
4. The phone scans it and opens the pairing URL, which downloads the app and opens the pairing
   page. There the user enters the phrase. The phrase is never sent to the proxy: it's kept on
   the phone and encrypts and decrypts everything sent through the proxy.

> Ultimately, we are not building a trustless system. When you choose a proxy, you are choosing
> to trust that proxy. However, you are not choosing to give that proxy all of your data. Thus,
> you trust the proxy to provide the application UI honestly, and the application itself then
> uses the keyphrase to encrypt and decrypt traffic through the proxy.

Then, on servers (Kael, 2026-12-02):

> Regular server deploys should _support_ relayed remote access as well - not just the desktop
> deployment. I happen to have my server configured with its own public domain, but if I didn't,
> I would still want to be able to serve the app from a raspberry pi in my home, access it
> locally when home and still be able to access it through the relay when out and about. This
> also means we need some way to switch back and forth between relayed traffic and direct
> traffic according to what's possible. I think Syncthing does this well.

## Kael's decisions (2026-12-02)

1. **No subdomain per instance:** the phone runs on the relay's one origin.
2. **The relay is trusted to serve the UI honestly, not with the data** (the quote above).
3. **Cookies kept by the service worker** (call 4): fine.
4. **Several instances in one browser** (per-tab pairings, say): only if easy. They aren't, so
   it's one instance per browser per relay (call 6).
5. **The encryption is an endcap,** an ingress and egress motion that doesn't change the app,
   active only where remote access is configured. A direct install never runs it
   ([The endcap](#the-endcap)).
6. **Servers support remote access too,** not only the desktop. A Raspberry Pi at home with no
   public domain is reached directly at home and through the relay when away.
7. **Direct when possible, relayed when not, switching by itself,** as Syncthing does
   ([Two paths](#two-paths-direct-and-relayed)).
8. **The pairing secret travels in the QR code's fragment,** and nothing is typed (the first
   revision's open question 1: approved).

## The trust model

- **You trust the relay to serve its loader and service worker honestly.** They run on the phone,
  hold the key, and see every request before it's sealed. A relay that served something else
  could take the key. Any web app that encrypts in the browser works on this trust: Proton Mail's
  and Bitwarden's web vaults do.
- **You don't trust it with your data.** Everything it carries, logs or could be made to hand
  over is ciphertext. A breach of its server, its logs, a curious operator, or anyone recording
  its traffic gets nothing readable, unless they also change the code it serves.
- **The app's own code isn't the relay's to change:** the service worker fetches the PWA from the
  instance, sealed. What the relay serves is only the loader and the service worker, which are
  small. Each release publishes their hashes, and the instance checks the relay's against them
  ([Watching the relay](#watching-the-relay)).

## Kael's first two questions, answered

**1. A secure handshake** (approved). The pairing secret travels in the QR code's fragment
(`https://<relay>/pair/<pairing-id>#<secret>`). A browser never sends the part after `#` to the
server, so the relay's server never receives it: only the loader reads it, which is the trust
above. Nothing is typed. The secret only authenticates one key exchange (X25519), which gives the
phone and the instance a strong key of their own for that device. That key is what's kept
([Pairing](#pairing)). A typed phrase used as the key would have been crackable offline by
whoever records the traffic, which is the relay.

**2. Installing the UI: yes.** The browser's mechanism for this is a service worker: a script
the relay installs that sits between the page and the network. Once it's in, every request the
app makes (the PWA's files, its API calls, images, downloads) goes through it, sealed to the
instance. So the relay "installs" the loader and service worker, and the app itself comes from
the instance: always the instance's own version, running unchanged. Adding it to the home screen
is still the person's tap.

## Terms

- **An instance** is what the phone reaches: the desktop app, or a server deployment.
- **The endpoint** is the instance's half of remote access: a new service, `remote`. A desktop's
  supervisor runs it as a child, like its other services; a server's compose.yaml runs it under
  the `remote` profile. Either way, it's off unless remote access is turned on.
- **The relay** is the public server in between, Kael's or anyone's own.
- **The connector** is the small script that holds a direct connection from a page of the app
  ([Two paths](#two-paths-direct-and-relayed)).

## The shape

```
phone: https://<relay>/   one origin, the relay's
 ├─ the loader (the relay's): pairing; the page shown when this browser isn't paired
 ├─ the relay's service worker (scope /, and at /ui/sw.js, where the PWA registers its own):
 │     /pair/…, /_relay/…, /relay-sw.js → the relay, as they are
 │     everything else (/ui/…, /api/…)  → sealed (AES-GCM, this device's key), then
 │         direct, if the connector has a channel open ──────────────────────┐
 │         else  POST /_relay/v1/instances/<instance-id>/requests            │
 │     keeps the instance's cookies (a jar of its own); caches the app's      │
 │     files for offline; adds the connector to the app's HTML               │
 ├─ the connector (in one page): a WebRTC data channel to the endpoint ──────┤
 └─ the PWA, as it is: fetch('/api/…'), <img src>, export links, Lu's stream │
        │                                                                     │
        ▼  HTTPS                                                              │ UDP: the LAN,
relay  (stateless; plain HTTP behind any TLS front; optional STUN, UDP 3478) │ or a path through
 ├─ serves the loader, the service worker, a landing page                    │ the routers
 ├─ hands out pairing IDs, passes a claim to its instance                    │ (DTLS, and
 └─ passes sealed requests down the instance's tunnel, sealed answers back   │ sealed inside)
        ▲                                                                     │
        │  wss://<relay>/_relay/v1/tunnel   held open by the endpoint         │
        │                                   (outbound; NAT is fine)           │
instance                                                                      │
 ├─ remote (the endpoint): its key, the tunnel, pairing, devices, ◀──────────┘
 │     the direct channels; for each request: open it, check it, send it to the gateway,
 │     seal the answer as it comes
 └─ the gateway and the services, as released
       a desktop: http://127.0.0.1:<kept port>, as its window uses
       a server:  its published HTTP port, from the host (the endpoint uses host networking)
```

## The endcap

Kael (2026-12-02): the encryption is **an ingress and egress motion, not built into the app.** It
mustn't change the app as written. It's an endcap, active on the instance and in the UI only when
remote access is configured, and a direct install (Kael's own Emmer, served at its own domain)
never runs it.

So it lives at the two edges and nowhere else:

- **On the phone, the relay's service worker and its connector** are the whole of it: sealing,
  opening, the cookie jar, caching, the loader, the direct path. They're served by the relay, so a
  browser that never visits a relay never has them.
- **On the instance, the endpoint** is the whole of it: the tunnel, pairing, devices, the direct
  channels, opening and sealing. It runs only when remote access is on. It hands every request to
  the gateway as plain HTTP, and the services can't tell it from any other client.
- **Between them, the app is the app:** no service, route, policy or PWA file changes.
  - The PWA registers its own service worker as it always does (`/ui/sw.js`). Under a relay,
    the relay answers that path with its own service worker, so the PWA's registration installs
    the endcap ([On the phone](#on-the-phone-the-loader-the-service-worker-and-the-connector)).
  - **The one edit in flight:** the service worker adds a single `<script>` tag (the connector)
    to the app's HTML as it passes through. A WebRTC connection can only be held by a page, never
    by a service worker, so this is the only way to get a direct path without changing the app's
    files (call 16).
- **Off, it's absent, not idle.**
  - A server without remote access has no `remote` service running (its compose profile is off).
  - A desktop with remote access off doesn't start it.
  - A browser on an instance's own address loads the PWA's own service worker, from the PWA's
    own build, which has no relay code in it.
- **A check in `pnpm test` keeps it that way:** none of the app's services (auth, ledger, app,
  ai, mcp, lu, shops) imports `@luminous-money/remote-protocol` or lists it as a dependency, and the PWA's
  build has no `relay-sw` in it. The existing API and browser suites, which run directly against
  the stack, pass unchanged.

## What the relay sees, and what it can't

| The relay sees | It can't see |
|---|---|
| which instance and which device each relayed request is for (their IDs) | methods, paths, queries, headers, cookies |
| the phone's IP address, and the times and sizes of relayed requests and answers | bodies: the books, passwords, attachments |
| the instance's public key and IP address | the pairing secret, the devices' keys |
| with STUN, the public addresses the phone and the instance ask about | whether a sealed request is setting up a direct path, the LAN addresses in it, and anything that then goes direct |

## Pairing

1. **On the instance:**
   - **A desktop:** Settings → Remote access → **Pair a device** opens a dialog.
   - **A server:** `luminous-money remote pair` prints the same in the terminal.

   The endpoint asks the relay, over its tunnel, for a pairing ID: 16 random bytes, good for 10
   minutes and one claim, one at a time per instance. It makes a secret `s` (32 random bytes).
   The dialog or terminal shows:
   - a QR code of `https://<relay>/pair/<pairing-id>#<s>` (`qrcode`: an SVG in the dialog, block
     characters in the terminal);
   - the link to copy ("Anyone with this link can pair a device for the next 10 minutes");
   - a countdown.
2. **The phone opens the link.** The relay serves the loader. The loader:
   - reads `s` and takes it out of the address bar (`history.replaceState`);
   - installs the service worker;
   - makes an X25519 key pair `p`;
   - posts the claim to `POST /_relay/v1/pairings/<pairing-id>`: `{phone_key: p.public, device:
     "Chrome on Android", mac}`, where the `mac` is an HMAC over the pairing ID and `p.public`,
     keyed from `s` (HKDF, "claim").

   The relay spends the pairing ID and passes the claim down the tunnel.
3. **The endpoint checks the `mac`** (the claimant knew `s`). It makes its own X25519 pair `d`
   and a device ID, and works out the device's key: `root = HKDF(X25519(d, p.public), salt = s,
   info = "lm-pair/1" + the transcript)`. It answers with `{instance_key: d.public, instance_id,
   device_id, mac}`, where the `mac` is keyed from `s` ("accept") over the transcript, and
   records the device.
4. **The phone checks the instance's `mac`** and works out the same `root`. It keeps the key in
   IndexedDB as a non-extractable `CryptoKey` (the page can use it but never read it out), with
   the relay, the instance ID and the device ID. Then the loader opens `/ui/`, now through the
   service worker, where the usual login follows.
5. **The dialog or terminal says "Paired: Chrome on Android",** with a name to give it (Phone).
   On a desktop the dialog has Remove beside it; on a server, `luminous-money remote remove`.

**Why this shape:**

- **The relay can't take part.** Without `s` it can't make a claim the endpoint accepts or an
  answer the phone accepts. So it can't put itself in the middle of the exchange: it can only
  stop it.
- **What's kept is a strong key per device, never the secret,** so a lost phone is removed on its
  own. A photo of the QR code found later can't open traffic the relay recorded: the key came
  from the exchange, and `s` alone doesn't give it.
- **One claim per pairing ID.** If someone uses a photographed code first, your own phone gets
  "This code was already used", and the dialog or terminal shows the other device to remove.
- **A wrong `mac`** spends the pairing too, and the dialog or terminal says a device tried with
  the wrong code.
- **No approval step:** the code is single-use, the device shows up at once, and Remove is right
  there (call 3).

**Pairing from inside an installed app.** An iPhone's home-screen app may not share Safari's
storage, so pairing in Safari might not carry over (to check, step 8). The loader's "Pair this
device" page therefore also has **Scan** (the camera, read with `jsQR`) and **Paste link**. An
installed app that opens unpaired lands on that page and can pair from inside itself.

## The sealed request

The phone's service worker and the endpoint share one implementation, in `packages/remote`
(WebCrypto, which both browsers and Node have).

- **Keys:** for each request, the phone picks a request ID `r` (16 random bytes). The request's
  key and the answer's key come from the device's `root` by HKDF (salt `r`, info
  `"lm-remote/1 request"` or `"… response"`). Each key seals one message, so its nonces are
  simply chunk numbers.
- **Chunks:** a message is a run of chunks of at most 64 KB, each sealed with AES-256-GCM. The
  nonce is the chunk number. The additional data binds the protocol version, the instance ID, the
  device ID, `r`, the direction, the chunk number and whether it's the last. So nobody in between
  can reorder, drop, cut short or swap chunks between requests without the other end noticing.
- **The first chunk is the head.** A request's head is `{method, url (path and query), headers,
  sent_at}`, and an answer's is `{status, headers}`. The rest is the body, sealed as it's read.
  Answers stream: Lu's events and an export arrive as they're produced, not all at once.
- **Requests are buffered whole before sealing** (25 MB at most, the services' own limit). Safari
  can't stream a request body, and uploads are a receipt or a CSV at most.
- **Replays and retries:** the endpoint remembers each request ID for 10 minutes and refuses a
  `sent_at` more than 5 minutes off its own clock.
  - **A repeat of a request it has answered** gets the kept answer, if it kept it: every answer to
    a write, up to 64 KB (writes' answers are small). A repeat of a read is run again. A repeat of
    a write whose answer was too big to keep gets 409 (`replayed`).
  - **A repeat while the first is still running** waits for it and gets its answer.
  - **Why it matters:** the relay can't repeat a recorded write to have it done twice. And the
    phone can resend a request whose path failed under it (direct to relayed) without a write
    being done twice ([Switching](#switching)).
- **Relayed, on the wire:** `POST /_relay/v1/instances/<instance-id>/requests`, with
  `X-Relay-Device: <device-id>` and `Content-Type: application/octet-stream`. The body is
  `version | r | chunks`. The relay sees the sizes and nothing else.
- **Direct, on the wire:** the same sealed bytes, as a stream in the data channel
  ([Two paths](#two-paths-direct-and-relayed)).

## Two paths: direct and relayed

Syncthing connects devices through a relay when it must, keeps trying for a direct connection,
and moves to it when one works. The phone does the same here. The constraint is the origin: the
installed app lives at the relay's address, and an instance's own address is another app, so the
path can't be switched by moving the app. It's switched underneath, request by request, by the
service worker. The sealing doesn't care which path a request takes.

### Why WebRTC

A page served over HTTPS can't make plain requests to `http://192.168.1.20` (mixed content), and
an instance on a home network has no trusted certificate for its LAN address. The ways around that:

- **A WebRTC data channel (chosen, call 15).** The phone and the endpoint exchange their offers
  through the relay, sealed. WebRTC's ICE then tries the instance's LAN addresses and, with STUN,
  a path through both routers, and keeps the fastest that works. It's encrypted on its own (DTLS),
  needs no certificate or DNS name, and it's the browser's own NAT traversal: the closest a
  browser gets to Syncthing.
- **WebTransport to the LAN address, its self-signed certificate pinned by hash.** Every browser
  has it now, Safari's pinning included. But Node has no WebTransport server (only young
  community ones), it's unclear whether a service worker can use it, and it reaches the LAN
  only.
- **LAN names under the relay's domain with real certificates** (Plex's `plex.direct`). That
  brings back DNS and certificates per instance, and many home routers block public names that
  resolve to private addresses, a well-known source of trouble for Plex.
- **Relayed always:** traffic at home goes out to the relay and back. It's simplest, and it's
  part one of the build, the fallback underneath everything else.

### The connector

A service worker can't open a WebRTC connection; only a page can. So the connector runs in a page
of the app, put there by the service worker (`<script src="/_relay/connector.js">`, added to the
app's HTML as it passes; it's same-origin, so the PWA's policy allows it).

- **One page holds the connection** (a Web Lock, `lm-remote-direct`). Other pages wait and take
  over when it closes.
- **Setting it up:**
  1. The connector makes an `RTCPeerConnection` (with the relay's STUN server, if it has one) and
     a data channel.
  2. It gathers its candidates (2 s at most) and sends its offer to the endpoint as an ordinary
     sealed request to `/_remote/direct`. That path is answered by the endpoint itself, never
     passed to the gateway. To the relay it's one more sealed request.
  3. The endpoint answers with its own description and candidates: its LAN addresses on one UDP
     port, and its public address from STUN.
  4. ICE checks them, and the data channel opens or doesn't.

  The DTLS fingerprints travel inside the seal, so nobody can put themselves in the middle of the
  channel.
- **On the channel:** the tunnel's own streams (`OPEN`, `DATA`, `WINDOW`, `FIN`, `RESET`)
  carrying sealed requests and answers, so one framing serves both paths (call 20). The endpoint
  accepts on a channel only requests sealed by the device that set it up.
- **Between the service worker and the connector:** the service worker hands a sealed request to
  the connector's page over a `MessageChannel`. The connector writes it to the data channel and
  passes each answer chunk back as it arrives (transferred `ArrayBuffer`s), and the service worker
  builds the `Response` from them.

### Switching

- **Start relayed.** A fresh page's first requests (the app's shell, its first API calls) go
  through the relay, which is always there. Meanwhile the connector tries for a direct channel.
- **Move to direct when it opens.** The connector tells the service worker, which sends new
  requests through it. Requests in flight finish where they started.
- **Back to relayed when it fails:**
  - the channel closes (you left the Wi-Fi);
  - the connector's page is frozen in the background;
  - a request sees no first byte within 3 s.

  The service worker resends that request, the same sealed bytes, through the relay. The
  endpoint's kept answers make that safe for writes.
- **Try again:**
  - when the network changes (`online`, and `navigator.connection`'s `change` where there is one);
  - when a page comes back into view;
  - every 60 s while relayed, backing off to 5 minutes after repeated failures.
- **Prefer direct always,** as Syncthing does. Among direct candidates, ICE picks the LAN over a
  path through the routers by itself.
- **Nothing in the app shows the path** (the endcap). The instance does: each device in Settings
  or `luminous-money remote devices` says direct, relayed or not connected.

### What it costs

- **Chrome's local network prompt.** Chrome asks before a public site reaches the local network
  ("Local Network Access"). It applies to plain requests now and is planned for WebRTC. The first
  direct attempt at home may ask; allowing it is once per site, and refusing it leaves the app
  relayed.
- **A UDP port on the instance** (`LUMINOUS_MONEY_REMOTE_DIRECT_PORT`, default 7391, every channel
  on the one port). On a server, the endpoint uses host networking so its LAN addresses are the
  machine's own, not Docker's.
- **With the internet down at home,** the relay can't be reached, so neither can the instance:
  there's no way to set up the direct channel without it. A browser can't do Syncthing's local
  discovery (broadcasts on the LAN). Then you open the instance's own address in a browser, as
  another app, as today.

## On the phone: the loader, the service worker and the connector

All three live in `services/relay/src/web/` and are built into the relay's image. The relay serves
them from its own origin.

- **The loader** is one small page with three states:
  - **Pairing:** the steps above.
  - **Paired, but the service worker isn't in control:** a hard reload, or the first open after
    installing. It installs or waits for the service worker, then reloads.
  - **Not paired:** "This browser isn't paired with Luminous Money", with Scan, Paste link and a
    line on how to get a code.

  The relay answers every path the service worker doesn't handle with it, so an unpaired browser
  always lands somewhere useful.
- **The service worker**, one script served at two paths:
  - **`/relay-sw.js`, scope `/`,** registered by the loader. It covers whatever's outside `/ui/`:
    an attachment opened in a new tab (`/api/…`), `/` itself.
  - **`/ui/sw.js`, scope `/ui/`,** registered by the PWA itself, unchanged (`updates.ts`). The
    relay answers that path with its own service worker, never the PWA's Workbox one: a service
    worker's own fetches skip every service worker, so the PWA's would go around the encryption.
    Same code, same IndexedDB, so it doesn't matter which one controls a page.
  - **The PWA's update flow works on it as is,** for the relay's new versions and the
    instance's alike ([Updates](#updates)).
- **What the service worker does:**
  - **Routing:** `/pair/…`, `/_relay/…` and `/relay-sw.js` go to the network as they are.
    Everything else is sealed to the paired instance, direct or relayed. With no pairing,
    navigations get the loader, and anything else gets a 409 (`not_paired`).
  - **The connector:** added to `/ui/` HTML answers as they pass (one `<script>` before
    `</head>`).
  - **Its own cookie jar:** a response the service worker builds can't set cookies (the browser
    drops `Set-Cookie`), so the jar keeps the instance's cookies in IndexedDB. It adds a `Cookie`
    header inside the sealed head and takes `Set-Cookie` out of the answer's head. It honors each
    cookie's `Path` and expiry, so the refresh token still goes only to `/api/auth/v1/token`.
    Auth doesn't change.
  - **Same-origin only:** the jar doesn't do `SameSite`, so the service worker does its job.
    - A write that's a navigation (a form posted from another site) is refused, except the share
      target.
    - Other requests reach this service worker only from this origin's own pages, since a
      browser hands a request to the service worker controlling the page that made it.
    - So the endpoint passes no `Origin` on (as built: auth's check compares it with its public
      URL when it has email, which a relay's origin never is): to the services, a sealed
      request is like a script's, and auth lets those write.
  - **Caching for offline:** navigations are network-first, falling back to the cached app shell;
    the PWA's hashed files (`/ui/assets/…`) are cache-first; `/api/…` is never cached. Files no
    longer named by the newest app shell are dropped.
  - **The share target** (`POST /ui/share-receipt`): the PWA's own `share-target.js`, bundled into
    this service worker at build (one source). The PWA's Capture receipt reads the same cache, so
    sharing a photo to the installed app works as now.
  - **Answers that aren't the instance's:**
    - **Instance offline:** the relay's 503 (`instance_offline`) is passed on. The PWA already
      treats a 503 as "can't reach the server" and says so.
    - **Device removed:** the endpoint's 410 (`device_unknown`) makes the service worker forget
      the pairing, clear its jar and cache, and send every open page to the loader's "not
      paired".
- **Installing:** the PWA's manifest (`/ui/manifest.webmanifest`, from the instance through the
  service worker) and a controlling service worker with a fetch handler make it installable as
  now. The loader, after pairing, says how (Install app on Android, Share → Add to Home Screen on
  an iPhone).
- **One instance per browser per relay:** the service worker routes the whole origin to one
  instance. Pairing another replaces the first, and the loader says so first (call 6).

## The relay

A new service, `services/relay` (TypeScript on Node 24 with Hono, as the other TS services are).
**It keeps no state:** instances are known by their keys and pairing IDs live in memory, so it
has no database and no tables, and nothing to back up.

**It's plain HTTP behind any TLS front,** with one name and one certificate. A self-hoster can
put it behind the reverse proxy they already have, or behind the release's own gateway image (as
a server's HTTPS works now). Its STUN server, if on, listens on UDP itself.

### Its routes

| Route | What |
|---|---|
| `GET /` | the landing page (what this is, what it can't see, its version, an abuse contact); for a paired browser, the service worker takes `/` to the instance's app instead |
| `GET /pair/<pairing-id>`, and any other path | the loader |
| `GET /relay-sw.js`, `GET /ui/sw.js` | the service worker |
| `GET /_relay/connector.js` | the connector |
| `GET /_relay/v1/info` | version, protocol version, limits, its STUN address if any, and the hashes of the loader, the service worker and the connector |
| `GET /_relay/v1/tunnel` | the instances' WebSocket |
| `POST /_relay/v1/pairings/<pairing-id>` | a claim, passed to its instance; 404 once it's spent or gone |
| `POST /_relay/v1/instances/<instance-id>/requests` | a sealed request, streamed down the tunnel, with the answer streamed back; 503 `instance_offline` with no tunnel |
| `GET /health` | for uptime monitors |
| UDP 3478 (optional) | STUN (binding requests only, RFC 8489): tells a phone or an endpoint its public address |

### An instance's identity

- **The instance's key** is an Ed25519 key pair, made when remote access is first turned on and
  kept in the endpoint's data folder. It never leaves the instance (the brief's step 2).
- **Its ID** is the SHA-256 of the public key, base32 (lowercase, no padding), cut to 26
  characters (130 bits). The ID names the key, and the key proves the ID, as Syncthing's device
  IDs do. So the relay needs no accounts, and nobody can take another instance's place in the
  routing without its private key. If someone did, they couldn't open the requests anyway.
- **A second tunnel for the same ID replaces the first:** an endpoint that reconnects, or a new
  version's, takes over.

### The tunnel

One WebSocket per instance (subprotocol `luminous-relay.1`), opened by the endpoint and held
open. Every relayed request is a stream in it. A WebSocket rather than a raw socket because it's
plain HTTPS to anything in between, and one handshake serves everything.

**The handshake** (text messages, JSON):

1. relay → `{"type": "hello", "nonce": <32 random bytes>, "relay": <its URL>, "version"}`
2. endpoint → `{"type": "auth", "key": <public key>, "signature": Ed25519("luminous-relay.1\n" +
   relay + "\n" + nonce)}`. The signature covers the relay's URL, so a signature made for one
   relay is no good at another.
   The endpoint adds its release version and protocol version to `auth`
   ([Updates](#updates)).
3. relay → `{"type": "ready", "instance_id"}`, or `{"type": "error", "code"}` (bad signature,
   banned, too many tunnels from this address, protocol too old) and close.

**Control messages** (text, JSON):

- endpoint → `{"type": "pairing"}`, and relay → `{"type": "pairing", "pairing_id",
  "expires_at"}`.
- relay → `{"type": "claim", "pairing_id", "claim"}`, and endpoint → `{"type": "claimed",
  "pairing_id", "answer"}` (or `"refused"`).
- either way, `ping` / `pong` every 20 s. After 60 s without one, the tunnel is dead.

**Streams** (binary messages: a 1-byte type, a 4-byte stream number, the payload; at most 64 KB
of payload). The relay opens one per request. The same frames run inside a direct data channel.

| Type | From | Payload |
|---|---|---|
| `OPEN` | the phone's side | JSON: the device ID and the phone's address |
| `DATA` | either | bytes (sealed chunks, as they come) |
| `WINDOW` | either | 4 bytes: more credit, in bytes |
| `FIN` | either | none: this side is done sending |
| `RESET` | either | none: the stream is over, abruptly |

**Flow control** is by credit: each side may send a stream at most the bytes the other has
granted (256 KB to start, topped up as it's read). So one big download can't starve the rest,
and a slow phone can't make anyone buffer without limit.

### Limits

Defaults for the public relay, each a setting:

| Limit | Default |
|---|---|
| tunnels from one IP address (households behind one NAT, carrier-grade NAT) | 20 |
| requests in flight to one instance | 64 |
| an instance's throughput | 5 MB/s, bursts of 20 MB |
| a request's body | 26 MB (the services' 25 MB, sealed) |
| requests from one IP address | 50 a second |
| claims from one IP address | 10 a minute |
| pairing IDs for one instance | 20 an hour |
| STUN requests from one IP address | 10 a second |
| connections open at once, the whole relay (tunnels and handshakes; 2026-12-03) | 1,000 |
| bytes a second across every tunnel, the whole relay (2026-12-03) | none (Emmer's: 2 MB/s) |

An address is the rightmost in `X-Forwarded-For` that isn't the TLS front's (design.md, "Routing
and auth"): until 2026-12-03 the relay took the first, which a client writes itself.

**Logs:** tunnels connecting and leaving (the instance ID and its address), and each instance's
requests and bytes per hour. Phones' addresses aren't logged, and STUN isn't logged.

### Settings

| Setting | Means |
|---|---|
| `LUMINOUS_MONEY_RELAY_URL` | its public URL (what it signs into handshakes and shows on its pages) |
| `LUMINOUS_MONEY_RELAY_TRUSTED_PROXIES` | the TLS front, whose `X-Forwarded-For` is believed |
| `LUMINOUS_MONEY_RELAY_STUN` | the STUN server's port (default 3478), or `off` |
| `LUMINOUS_MONEY_RELAY_BANNED` | instance keys refused |
| `LUMINOUS_MONEY_RELAY_ABUSE_CONTACT` | shown on the landing page |
| `LUMINOUS_MONEY_RELAY_*` limits | the table above |

### Deploying one

- **The image:** `ghcr.io/luminous-money/luminous-money/relay`, both architectures, built by bake
  and published by the release workflow with the rest.
- **The bundle:** each release carries:
  - `compose.relay.yaml`: the relay, with the release's gateway image in front for HTTPS (as a
    server's), and UDP 3478 published for STUN;
  - `relay.env.example`;
  - `relay-web.sha256`: the hashes of the loader's, the service worker's and the connector's
    files.
- **The command:** none of its own (call 13, as built): `docker compose -f compose.relay.yaml
  --env-file relay.env up -d`, and an upgrade is the version changed, `pull` and `up -d`.
- **docs/deploying.md, "Running a relay":** the bundle's way, and behind an existing reverse
  proxy (nginx: WebSocket upgrade on `/_relay/v1/tunnel`, `proxy_buffering off` so answers
  stream, `client_max_body_size 26m`), with UDP 3478 opened for STUN.

## The endpoint

A new service, `services/remote` (TypeScript on Node 24), built on `packages/remote`. It's the
same program on every instance. A server runs it as a container; a desktop runs it as a child of
its host, from the staged services, like every other service (call 14).

### Settings

| Setting | Means |
|---|---|
| `LUMINOUS_MONEY_REMOTE_ACCESS` | `on` or `off` (default) |
| `LUMINOUS_MONEY_REMOTE_RELAY` | the relay's URL (default: Kael's public relay) |
| `LUMINOUS_MONEY_REMOTE_DIRECT` | `on` (default) or `off`: the direct path |
| `LUMINOUS_MONEY_REMOTE_DIRECT_PORT` | its UDP port (default 7391) |
| `LUMINOUS_MONEY_REMOTE_GATEWAY` | where it sends requests (set by the desktop or the compose file) |

They're in env.example (commented out), so a desktop's `.env` and a server's are still the same
file, and a backup moves between them.

### What it keeps

In its data folder (`remote/` in the desktop's data folder, `/data/remote` on a server's data
volume), mode 600:

- **`instance-key.pem`:** the instance's key.
- **`devices.json`:** `{id, name, created_at, updated_at, last_used_at, last_address, device,
  path, root}`.
  - `device` is the browser's description;
  - `path` is how it's connected now (direct, relayed, or not connected; in memory, not in the
    file);
  - `root` is the device's key. This file is what opens a device's traffic, which is why it's
    mode 600 and in the backups (call 11).

  The endpoint keeps it in memory and writes it atomically, `last_used_at` at most once an hour.

### What it does

- **The tunnel:** connect, sign, hold. It reconnects with backoff (1 s, doubling to 60 s, with
  jitter), and at once when its host asks (a desktop waking up).
- **Each request**, from the tunnel or a direct channel:
  1. Open the head.
  2. Check the device, then the replay window (and the kept answers).
  3. Answer `/_remote/direct` itself (a direct channel's setup).
  4. For anything else, strip any `X-Forwarded-*` from the head and set its own:
     `X-Forwarded-For` (the phone's address), `X-Forwarded-Proto: https`, `X-Forwarded-Host`
     (the relay's). Then send the request to the gateway's HTTP entry point
     (`LUMINOUS_MONEY_REMOTE_GATEWAY`), which already trusts forwarded headers from loopback and
     private addresses. The routes, the session check, the headers and the PWA's policy are the
     release's, untouched.
  5. Seal the answer's head, and its body as it's read, flushing each read so Lu's events don't
     wait.
- **What the services see:** the phone's address (auth's per-address limits, the sessions list)
  and `X-Forwarded-Proto: https`, so auth's cookies are `__Host-` and `Secure`. The jar keeps
  them as it would any cookie. Auth's `Origin` check sees the relay's origin with the relay as
  `X-Forwarded-Host`, and passes. **No service changes.**
- **Direct channels:** `node-datachannel` (libdatachannel, with prebuilt binaries for Linux x64
  and arm64 and for macOS), on one UDP port for every channel. It offers its LAN addresses and,
  with the relay's STUN, its public one. It closes a channel idle for 5 minutes.
- **Its control API,** on a Unix socket in its data folder, the user's alone:
  - `GET` and `PATCH /settings` (on or off, the relay, direct; versioned);
  - `GET /status`;
  - `POST`, `GET` and `DELETE /pairing` (its state: waiting, paired, wrong code);
  - `GET /devices`, and `PATCH` and `DELETE /devices/:id` (versioned: a stale `updated_at` gets
    409);
  - `POST /identity` (a new key);
  - `POST /reconnect`.

  The desktop's Settings and the `luminous-money remote` commands both use it, so neither
  duplicates the other's logic.

### Devices

- **Removing a device** deletes its key: its next request gets a 410 (`device_unknown`), and its
  direct channel is closed. The 410 is plaintext from the relay's point of view, which can forge
  it, but forging it only logs a phone out.
- **A new identity** (a new instance key) leaves the devices' keys valid but changes the
  instance's ID, so every phone pairs again. Settings and the command say so first.
- **Changing the relay** does the same, since the phone's origin is the relay's.

### Watching the relay

Once a day, and when it connects, the endpoint fetches the relay's `/_relay/v1/info` and its
loader, service worker and connector. It compares their hashes with the `relay-web.sha256`
published with the relay's version on GitHub.

- **A mismatch** is a warning in its status: "This relay is serving app files that aren't its
  release's. It may be able to read your remote traffic." It's shown in the desktop's Settings
  and tray, and by `luminous-money remote status` and `luminous-money status` on a server. It
  suggests turning remote access off or using another relay.
- **A version GitHub doesn't know** (a relay built from source) shows "unverified" quietly.
- **What it catches:** a relay changed for everyone (a breach, a bad deploy). A relay serving
  other files only to some phones gets past it. It's the cheap part of checking the trust, not
  all of it.

## On a desktop

- **The supervisor runs `remote`** when `LUMINOUS_MONEY_REMOTE_ACCESS=on`, as a child like the
  others, with `LUMINOUS_MONEY_REMOTE_GATEWAY=http://127.0.0.1:<kept port>`. The test that
  compares the desktop's services with compose.yaml's knows it's there only when on.
- **The host** passes the Settings window's remote calls on to the endpoint's control socket.
  On Electron's `powerMonitor` `resume`, it asks the endpoint to reconnect (since 2026-12-03, the
  host runs as plain Node: when its clock jumps between ticks).
- **Settings → Remote access,** a new card between Backups and Startup:
  - **Off:** what it does ("Use Luminous Money from your phone: directly at home, through the
    relay anywhere else, while this computer is on and awake"), what the relay sees and doesn't,
    the relay (the public one by default), and **Turn on**.
  - **On:**
    - **Status:** Connected to `<relay>` · Can't reach the relay (retrying) · the relay watch's
      warning.
    - **Devices:** each one's name (editable), its path now (direct, relayed, not connected),
      when it was paired, when it was last used and from where, and Remove. Also Remove all.
    - **Pair a device:** the dialog above.
    - **More:** change the relay, the direct path on or off, New identity, and Turn off. The ones
      that unpair every device say so first.
- **The tray** gains a line while remote access is on: Remote access: connected / offline.
- **Asleep or off:** the tunnel is gone, and the relay answers the phone with 503
  `instance_offline`. The installed app opens from the service worker's cache and says it can't
  reach the server, as it does today when a server is down. On wake, the endpoint reconnects at
  once. Start at login (Settings, as now) keeps remote access up across restarts, and the card
  says so.
- **Backups** take in the `remote/` folder (the host adds it, as it adds the `.env`), so a
  restore on a new computer keeps its identity and its devices.

## On a server

- **compose.yaml gains `remote`,** under the `remote` profile, so it doesn't exist until it's
  turned on. Its image is `ghcr.io/luminous-money/luminous-money/remote`, both architectures,
  versioned with the rest.
  - **Host networking** (`network_mode: host`), so the LAN addresses it offers are the machine's
    own and its UDP port needs no mapping (call 21).
  - **It reaches the gateway** at its published HTTP port on loopback
    (`LUMINOUS_MONEY_REMOTE_GATEWAY`, set from `LUMINOUS_MONEY_PORT`). Requests arrive from the
    Docker bridge's address, which the gateway's default `LUMINOUS_MONEY_TRUSTED_PROXIES` (the
    private ranges) already trusts.
  - **It keeps its data** in `/data/remote` on the data volume.
- **`luminous-money remote`** manages it (call 17):

  | Command | Does |
  |---|---|
  | `remote on [--relay URL] [--no-direct]` | sets `LUMINOUS_MONEY_REMOTE_*` and adds `remote` to `COMPOSE_PROFILES` in the `.env`, then starts it |
  | `remote off` | stops it and takes it out of the profiles; its data stays |
  | `remote pair [--name NAME]` | the QR code and link in the terminal; waits for the claim |
  | `remote devices` | each device, its path now, when it was last used |
  | `remote rename ID NAME`, `remote remove ID` | as the desktop's Settings |
  | `remote status` | the relay, the tunnel, the direct port, the relay watch |
  | `remote identity --new` | a new key (every device pairs again) |

  Each one runs `docker compose exec remote …`, a small command in the image that talks to the
  endpoint's control socket.
- **`luminous-money status`** gains a line when it's on (connected, devices, the relay watch).
  `backup` and `restore` take in `/data/remote` (the command adds it to the tar, as it adds the
  `.env`); `upgrade` and `auto-upgrade` treat it like any other service.
- **A server with its own domain** (Kael's Emmer) needs none of this, and leaves it off.

## The PWA

**Unchanged** ([The endcap](#the-endcap)). Everything it does under a relay, it does as written
today:

- its fetches, images, downloads and new tabs go through the relay's service worker, direct or
  relayed;
- its cookies are kept in the service worker's jar;
- its service worker registration gets the relay's;
- its update flow takes in a new relay version;
- its "can't reach the server" covers the instance asleep or off.

What's added to it reaches it only as it's served: the connector's `<script>` tag in its HTML,
under a relay.

**One wrinkle of leaving it unchanged:** the links the app makes from its own address (an
invitation to a book, Share on a page) carry the relay's address when made on a relayed phone.
They open on any browser paired with the same instance, which is what a new member of the
household does first anyway (pairs, then opens the invitation). Elsewhere they land on the
loader's "not paired". Invitations made at the computer, or on a server's own domain, are as now.

## Updates

Nothing reaches the phone through an app store. There are three things to keep current, and each
one comes through the PWA's own update flow (`updates.ts`, unchanged: a new service worker
waiting, taken in at a quiet moment, and a reload).

- **The app itself** (the PWA's files) comes from the instance. Upgrading the instance (a new
  desktop version, or `luminous-money upgrade` on a server) is what updates every phone.
  - **At the next open:** navigations are network-first, so opening the app fetches the
    instance's new shell, which names its new files.
  - **While the app is open:** the endpoint tells the relay its version in the tunnel's
    handshake. The loader leaves a cookie on the relay's origin naming the paired instance
    (`lm_instance`, its ID, which the relay sees on every request anyway). The relay answers
    `/ui/sw.js` with its service worker plus a last line naming that instance's version. So when
    the instance is upgraded, the PWA's periodic `registration.update()` finds a changed service
    worker, the PWA says a new version is ready, and at a quiet moment it reloads into the
    instance's new files, as a direct install does today (call 22).
- **The relay's own files** (the loader, the service worker, the connector) come from the relay.
  Upgrading the relay changes `/ui/sw.js`, and the same flow takes it in. The root registration
  (`/relay-sw.js`) is checked by the browser itself, at least daily.
- **The protocols between them** are versioned (`luminous-relay.1` for the tunnel, `lm-remote/1`
  for sealing), because the public relay and the instances it serves are upgraded by different
  people at different times. Changes within a version only add. An instance or relay too old for
  the other says so: the relay refuses the tunnel with `protocol too old` (shown in Settings and
  `luminous-money remote status`), and the loader tells the phone which side to upgrade.

## Security

| Threat | What stops it |
|---|---|
| The relay (a breach, its logs, its operator, a recording of its traffic) reads the books | Sealed end to end with a key per device that the relay never sees. |
| The relay serves a loader, service worker or connector that steals the key | Trusted, by the model. A change for everyone shows up against the release's hashes; one aimed at a few phones doesn't. A relay of your own removes it. |
| The relay changes the app's code | The PWA comes from the instance, sealed: the relay can't change it without breaking the seal. |
| The relay replays, reorders, cuts short or swaps requests | Request IDs and times checked within the window (a repeated write gets its kept answer, never a second run); chunks bound to their request, direction, number and end. |
| The relay joins a pairing | The claim and the answer are both MACed with the QR code's secret, which its server never receives. |
| The relay puts itself in a direct channel | The channel's DTLS fingerprints are exchanged inside the seal; and what crosses the channel is sealed anyway. |
| Someone on the home network | The direct channel is DTLS, with sealed requests inside. The endpoint's UDP port answers only ICE checks carrying credentials from a sealed offer. |
| A QR code photographed, a link forwarded | One claim per pairing ID, 10 minutes; the device shows up at once, to remove. |
| The QR code found later, with recorded traffic | The device's key comes from an X25519 exchange; the secret alone doesn't give it. |
| A phone lost | Remove it (its key is deleted, its channel closed); end its session from the account's sessions (as now). |
| Another site posts to the app | Its requests don't reach this service worker, and navigations that write are refused. |
| Script injected into the PWA (XSS) | As now, the PWA's policy (`script-src 'self'`). The device's key can't be read out (non-extractable), but the instance's cookies sit in IndexedDB, readable by the origin's scripts where they were HttpOnly before. |
| A forged phone address | The relay's word on it is believed, but it's used only for limits and the sessions list. The endpoint strips any `X-Forwarded-*` the phone sends. |
| Someone else takes an instance's place in the routing | Its ID is the hash of its key, and claiming it means signing with that key. If someone did, they couldn't open the requests. |
| Another account on a desktop's computer | Unchanged: M99's internal key. Remote requests reach the services through the gateway, as local ones do. |

## Risks to check

- **The service worker's lifetime:** browsers may stop a service worker in the middle of a long
  answer. Lu's streams are the longest; check that a cut stream ends in an error Lu shows, not a
  hang.
- **Safari:** streamed answers from a service worker, X25519 in WebCrypto (Safari 17 and later;
  otherwise `@noble/curves`), WebRTC data channels from a home-screen app, and whether the
  home-screen app keeps Safari's storage.
- **An installed app's first open** (`start_url` `/ui/`) before its service worker is in control:
  the loader's "paired, waiting" state should cover it.
- **Two registrations of one service worker** (`/` from the loader, `/ui/` from the PWA): the
  `/ui/` one takes over the app's pages when it activates (`clients.claim()`). They share their
  state, so nothing should be lost mid-request, but check a page open across the handover.
- **The connector's page frozen in the background** (phones freeze hidden pages): the 3 s
  first-byte fallback should cover it; check that a phone woken from its pocket isn't slow to
  first answer.
- **Chrome's local network prompt for WebRTC,** if it has shipped by then: where it appears, and
  that refusing it leaves the app working, relayed.
- **`node-datachannel` in the desktop:** it's a Node-API module, which should load in Electron's
  Node on macOS and the bundled Node on Linux unrebuilt; check both builds.
- **Docker Desktop's host networking,** for anyone running a server on a Mac: it's newer there
  than on Linux.
- **The computer's firewall** (macOS's, when it's on) may ask whether Luminous Money may accept
  incoming connections the first time the endpoint opens its UDP port. Refusing leaves the
  desktop relayed; Settings should say so when no direct channel ever opens.

## Tests

- **`packages/remote`:**
  - the pairing exchange (a wrong `mac` either way refused, a spent pairing ID refused);
  - the sealed request (test vectors shared by the browser and Node builds; chunks reordered, cut
    short, swapped between requests or replayed, each refused);
  - the streams and credit (a slow reader stalls only its own stream);
  - the cookie jar (paths, expiry, `__Host-` names).
- **`services/remote`:**
  - opening and forwarding (forwarded headers stripped and set, the answer streamed);
  - the replay window and kept answers (a repeated write answered from memory, a repeat while
    running waits, a too-big one refused);
  - devices' versioned edits;
  - the control API;
  - `/_remote/direct` and a direct channel (node-datachannel on both ends);
  - the relay watch (a mismatch, an unknown version).
- **`services/relay`:**
  - the handshake (a signature for another relay refused, a second tunnel replacing the first);
  - pairing IDs (spent after one claim, expiry);
  - requests streamed both ways;
  - 503 with no tunnel;
  - STUN;
  - the limits;
  - the hashes in `/_relay/v1/info` match the files served.
- **`pnpm e2e`:** the e2e stack gains a relay and the `remote` service, a server's own shape. In
  a new `tests/ui/src/remote.spec.ts`, Chromium:
  - pairs from a link, and from Paste link;
  - logs in and goes through the app;
  - uploads an attachment, opens it and downloads an export;
  - runs a Lu turn (its stream);
  - shares a file to the share target;
  - goes offline (the endpoint stopped) and back;
  - is removed (the loader's "not paired");
  - takes in a new relay version, and a new instance version while open, through the PWA's own
    update flow;
  - goes direct (the endpoint's UDP port open) and back to relayed when it's blocked mid-session,
    a write in flight done once.

  The rest of the suite, as now, runs directly against the stack: that's the direct install,
  checked to be untouched.
- **The endcap's check** (in `pnpm test`): none of the app's services imports
  `@luminous-money/remote-protocol` or depends on it, and the PWA's build has no `relay-sw` in it.
- **`apps/desktop/test/remote.test.ts`** (on the bundled Node 24, as the desktop's tests run): the
  supervisor running `remote` only when on, the host passing Settings' calls through, and the
  remote folder in a backup and its restore.
- **The `luminous-money remote` commands:** against a stack with the profile on (the command's
  tests, as `install` and `backup` are tested now).

## Steps

Two parts, each released when it's done: relayed first, then direct (call 19).

**Part one: relayed.**

1. [x] **`packages/remote`** (`@luminous-money/remote-protocol`): the pairing exchange and the sealed request (WebCrypto, one build for
   the browser and one for Node), the streams and credit, the cookie jar.
2. [x] **`services/remote`:**
   - the identity, the tunnel, pairing, devices;
   - opening, forwarding and sealing; the replay window and kept answers;
   - the control API and its small command;
   - the relay watch;
   - its Dockerfile, its bake target, and `remote` in compose.yaml under its profile.
3. [x] **`services/relay`:**
   - the routes, the tunnel registry, pairing IDs, streaming, the limits, the settings;
   - the loader and the service worker (`web/`, built with esbuild), with the hashes;
   - `/ui/sw.js` naming the paired instance's version ([Updates](#updates));
   - its Dockerfile, its bake target, `compose.relay.yaml` and `relay.env.example`.
4. [x] **The e2e suite:** the relay and `remote` in the e2e stack, `remote.spec.ts`'s relayed
   cases, and the endcap's check.
5. [x] **Servers:**
   - `luminous-money remote …`;
   - `status`, `backup` and `restore` taking it in;
   - env.example's keys;
   - docs/deploying.md's "Remote access".
6. [x] **The desktop:**
   - the supervisor running `remote`, and the host passing calls through;
   - the Remote access card and the pairing dialog (QR code), and the tray's line;
   - `remote/` in backups;
   - `remote.test.ts`;
   - apps/desktop/README.md's "Remote access".
7. [ ] **Releases and the public relay** (Kael, with the [open questions](#open-questions)):
   - the release workflow publishes the relay's and `remote`'s images, and attaches the relay's
     bundle and `relay-web.sha256`;
   - docs/deploying.md's "Running a relay" (no `install --relay`: call 13);
   - the public relay up, and the default relay set to it;
   - design.md's section, as built;
   - the release (`v1.17.0`, or whatever's next).
8. [ ] **Kael's run, relayed:**
   - pair an Android phone and install the app;
   - use it away from home for a day (Capture receipt, sharing a photo to it, Lu, Review);
   - the instance asleep or stopped, and back;
   - a removed device;
   - an iPhone if one's at hand (the [risks](#risks-to-check)).

**Part two: direct.**

9. [x] **STUN on the relay** (on in `compose.relay.yaml`, `off` possible).
10. [x] **The endpoint's direct channels:** `node-datachannel`, the UDP port, `/_remote/direct`,
    streams on the channel, paths in `devices.json` and the status; host networking on a server;
    the desktop's and the command's direct settings.
11. [x] **The connector and switching:**
    - the connector (`/_relay/connector.js`, its Web Lock, the `MessageChannel` bridge);
    - its tag added to the app's HTML by the service worker;
    - the service worker's choice of path, the 3 s fallback, resending, and trying again;
    - the connector's hash in `relay-web.sha256` and the relay watch.
12. [x] **The e2e suite's direct cases,** and the release (`v1.18.0`).
13. [ ] **Kael's run, direct:**
    - at home (direct, and the path shown in Settings or `remote devices`);
    - walking out of the Wi-Fi mid-use (relayed, nothing lost) and back in (direct again);
    - Chrome's local network prompt, if it appears.

## Not in this milestone

- **Several instances in one browser through one relay:** the service worker routes the whole
  origin to one instance. Several would need the PWA to run under a path of its own
  (`/d/<instance-id>/…`), with its router and its `/api` base taken from where it's served, which
  is a change to the app.

  Per-tab pairings (Kael, 2026-12-02: each tab its own "install", gone when it closes) aren't
  easy either:
  - a tab's `sessionStorage` is out of a service worker's reach;
  - the service worker decides every request, reloads and new tabs (an attachment opens in one)
    included, without a reliable way to tell which tab asked;
  - an installed app isn't a tab.

  Kael: not worth time if it isn't easy.
- **The direct path with the internet down at home** (no relay to set it up): browsers can't do
  local discovery.
- **TURN:** the relay already carries what can't go direct, over its own tunnel.
- **AI clients (claude.ai's MCP connector) reaching an instance through a relay:** they'd need to
  seal their requests, which they can't.
- **Rotating a device's key** without pairing again.
- **Padding,** to hide sizes from the relay.
- **Several relays, failover, a pool of relays** (Syncthing's).
- **Accounts, quotas or payment on the public relay.**
- **Managing remote access from inside the app** (a page for admins): it would put remote access
  in the app, against the endcap.
- **Windows,** with the desktop.

## Calls to review

What Claude decided without asking, with the reasons:

1. **The secret authenticates an X25519 exchange; it isn't the key.** Each device gets a key of
   its own (so a lost phone is removed alone), and a secret seen later can't open what the relay
   recorded.
2. **A service worker carries everything, not the PWA's calls** ([The endcap](#the-endcap)).
   That covers pages, files, images, downloads, Lu's stream and the share target, so the PWA runs
   unchanged and its code comes from the instance (the relay can't touch it).
3. **No approval on the instance:** the code works once, the device shows up at once, and Remove
   is beside it. The first draft had approval by number; it's cheap to add back if Kael wants it.
4. **A cookie jar in the service worker** keeps auth exactly as it is (cookies, refresh, the
   token's path), at the cost of the cookies being readable by the origin's scripts, where they
   were HttpOnly. (Kael, 2026-12-02: fine.)
5. **AES-256-GCM per chunk, with keys per request from HKDF.** It's WebCrypto's own, on every
   browser and in Node. Chunks are bound to their request, direction, number and end. Requests
   are buffered (Safari can't stream them) and answers streamed.
6. **One instance per browser per relay** (see [Not in this milestone](#not-in-this-milestone)).
   A phone belongs to one household's instance. Kael and Jess each pair their own phone with the
   same instance and log in as themselves. (Kael, 2026-12-02: per-tab pairings only if easy;
   they aren't.)
7. **The relay is stateless and plain HTTP behind a TLS front.** Instances are known by their
   keys and pairing IDs live in memory, so there's nothing to back up and any reverse proxy can
   front it.
8. **The protocol lives in `packages/remote`:** the sealing, pairing, streams and cookie jar
   shared by the relay's service worker, the relay and the endpoint.
9. **The endpoint sends opened requests to the gateway's plain HTTP entry point,** the way a
   desktop's window or a server's reverse proxy comes in, and that entry point already trusts
   forwarded headers from loopback and private addresses. So no service, route or policy
   changes.
10. **Kept answers make every request safe to resend.** The endpoint keeps writes' answers by
    request ID for the replay window, so a request the phone resends after its path failed (or
    that the relay repeats) is never done twice.
11. **The device's key is kept by the endpoint in `devices.json`** (mode 600), in the backups, so
    a new machine keeps its devices. It's not a table, so no migration helper.
12. **Watching the relay** compares its loader, service worker and connector with each release's
    hashes. It catches a relay changed for everyone, and it's the only check the model leaves
    room for.
13. **The relay is set up with its compose file, not `luminous-money install --relay`** (decided
    when built). The command's install, upgrade, status and backups all assume an instance (its
    compose.yaml, the ledger, the app's health); a relay keeps nothing to back up and has one
    service. `compose.relay.yaml` with `relay.env` is the whole of it, its HTTPS the release's
    gateway image (a `https` profile) or a proxy you have.
14. **The endpoint is one service, `remote`, on every instance:** a container on a server (the
    `remote` profile), a child of the desktop's host. One program, one set of tests, and a
    desktop backup still restores on a server and the other way round.
15. **The direct path is a WebRTC data channel** (Claude's default, 2026-12-02; see
    [Why WebRTC](#why-webrtc)). It's the browser's own NAT traversal, with no certificates or DNS
    names, and the closest a browser gets to Syncthing.
16. **The service worker adds the connector to the app's HTML in flight** (Claude's default). Only
    a page can hold a WebRTC connection, so this is the one way to get a direct path without
    changing the app's files: one `<script>` tag, at the edge, only under a relay.
17. **A server's remote access is managed by `luminous-money remote …`,** not a page in the app
    (Claude's default). The command is a server's control panel, as the tray is a desktop's, and
    a page would put remote access in the app.
18. **The relay runs STUN, optionally, so direct paths work across the internet too** (Claude's
    default): a phone on cellular reaching a Pi at home through both routers, where the routers
    allow it, which takes load off the relay. It's one UDP port for an operator to open, `off` if
    they'd rather not; without it, direct is the LAN only.
19. **Relayed is released first, direct after** (Claude's default, as Kael prefers to ship and
    fix). Relayed is the fallback underneath everything, so it works alone.
20. **The direct channel carries the tunnel's own frames** (`OPEN`, `DATA`, `WINDOW`, `FIN`,
    `RESET`), so one framing and one flow control serve both paths, and the endpoint treats a
    direct channel as another tunnel.
21. **A server's `remote` service uses host networking,** so the LAN addresses it offers are the
    machine's own and its UDP port needs no mapping. Servers run on Linux, where host networking
    is plain; the cost is that it reaches the gateway at its published port, not by its compose
    name.
22. **An instance's upgrade reaches open apps through the PWA's own update flow:** the relay adds
    the paired instance's version (from the tunnel's handshake, found by a cookie naming the
    instance) as a last line of `/ui/sw.js`. Without it, a phone would get a new instance
    version only at its next open. It tells the relay each instance's version, which is little
    beside what it sees already.

## Open questions

For Kael, before step 7 (steps 1 to 6 don't wait on them):

1. **Where the public relay runs, and its name.** `relay.luminous.money` works, since instances
   get no subdomains. It can sit on Emmer behind its nginx, with a server block of its own, and
   STUN's UDP port forwarded. But relayed traffic would then go through Emmer's home connection,
   which is fine for Kael's household but not for many users. A small VPS (a few euros a month,
   20 TB of traffic) when others use it?
2. **Who may use the public relay.** Claude recommends anyone, within the limits: the desktop is
   for people who aren't technical, and the relay is what reaches their phones. Or Kael's own
   instances only for now (a key allowlist)?
3. **The public relay's limits.** The table in [Limits](#limits) is a guess. Any change, given
   where it runs?

## As built, part one: relayed (2026-12-02 and 03)

Kael (2026-12-03): "Go ahead and build it and publish the releases as you go. Remember we need to
build the actual relay server as well. When you've tested it, we can stand it up on emmer."
That answers open question 1 (the public relay runs on Emmer, as `relay.luminous.money`); 2 and 3
take Claude's defaults (anyone may use it, within the limits in [Limits](#limits)).

Steps 1 to 6 are built; 7 is the release (`v1.17.0`), with the relay on Emmer to stand up with
Kael. What building changed from the plan:

- **The protocol is `@luminous-money/remote-protocol`** (in `packages/remote`): the endpoint
  service is `@luminous-money/remote`.
- **The endpoint passes no `Origin` on.** The plan had the service worker set it; auth, with
  email configured, compares `Origin` with its public URL, which a relay's origin never is (the
  e2e stack's sign-up said "Cross-site request refused"). The service worker already keeps writes
  to the app's own pages, so to the services a sealed request is like a script's.
- **No `luminous-money install --relay`** (call 13): `compose.relay.yaml` and `relay.env.example`,
  with HTTPS from the release's gateway image (the `https` profile) or a proxy you have.
- **The endpoint idles unless `LUMINOUS_MONEY_REMOTE_ACCESS=on`**, besides compose's profile (a
  Swarm deployment ignores profiles). Its health is on the host's loopback at
  `LUMINOUS_MONEY_REMOTE_PORT` (3010).
- **The endpoint draws the QR code:** an SVG for the desktop's Settings, block characters for
  the terminal, so the desktop needs no QR library.
- **The desktop's supervisor gained optional services** (`enable`): `remote` runs only while
  it's on; a change of the relay restarts it.
- **Backups:** `luminous-money backup` and the desktop's add `data/remote` to the tar beside
  `.env`; the ledger's restore already unpacks any `data/` member, so no service changed.
- **A DELETE's body:** Node's `http.request` sends it unframed unless its length is said, so the
  desktop's control client and the endpoint's command say it.
- **The relay's web build is deterministic** (the image's hashes equal a local build's), so the
  release's `relay-web.sha256` is read from the published image.
- **The loader and the service worker are built with esbuild,** not Vite: three files, not
  minified, so anyone can read what their phone runs.

**Tested:**

- **The protocol:** 28 tests, the endcap's check among them.
- **The endpoint:** 13 tests, a relay, an endpoint, a gateway and a phone in one process. They
  cover pairing, the headers passed and dropped, cookies, a write resent once, a read refused as
  replayed, removed and unknown devices, the clock, streaming, a 3 MB answer, offline and back,
  the relay restarting, and a new identity.
- **The relay:** 12 tests: the handshake's refusals, a replaced tunnel, piping, limits, pairing
  IDs spent once, the loader and its policy, the hashes, and `/ui/sw.js`'s version line.
- **The desktop:** 12 tests, two new: the endpoint is optional, and its settings.
- **A browser,** in the e2e stack through a real relay (`remote.spec.ts`, 4 tests):
  - pairing from the QR code's link, the secret gone from the address bar;
  - signing up, setting up a book, a reload still logged in, out and in again;
  - every app response from the service worker;
  - the PWA's own registration being the relay's worker, naming the instance's version;
  - a code used once, pairing by Paste link;
  - a removed device landing on the loader.
- **The command:** `cli-test.sh`'s new step: on, status, devices, a backup with the key, off.
- **The Settings card** was checked in Chromium with a stand-in for the host: off, on, the
  pairing code, paired, in light and dark.

**Not tried yet:**

- a real phone (Kael's run, step 8);
- Safari and iPhones;
- the share target and Lu's stream through a relay in a browser (the endpoint's tests stream);
- the Settings card inside Electron;
- macOS;
- a relay behind Emmer's nginx.

**Before Kael's run:**

- point `relay.luminous.money` at Emmer;
- give it an nginx server block (docs/deploying.md, "Running a relay");
- start it with `compose.relay.yaml`.

## As built, part two: direct (2026-12-03)

Steps 9 to 12, built the same day and released as `v1.18.0`. What building changed or settled:

- **The endpoint uses node-datachannel's W3C polyfill** (`RTCPeerConnection`), the browser's own
  API, with libdatachannel's options passed through (`enableIceUdpMux`, one port). Its binaries
  are optional per-platform packages with OpenSSL built in, so the slim image needs nothing more;
  the release checks they load on amd64 and arm64, as it does sharp.
- **Its own paths are its own:** any `/_remote/…` it doesn't have is answered 404 by the endpoint,
  never sent to the gateway (with direct channels off, `/_remote/direct` is one).
- **`DELETE /direct`** on the endpoint's control API closes every channel (phones carry on through
  the relay): what the browser suite uses to stand for leaving the Wi-Fi.
- **The service worker's path:**
  - pages (navigations) always go through the relay, so a reload never waits on a page that's
    going away;
  - other requests go direct when a page's connector holds a channel;
  - that page acknowledges each request at once, and with no acknowledgement in a second the
    worker takes the channel for gone;
  - when the channel goes before a request's answer begins, the request goes through the relay:
    a write as the same sealed bytes, a read sealed afresh.
- **Two fixes the browser suite found,** both in the endpoint's replay window:
  - **A write's resend was reset.** When a write's resend arrived, the endpoint cancelled its
    unread body, and cancelling a stream's reading side resets the whole stream (mux.ts), answer
    and all. A request answered without being read is now read to its end and let go. The relay
    likewise ends a stream whose answer finished before its request was all sent.
  - **Two copies could both run.** A request's ID was noted only after it was opened, so two
    copies arriving together both ran. It's noted as soon as it's read (and let go if the request
    doesn't open).
- **The test stack's relay allows more claims a minute:** every pairing in the suite comes from
  one browser container, and the default (10) refused one.

**Tested:**

- **The endpoint:** 17 tests, four new. A Node phone on node-datachannel opens a channel through
  the relay's sealed signaling and sends over it. A write resent through the relay after its
  channel went is done once; so is one resent while the first still runs. A channel is refused
  when direct is off.
- **The relay:** 13 tests, STUN's binding response among them.
- **A browser** (`remote.spec.ts`, now 5):
  - on the suite's one network the app goes direct by itself;
  - sign-up and setup over the channel, the device's path direct;
  - the channel closed and the app carrying on in the same page, through the relay;
  - the device's path relayed again.

  Run four times in a row, all passing.

**Not tried yet:** the same as part one, and:

- a phone on a real Wi-Fi, and through real routers with STUN;
- Chrome's local network prompt;
- macOS's firewall prompt;
- a phone freezing the connector's page in the background.

## The first draft, set aside

The first draft (2026-12-01) had the relay route TLS by SNI to `https://<id>.<relay-domain>/`,
the desktop holding its own Let's Encrypt certificate and serving the PWA itself (Nabu Casa's
`snitun` shape). It trusted the relay less (only not to get a certificate issued for a desktop's
address), but it needed a subdomain per desktop, certificates per desktop, a wildcard DNS record,
a domain of the relay's own, the Public Suffix List, and a second gateway entry point with a
device cookie. Kael set it aside on 2026-12-02: no subdomain per desktop. Kael's model trusts
the relay to serve the loader honestly instead.
