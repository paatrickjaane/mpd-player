'use strict';
/* MPD Player — DASH playback with ClearKey, entirely client-side.
   Links and keys never leave the browser. Keys are never stored. */

var SAMPLE_URL = 'https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd';
var RECENT_KEY = 'mpd-player:recent-urls';

/* ---------- ClearKey parsing (forgiving) ---------- */

// One value -> 32-char lowercase hex, or null. Accepts hex (with 0x / dashes)
// and base64url / base64 of 16 bytes.
function normalizeKeyValue(raw) {
  if (typeof raw !== 'string') return null;
  var v = raw.trim().replace(/^["']|["']$/g, '');
  if (/^0x/i.test(v)) v = v.slice(2);
  var undashed = v.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(undashed)) return undashed.toLowerCase();
  // base64url / base64: 16 bytes = 22 chars unpadded, 24 padded.
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    var b64 = v.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    try {
      var bin;
      if (typeof atob === 'function') bin = atob(b64);
      else bin = Buffer.from(b64, 'base64').toString('binary');
      if (bin.length !== 16) return null;
      var hex = '';
      for (var i = 0; i < bin.length; i++) {
        hex += ('0' + bin.charCodeAt(i).toString(16)).slice(-2);
      }
      return hex;
    } catch (e) { return null; }
  }
  return null;
}

// Parse whatever the user pasted into { clearKeys: {kidHex: keyHex}, errors: [] }
function parseClearKeys(input) {
  var result = { clearKeys: {}, errors: [] };
  if (!input || !input.trim()) return result;
  var text = input.trim();

  function addPair(kidRaw, keyRaw, label) {
    var kid = normalizeKeyValue(String(kidRaw));
    var key = normalizeKeyValue(String(keyRaw));
    if (!kid) { result.errors.push('“' + label + '” — the KID is not a valid 16-byte hex or base64url value.'); return; }
    if (!key) { result.errors.push('“' + label + '” — the key is not a valid 16-byte hex or base64url value.'); return; }
    result.clearKeys[kid] = key;
  }

  // JSON forms: {"kid":"key", ...} or {"keys":[{"kid":"...","k":"..."}]}
  if (text.charAt(0) === '{' || text.charAt(0) === '[') {
    try {
      var parsed = JSON.parse(text);
      var list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.keys) ? parsed.keys : null);
      if (list) {
        list.forEach(function (entry, i) {
          if (entry && typeof entry === 'object') {
            addPair(entry.kid || entry.KID || entry.id, entry.k || entry.key || entry.KEY, 'entry ' + (i + 1));
          } else result.errors.push('Entry ' + (i + 1) + ' is not a kid/key object.');
        });
      } else if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(function (kid) { addPair(kid, parsed[kid], kid); });
      } else {
        result.errors.push('That JSON does not contain any kid/key pairs.');
      }
      return result;
    } catch (e) {
      result.errors.push('That looks like JSON but could not be read. Check the quotes and commas, or paste plain KID:KEY lines instead.');
      return result;
    }
  }

  // Plain text: KID:KEY, KID=KEY, "KID KEY", one pair per line or space separated.
  var tokens = text.split(/[\s,;]+/).filter(Boolean);
  var pendingKid = null;
  tokens.forEach(function (token) {
    var sep = -1;
    for (var i = 0; i < token.length; i++) {
      if (token[i] === ':' || token[i] === '=') { sep = i; break; }
    }
    // A separator with a plausible value on both sides is a pair.
    // (A trailing "=" is base64 padding, not a separator.)
    if (sep > 0 && sep < token.length - 1) {
      var left = token.slice(0, sep), right = token.slice(sep + 1);
      if (normalizeKeyValue(left) || normalizeKeyValue(right)) {
        if (pendingKid) { result.errors.push('“' + pendingKid + '” has no key after it.'); pendingKid = null; }
        addPair(left, right, token);
        return;
      }
    }
    var bare = token.replace(/[:=]+$/, '');
    if (pendingKid === null) {
      pendingKid = bare;
    } else {
      addPair(pendingKid, bare, pendingKid + ' ' + bare);
      pendingKid = null;
    }
  });
  if (pendingKid !== null) {
    result.errors.push('“' + pendingKid + '” has no key after it — pairs need a KID and a key.');
  }
  return result;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseClearKeys: parseClearKeys, normalizeKeyValue: normalizeKeyValue };
}

