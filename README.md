# MPD Player

Play MPEG-DASH (`.mpd`) streams in the browser, including ClearKey-encrypted
ones. Paste the stream link, paste the keys if it has any, press play.

**Live:** deployed on Vercel (see the repository description / project page).

Everything runs client-side with [Shaka Player](https://github.com/shaka-project/shaka-player).
Links and keys never leave the browser and are never uploaded or stored —
only recent stream links (never keys) are remembered in `localStorage`.

## Use

1. Paste an `.mpd` URL.
2. If the stream is ClearKey-encrypted, paste its key pairs. Accepted formats,
   mixed freely, one pair per line or space-separated:

   ```text
   0123456789abcdef0123456789abcdef:fedcba9876543210fedcba9876543210
   01234567-89ab-cdef-0123-456789abcdef=fedcba9876543210fedcba9876543210
   0x0123456789abcdef0123456789abcdef 0xfedcba9876543210fedcba9876543210
   {"0123456789abcdef0123456789abcdef": "fedcba9876543210fedcba9876543210"}
   ```

   Hex (32 characters) and base64url values both work, with or without dashes
   and `0x`. Keys are optional — unencrypted streams play without them.
3. Press **Play stream**. Or press **Try a sample stream** to verify playback
   with a public unencrypted test stream.

Controls: quality (Auto or a fixed height/bitrate), audio language, subtitles,
playback speed, picture-in-picture, fullscreen, and stop.

A link can prefill the stream: `?mpd=<url-encoded .mpd link>`. The
"Copy link (no keys)" button builds one — keys are deliberately never put in it.

## Limits

- **ClearKey only.** Streams locked to a Widevine or PlayReady license server
  will not play here.
- **CORS.** The browser can only read a stream if its host allows web pages to
  fetch it (`Access-Control-Allow-Origin`). Many hosts serve `.mpd` files to
  apps but block browsers; those links will fail here even though they work in
  VLC or an app. That is the host's setting and cannot be bypassed from a web
  page. The player explains this when it is the likely cause.
- Signed/expiring links stop working when they expire, here and everywhere.

Only play streams you have the rights and keys to play.

## Run locally

Static site, no build step:

```bash
npx serve .
# or
python3 -m http.server 8000
```

Then open the printed URL. (Opening `index.html` as a `file://` page may be
blocked by browser security rules; a local server avoids that.)

## Files

- `index.html` — page structure
- `styles.css` — projection-booth theme (charcoal room, amber signal)
- `app.js` — ClearKey parser + Shaka Player wiring