/* ---------- Player UI (browser only) ---------- */
if (typeof document !== 'undefined') (function () {
  var $ = function (id) { return document.getElementById(id); };
  var video = $('video'), urlInput = $('mpdUrl'), keysInput = $('keysInput');
  var keyStatus = $('keyStatus'), errorBox = $('errorBox');
  var playBtn = $('playBtn'), stopBtn = $('stopBtn');
  var qualitySelect = $('qualitySelect'), audioSelect = $('audioSelect'), textSelect = $('textSelect');
  var player = null, loaded = false;

  function setInfo(state, detail) {
    $('infoState').textContent = state;
    $('infoDetail').textContent = detail || '';
  }
  function showError(title, body) {
    errorBox.innerHTML = '';
    var strong = document.createElement('strong'); strong.textContent = title;
    errorBox.appendChild(strong);
    errorBox.appendChild(document.createTextNode(body));
    errorBox.hidden = false;
  }
  function hideError() { errorBox.hidden = true; }
  function setLoading(on) {
    $('stageLoading').hidden = !on;
    if (on) $('stageEmpty').hidden = true;
    playBtn.disabled = on;
    playBtn.lastChild.textContent = on ? ' Loading…' : ' Play stream';
  }

  /* Key status, live as they type */
  function refreshKeyStatus() {
    var parsed = parseClearKeys(keysInput.value);
    var count = Object.keys(parsed.clearKeys).length;
    keyStatus.className = 'key-status' + (parsed.errors.length ? ' bad' : count ? ' ok' : '');
    if (parsed.errors.length) keyStatus.textContent = parsed.errors[0];
    else if (count) keyStatus.textContent = count + (count === 1 ? ' key' : ' keys') + ' ready.';
    else keyStatus.textContent = 'No keys — fine for an unencrypted stream.';
    return parsed;
  }
  keysInput.addEventListener('input', refreshKeyStatus);

  /* Recent links (URL only, never keys) */
  function getRecent() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; }
  }
  function renderRecent() {
    var recent = getRecent();
    $('recentWrap').hidden = recent.length === 0;
    var list = $('recentList'); list.innerHTML = '';
    recent.forEach(function (url) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = url; btn.title = url;
      btn.addEventListener('click', function () { urlInput.value = url; urlInput.focus(); });
      li.appendChild(btn); list.appendChild(li);
    });
  }
  function rememberUrl(url) {
    try {
      var recent = getRecent().filter(function (u) { return u !== url; });
      recent.unshift(url);
      localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, 6)));
    } catch (e) { /* private mode etc. — recent list is a nicety */ }
    renderRecent();
  }
  $('clearRecentBtn').addEventListener('click', function () {
    try { localStorage.removeItem(RECENT_KEY); } catch (e) {}
    renderRecent();
  });

  /* Shaka setup */
  function ensurePlayer() {
    if (player) return player;
    shaka.polyfill.installAll();
    if (!shaka.Player.isBrowserSupported()) {
      showError('This browser cannot play DASH here.',
        'Try a recent Chrome, Edge, Firefox or Safari. The player needs Media Source Extensions and, for encrypted streams, Encrypted Media Extensions.');
      return null;
    }
    player = new shaka.Player();
    player.attach(video);
    player.addEventListener('error', function (event) { onPlayerError(event.detail); });
    player.addEventListener('adaptation', updateStreamInfo);
    player.addEventListener('variantchanged', updateStreamInfo);
    player.addEventListener('trackschanged', populateTracks);
    return player;
  }

  function describeError(error) {
    var code = error && error.code, category = error && error.category;
    var data = (error && error.data) || [];
    if (category === 6) { // DRM
      return ['The keys did not unlock this stream.',
        'Check that each KID matches the stream and the key beside it is the right one — a swapped or mistyped pair fails exactly like this. ClearKey is the only DRM this player handles; Widevine/PlayReady license-server streams will not play here.'];
    }
    if (code === 1001 || code === 1002 || category === 1) { // network
      var status = data[1];
      if (status === 404) return ['The stream link returned 404.',
        'The server says that .mpd file does not exist. Check the link for typos, and whether it has expired — many stream links are signed and stop working after a while.'];
      if (status === 403 || status === 401) return ['The server refused the request (' + status + ').',
        'The link may need a token, a login, or may have expired. Open the link in a new tab to see what the server says.'];
      return ['The browser could not fetch the stream.',
        'Most often this is CORS: the host serves the .mpd to apps but does not allow web pages to read it, so the browser blocks it. It can also mean the link is down or expired. A link that works in VLC or an app can still be blocked here — that is the host’s setting, not something this page can bypass.'];
    }
    if (category === 4) { // manifest
      return ['That link did not load as a DASH manifest.',
        'Make sure it points to a .mpd file (not an .m3u8/HLS playlist or a web page) and that it is the full link, including any token after the ?.'];
    }
    if (category === 3) { // media
      return ['The browser could not decode this stream.',
        'The video or audio codec in the stream may not be supported by this browser. Trying another browser, or a lower quality, sometimes helps.'];
    }
    return ['Playback failed.',
      'Shaka error ' + (code || 'unknown') + (category ? ' (category ' + category + ')' : '') +
      '. Check the link and keys, then try again. If it plays in another player but not here, CORS or an unsupported DRM is the usual reason.'];
  }

  function onPlayerError(error) {
    if (!error || error.severity === 1) return; // recoverable: Shaka retries
    setLoading(false);
    setInfo('Error', '');
    var parts = describeError(error);
    showError(parts[0], parts[1]);
  }

  function formatDuration(seconds) {
    if (!isFinite(seconds)) return 'live';
    var s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    var mm = (h ? ('0' + m).slice(-2) : m), ss = ('0' + sec).slice(-2);
    return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function updateStreamInfo() {
    if (!player || !loaded) return;
    var variant = player.getVariantTracks().filter(function (t) { return t.active; })[0];
    var bits = [];
    bits.push(player.isLive() ? 'Live' : 'VOD · ' + formatDuration(player.seekRange().end));
    if (variant && variant.height) bits.push(variant.width + '×' + variant.height);
    if (variant && variant.videoBandwidth) bits.push(Math.round(variant.videoBandwidth / 1000) + ' kbps video');
    setInfo(video.paused ? 'Paused' : 'Playing', bits.join('  ·  '));
  }
  video.addEventListener('playing', updateStreamInfo);
  video.addEventListener('pause', updateStreamInfo);

  function populateTracks() {
    if (!player) return;
    // Quality: one entry per distinct height, best bitrate at that height.
    var variants = player.getVariantTracks().slice()
      .sort(function (a, b) { return (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth; });
    var seen = {}, options = [];
    variants.forEach(function (t) {
      var key = t.height || t.bandwidth;
      if (!seen[key]) { seen[key] = true; options.push(t); }
    });
    qualitySelect.innerHTML = '<option value="auto">Auto</option>';
    options.forEach(function (t) {
      var opt = document.createElement('option');
      opt.value = String(t.id);
      opt.textContent = (t.height ? t.height + 'p' : 'Audio only') +
        ' · ' + Math.round(t.bandwidth / 1000) + ' kbps';
      qualitySelect.appendChild(opt);
    });
    qualitySelect.disabled = options.length < 2;
    qualitySelect.value = player.getConfiguration().abr.enabled ? 'auto' : qualitySelect.value;

    // Audio languages
    var audios = [];
    try { audios = player.getAudioLanguagesAndRoles(); } catch (e) {}
    audioSelect.innerHTML = '';
    if (!audios.length) audioSelect.innerHTML = '<option value="">Default</option>';
    audios.forEach(function (a) {
      var opt = document.createElement('option');
      opt.value = a.language + '|' + (a.role || '');
      opt.textContent = a.label || (a.language + (a.role ? ' (' + a.role + ')' : ''));
      audioSelect.appendChild(opt);
    });
    audioSelect.disabled = audios.length < 2;

    // Subtitles / text
    var texts = player.getTextTracks();
    textSelect.innerHTML = '<option value="">Off</option>';
    texts.forEach(function (t) {
      var opt = document.createElement('option');
      opt.value = String(t.id);
      opt.textContent = t.label || t.language || ('Track ' + t.id);
      if (t.active) opt.selected = true;
      textSelect.appendChild(opt);
    });
    textSelect.disabled = texts.length === 0;
    updateStreamInfo();
  }

  qualitySelect.addEventListener('change', function () {
    if (!player) return;
    if (qualitySelect.value === 'auto') {
      player.configure({ abr: { enabled: true } });
    } else {
      var track = player.getVariantTracks().filter(function (t) {
        return String(t.id) === qualitySelect.value;
      })[0];
      if (track) {
        player.configure({ abr: { enabled: false } });
        player.selectVariantTrack(track, true);
      }
    }
    updateStreamInfo();
  });
  audioSelect.addEventListener('change', function () {
    if (!player || !audioSelect.value) return;
    var parts = audioSelect.value.split('|');
    player.selectAudioLanguage(parts[0], parts[1] || undefined);
  });
  textSelect.addEventListener('change', function () {
    if (!player) return;
    if (!textSelect.value) { player.setTextTrackVisibility(false); return; }
    var track = player.getTextTracks().filter(function (t) {
      return String(t.id) === textSelect.value;
    })[0];
    if (track) { player.selectTextTrack(track); player.setTextTrackVisibility(true); }
  });
  $('speedSelect').addEventListener('change', function () {
    video.playbackRate = parseFloat(this.value);
  });
  $('pipBtn').addEventListener('click', function () {
    if (document.pictureInPictureElement) document.exitPictureInPicture();
    else if (video.requestPictureInPicture) video.requestPictureInPicture().catch(function () {});
    else showError('Picture in picture is not available in this browser.', 'Try Chrome or Edge on desktop, or use fullscreen instead.');
  });
  $('fullscreenBtn').addEventListener('click', function () {
    var stage = $('stage');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (stage.requestFullscreen) stage.requestFullscreen().catch(function () { video.requestFullscreen && video.requestFullscreen(); });
  });

  async function stopPlayback() {
    loaded = false;
    if (player) { try { await player.unload(); } catch (e) {} }
    video.removeAttribute('src'); video.load();
    $('stageEmpty').hidden = false;
    stopBtn.disabled = true;
    qualitySelect.disabled = audioSelect.disabled = textSelect.disabled = true;
    setInfo('Idle', '');
  }
  stopBtn.addEventListener('click', stopPlayback);

  async function play(url, clearKeys) {
    hideError();
    var p = ensurePlayer();
    if (!p) return;
    setLoading(true);
    setInfo('Loading', '');
    try {
      await p.unload().catch(function () {});
      p.configure({
        abr: { enabled: true },
        drm: { clearKeys: clearKeys || {} }
      });
      await p.load(url);
      loaded = true;
      $('stageEmpty').hidden = true;
      stopBtn.disabled = false;
      video.playbackRate = parseFloat($('speedSelect').value);
      populateTracks();
      rememberUrl(url);
      try { await video.play(); } catch (e) { /* autoplay policy: user can press play on the video */ }
      updateStreamInfo();
    } catch (error) {
      loaded = false;
      onPlayerError(error);
      $('stageEmpty').hidden = false;
    } finally {
      setLoading(false);
    }
  }

  $('playForm').addEventListener('submit', function (event) {
    event.preventDefault();
    var url = urlInput.value.trim();
    if (!url) { showError('Paste a stream link first.', 'The .mpd link goes in the top field — or press “Try a sample stream” to see it work.'); urlInput.focus(); return; }
    if (!/^https?:\/\//i.test(url)) { showError('That link does not look complete.', 'It should start with https:// (or http://) and point to a .mpd file.'); urlInput.focus(); return; }
    var parsed = refreshKeyStatus();
    if (parsed.errors.length) { showError('Fix the keys first.', parsed.errors.join(' ')); keysInput.focus(); return; }
    play(url, parsed.clearKeys);
  });

  $('sampleBtn').addEventListener('click', function () {
    urlInput.value = SAMPLE_URL;
    keysInput.value = '';
    refreshKeyStatus();
    play(SAMPLE_URL, {});
  });

  $('pasteBtn').addEventListener('click', async function () {
    try {
      var text = await navigator.clipboard.readText();
      if (text && text.trim()) { urlInput.value = text.trim(); urlInput.focus(); }
    } catch (e) {
      urlInput.focus();
      showError('The browser would not share the clipboard.', 'Click the link field and press Ctrl+V (or long-press and paste on mobile) instead.');
    }
  });
  $('clearBtn').addEventListener('click', function () {
    urlInput.value = ''; keysInput.value = '';
    refreshKeyStatus(); hideError(); urlInput.focus();
  });
  $('shareBtn').addEventListener('click', async function () {
    var url = urlInput.value.trim();
    if (!url) { showError('Paste a stream link first.', 'Then this button copies a link to this page with the stream prefilled. Keys are never included.'); return; }
    var share = location.origin + location.pathname + '?mpd=' + encodeURIComponent(url);
    try {
      await navigator.clipboard.writeText(share);
      setInfo('Link copied', 'stream link only — keys are not in it');
    } catch (e) {
      window.prompt('Copy this link (keys are not included):', share);
    }
  });

  /* Prefill from ?mpd= (and keys only when explicitly present in the link) */
  var params = new URLSearchParams(location.search);
  if (params.get('mpd')) urlInput.value = params.get('mpd');
  if (params.get('keys')) keysInput.value = params.get('keys');
  else if (params.get('kid') && params.get('key')) keysInput.value = params.get('kid') + ':' + params.get('key');
  refreshKeyStatus();
  renderRecent();
})();
