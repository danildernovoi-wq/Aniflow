import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { COLORS } from '../theme/colors';
import type { AnimeOnAudioTrack, AnimeOnResolved } from '../types/anime';
import type {
  AnimeOnLoginModalProps,
  AnimeOnStreamSnifferProps,
} from './AnimeOnSession.types';

const LOGIN_POLL_JS = `
(function() {
  if (window.__aniflowAoLoginPoll) return;
  window.__aniflowAoLoginPoll = true;
  var sent = false;
  function check() {
    if (sent) return;
    try {
      var rawAuth = window.localStorage && window.localStorage.getItem('auth-cache-v1');
      if (rawAuth) {
        var parsed = JSON.parse(rawAuth);
        if (parsed && parsed.user && parsed.user.id) {
          sent = true;
          var uLabel = parsed.user.username || parsed.user.email || 'Аккаунт AnimeOn';
          window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
            JSON.stringify({ type: 'animeon-auth', loggedIn: true, label: uLabel })
          );
          return;
        }
      }
      var el = document.querySelector('[aria-label^="Меню аккаунта"]');
      if (el) {
        sent = true;
        var label = el.getAttribute('aria-label') || 'Аккаунт AnimeOn';
        window.ReactNativeWebView && window.ReactNativeWebView.postMessage(
          JSON.stringify({ type: 'animeon-auth', loggedIn: true, label: label })
        );
      }
    } catch (e) {}
  }
  check();
  setInterval(check, 900);
})();
true;
`;

const SNIFFER_BEFORE_LOAD_JS = `
(function() {
  try { localStorage.setItem('preferredPlayerSource', 'animeon'); } catch (e) {}
  if (window.__aniflowAoHooked) return;
  window.__aniflowAoHooked = true;
  window.__aniflowAoResolvedEp = 0;

  function post(payload) {
    try {
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    } catch (e) {}
  }

  function extractReqEpisode(rawBody, url) {
    try {
      if (typeof rawBody === 'string' && rawBody) {
        var trimmed = rawBody.trim();
        if (trimmed.charAt(0) === '{') {
          var parsed = JSON.parse(trimmed);
          var jsonEp = Number(
            parsed && (
              parsed.episode ||
              parsed.episode_number ||
              parsed.episodeNumber ||
              parsed.ep ||
              parsed.number
            )
          );
          if (jsonEp > 0) return jsonEp;
        }
        var formMatch = rawBody.match(/(?:^|&)(?:episode|episode_number|ep)=(\\d+)/i);
        if (formMatch) return Number(formMatch[1]) || 0;
      } else if (rawBody && typeof URLSearchParams === 'function' && rawBody instanceof URLSearchParams) {
        var spEp = Number(rawBody.get('episode') || rawBody.get('episode_number') || rawBody.get('ep'));
        if (spEp > 0) return spEp;
      } else if (rawBody && typeof FormData === 'function' && rawBody instanceof FormData && typeof rawBody.get === 'function') {
        var fdEp = Number(rawBody.get('episode') || rawBody.get('episode_number') || rawBody.get('ep'));
        if (fdEp > 0) return fdEp;
      }
    } catch (e) {}
    try {
      if (typeof url === 'string' && url) {
        var urlMatch = url.match(/[?&](?:episode|ep)=(\\d+)/i);
        if (urlMatch) return Number(urlMatch[1]) || 0;
      }
    } catch (e) {}
    return 0;
  }

  function isBlockedMediaUrl(url) {
    if (window.__aniflowExpanded) return false;
    if (!url || typeof url !== 'string') return false;
    if (url.indexOf('/api/playback/') !== -1 || url.indexOf('animeon.cc/api/') !== -1) {
      return false;
    }
    return /\\.animeon\\.cloud\\//i.test(url);
  }

  try {
    var origMediaPlay = HTMLMediaElement.prototype.play;
    if (typeof origMediaPlay === 'function') {
      HTMLMediaElement.prototype.play = function() {
        if (!window.__aniflowExpanded) {
          try {
            this.muted = true;
            this.volume = 0;
            this.pause();
          } catch (e) {}
          return Promise.resolve();
        }
        return origMediaPlay.apply(this, arguments);
      };
    }
  } catch (e) {}

  function silenceAndReleaseVideos() {
    try {
      document.querySelectorAll('video, audio').forEach(function(v) {
        v.muted = true;
        v.volume = 0;
        v.pause();
      });
    } catch (e) {}
  }

  function handleResolvePayload(status, json, reqEp) {
    if (status >= 200 && status < 300 && json && typeof json.hls_url === 'string' && json.hls_url) {
      var epNum =
        Number(reqEp) ||
        Number(json.episode || json.episode_number || json.episodeNumber || json.ep) ||
        0;
      var targetEp = Number(window.__aniflowTargetEp) || 0;
      if (epNum > 0 && targetEp > 0 && epNum !== targetEp) {
        if (!window.__aniflowExpanded) silenceAndReleaseVideos();
        return;
      }
      var finalEp = epNum || targetEp || 0;
      window.__aniflowAoResolvedEp = finalEp;
      post({
        type: 'animeon-resolve',
        episode: finalEp,
        status: status,
        data: {
          hls_url: json.hls_url,
          audio_tracks: Array.isArray(json.audio_tracks) ? json.audio_tracks : [],
          default_audio_index: typeof json.default_audio_index === 'number' ? json.default_audio_index : 0,
          exp: typeof json.exp === 'number' ? json.exp : 0,
          episode_duration: typeof json.episode_duration === 'number' ? json.episode_duration : 0,
        },
      });
      if (!window.__aniflowExpanded) silenceAndReleaseVideos();
    } else if (status >= 400 && window.__aniflowExpanded) {
      post({
        type: 'animeon-resolve-error',
        episode: Number(reqEp) || 0,
        status: status || 0,
        code: (json && typeof json.error === 'string') ? json.error : '',
      });
    }
  }

  var origFetch = window.fetch;
  window.__aniflowOrigFetch = origFetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      var url = typeof input === 'string' ? input : (input && input.url ? String(input.url) : '');
      if (isBlockedMediaUrl(url)) {
        return Promise.resolve(new Response('', { status: 204 }));
      }
      var isInternalDirect = Boolean(init && init.__aniflowInternal);
      var isResolve = !isInternalDirect && url.indexOf('/api/playback/resolve') !== -1;
      var reqEp = isResolve ? extractReqEpisode(init && init.body, url) : 0;
      var p = origFetch.apply(this, arguments);
      if (isResolve) {
        p.then(function(resp) {
          try {
            var st = resp.status;
            resp.clone().json().then(function(data) {
              handleResolvePayload(st, data, reqEp);
            }).catch(function() {});
          } catch (e) {}
        }).catch(function() {});
      }
      return p;
    };
  }

  // Install fast direct in-WebView API resolver (bypasses 113 Next.js chunks & fragile DOM clicking!)
  window.__aniflowDirectEngine = (function() {
    var cachedToken = '';
    var cachedTokenExp = 0;
    var cachedFp = '';
    var fpRegisteredFor = '';
    var animeInfoCache = {};
    var activeRunId = 0;

    function parseJwtExp(tok) {
      try {
        var parts = String(tok || '').split('.');
        if (parts.length !== 3) return 0;
        var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        var j = JSON.parse(atob(b64));
        return typeof j.exp === 'number' ? j.exp : 0;
      } catch (e) {
        return 0;
      }
    }

    function rawFetch(url, opts) {
      var fn = window.__aniflowOrigFetch || window.fetch;
      var nextOpts = Object.assign({ credentials: 'include', __aniflowInternal: true }, opts || {});
      return fn.call(window, url, nextOpts);
    }

    async function ensureAccessToken(forceRefresh) {
      var nowSec = Math.floor(Date.now() / 1000);
      if (!forceRefresh && cachedToken && (!cachedTokenExp || cachedTokenExp - nowSec > 30)) {
        return { ok: true, token: cachedToken };
      }
      var headers = { 'Content-Type': 'application/json' };
      if (cachedToken) headers.Authorization = 'Bearer ' + cachedToken;
      var r = await rawFetch('/api/auth/session', {
        method: 'POST',
        headers: headers,
      });
      if (r.status === 401 || r.status === 403) {
        cachedToken = '';
        cachedTokenExp = 0;
        return { ok: false, authError: true };
      }
      if (!r.ok) {
        return { ok: false, authError: false };
      }
      var j = await r.json();
      var tok = (j && typeof j.access_token === 'string') ? j.access_token : '';
      if (!tok) {
        return { ok: false, authError: true };
      }
      cachedToken = tok;
      cachedTokenExp = parseJwtExp(tok) || (nowSec + 600);
      return { ok: true, token: tok };
    }

    function makeHexFp(forceNew) {
      if (!forceNew && cachedFp && cachedFp.length === 32) return cachedFp;
      try {
        if (!forceNew) {
          var saved = localStorage.getItem('animeon_fallback_fp_v1');
          if (saved && saved.length === 32) {
            cachedFp = saved;
            return saved;
          }
        }
      } catch (e) {}
      var bytes = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(bytes);
      } else {
        for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      var out = '';
      for (var k = 0; k < 16; k++) out += bytes[k].toString(16).padStart(2, '0');
      out = out.slice(0, 32);
      cachedFp = out;
      try { localStorage.setItem('animeon_fallback_fp_v1', out); } catch (e) {}
      return out;
    }

    async function ensureFpRegistered(token, forceNew) {
      var fp = makeHexFp(Boolean(forceNew));
      var regKey = fp + ':' + token.slice(-16);
      if (!forceNew && fpRegisteredFor === regKey) return fp;
      try {
        await rawFetch('/api/playback/register-fp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token,
          },
          body: JSON.stringify({ fp_hash: fp }),
        });
        fpRegisteredFor = regKey;
      } catch (e) {}
      return fp;
    }

    function normKey(s) {
      return String(s || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/_tv$/i, '')
        .replace(/[^a-zа-я0-9]+/gi, '');
    }

    async function ensureAnimeMeta(aoAnimeId, malId, pageUrl) {
      var lookupKey = String(malId || '').trim();
      if (!lookupKey && pageUrl) {
        var m = String(pageUrl).match(/\\/anime\\/([^/?#]+)/i);
        if (m) lookupKey = m[1];
      }
      if (lookupKey && animeInfoCache[lookupKey]) {
        return animeInfoCache[lookupKey];
      }
      if (aoAnimeId && !lookupKey) {
        return { id: aoAnimeId, translations: null };
      }
      if (!lookupKey) return { id: aoAnimeId || '', translations: null };
      try {
        var r = await rawFetch('/api/anime/' + encodeURIComponent(lookupKey), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        if (r.ok) {
          var j = await r.json();
          var meta = {
            id: (j && typeof j.id === 'string' && j.id) ? j.id : (aoAnimeId || ''),
            translations: (j && j.self_hosted && j.self_hosted.translations) ? j.self_hosted.translations : null,
          };
          animeInfoCache[lookupKey] = meta;
          return meta;
        }
      } catch (e) {}
      return { id: aoAnimeId || '', translations: null };
    }

    function pickBestTranslation(wanted, epList) {
      if (!Array.isArray(epList) || epList.length === 0) return wanted;
      if (epList.indexOf(wanted) !== -1) return wanted;
      var nw = normKey(wanted);
      if (nw) {
        for (var i = 0; i < epList.length; i++) {
          var cand = String(epList[i] || '');
          var nc = normKey(cand);
          if (nc && (nc === nw || nc.indexOf(nw) !== -1 || nw.indexOf(nc) !== -1)) {
            return cand;
          }
        }
      }
      return epList[0] || wanted;
    }

    async function resolveDirect(cfg) {
      var runId = ++activeRunId;
      var ep = Math.max(1, Math.floor(Number(cfg.episode) || 1));
      window.__aniflowTargetEp = ep;
      window.__aniflowExpanded = Boolean(cfg.expanded);
      if (cfg.expanded) return;

      post({ type: 'animeon-status', text: 'Запрос 1080p потока AnimeOn 2.0…' });

      try {
        var auth = await ensureAccessToken(false);
        if (runId !== activeRunId) return;
        if (!auth.ok) {
          if (auth.authError) {
            post({ type: 'animeon-login-required' });
          } else {
            post({ type: 'animeon-direct-fallback' });
          }
          return;
        }
        var token = auth.token;
        var fp = await ensureFpRegistered(token, false);
        if (runId !== activeRunId) return;

        var animeId = String(cfg.aoAnimeId || '').trim();
        var trName = String(cfg.trackName || '').trim();
        var meta = null;
        if (!animeId || !trName) {
          meta = await ensureAnimeMeta(animeId, cfg.malId, cfg.pageUrl);
          if (runId !== activeRunId) return;
          if (!animeId) animeId = meta.id;
        }
        if (!animeId) {
          post({ type: 'animeon-direct-fallback' });
          return;
        }
        if (meta && meta.translations && meta.translations[String(ep)]) {
          trName = pickBestTranslation(trName, meta.translations[String(ep)]);
        }

        async function callPlayback(tok, fpHash, translation) {
          return rawFetch('/api/playback/resolve', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Watch-FP': fpHash,
              Authorization: 'Bearer ' + tok,
            },
            body: JSON.stringify({
              anime_id: animeId,
              episode: ep,
              translation: translation,
              fresh: false,
              multiaudio: true,
              source: 'animeon',
            }),
          });
        }

        var res = await callPlayback(token, fp, trName);
        if (runId !== activeRunId) return;

        if (res.status === 403) {
          fp = await ensureFpRegistered(token, true);
          if (runId !== activeRunId) return;
          res = await callPlayback(token, fp, trName);
          if (runId !== activeRunId) return;
        }

        if (res.status === 401) {
          var refreshed = await ensureAccessToken(true);
          if (runId !== activeRunId) return;
          if (!refreshed.ok) {
            post({ type: 'animeon-login-required' });
            return;
          }
          token = refreshed.token;
          fp = await ensureFpRegistered(token, false);
          res = await callPlayback(token, fp, trName);
          if (runId !== activeRunId) return;
        }

        if (res.status === 404 && !meta) {
          meta = await ensureAnimeMeta(animeId, cfg.malId, cfg.pageUrl);
          if (runId !== activeRunId) return;
          if (meta && meta.id) animeId = meta.id;
          if (meta && meta.translations && meta.translations[String(ep)]) {
            var altTr = pickBestTranslation(trName, meta.translations[String(ep)]);
            if (altTr && altTr !== trName) {
              res = await callPlayback(token, fp, altTr);
              if (runId !== activeRunId) return;
            }
          }
        }

        if (res.status === 401) {
          post({ type: 'animeon-login-required' });
          return;
        }

        if (!res.ok) {
          post({
            type: 'animeon-resolve-error',
            episode: ep,
            status: res.status,
            code: 'http_' + res.status,
          });
          return;
        }

        var data = await res.json();
        if (runId !== activeRunId) return;
        if (data && typeof data.hls_url === 'string' && data.hls_url) {
          window.__aniflowAoResolvedEp = ep;
          post({
            type: 'animeon-resolve',
            episode: ep,
            status: 200,
            data: {
              hls_url: data.hls_url,
              audio_tracks: Array.isArray(data.audio_tracks) ? data.audio_tracks : [],
              default_audio_index: typeof data.default_audio_index === 'number' ? data.default_audio_index : 0,
              exp: typeof data.exp === 'number' ? data.exp : 0,
              episode_duration: typeof data.episode_duration === 'number' ? data.episode_duration : 0,
            },
          });
          return;
        }
        post({ type: 'animeon-direct-fallback' });
      } catch (err) {
        if (runId !== activeRunId) return;
        post({ type: 'animeon-direct-fallback' });
      }
    }

    return { resolveDirect: resolveDirect };
  })();
})();
true;
`;

function buildDirectInvokeJs(params: {
  aoAnimeId?: string;
  malId?: string;
  pageUrl: string;
  episode: number;
  trackName?: string;
  expanded: boolean;
  skipDirect?: boolean;
}): string {
  const payload = JSON.stringify({
    aoAnimeId: params.aoAnimeId || '',
    malId: params.malId || '',
    pageUrl: params.pageUrl || '',
    episode: Math.max(1, Math.floor(params.episode || 1)),
    trackName: params.trackName || '',
    expanded: Boolean(params.expanded),
    skipDirect: Boolean(params.skipDirect),
  });
  return `
(function() {
  var cfg = ${payload};
  window.__aniflowTargetEp = cfg.episode;
  window.__aniflowExpanded = cfg.expanded;
  if (!cfg.expanded && !cfg.skipDirect && window.__aniflowDirectEngine && typeof window.__aniflowDirectEngine.resolveDirect === 'function') {
    window.__aniflowDirectEngine.resolveDirect(cfg);
  }
})();
true;
`;
}

export const AnimeOnLoginModal: React.FC<AnimeOnLoginModalProps> = ({
  visible,
  onClose,
  onLoggedIn,
}) => {
  const reportedRef = useRef<boolean>(false);

  useEffect(() => {
    if (visible) {
      reportedRef.current = false;
    }
  }, [visible]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg?.type === 'animeon-auth' && msg.loggedIn && !reportedRef.current) {
        reportedRef.current = true;
        onLoggedIn(String(msg.label || 'Аккаунт AnimeOn'));
      }
    } catch {
      // Ignore unrelated WebView messages
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <View style={styles.header}>
          <TouchableOpacity style={styles.headerBtn} onPress={onClose}>
            <Text style={styles.headerBtnText}>← Закрыть</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Вход в AnimeOn</Text>
          <TouchableOpacity style={[styles.headerBtn, styles.headerBtnPrimary]} onPress={onClose}>
            <Text style={styles.headerBtnPrimaryText}>Готово</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.hintBar}>
          <Text style={styles.hintText}>
            Вход через Google в окне приложения может не работать — используй Email, Telegram или Discord.
          </Text>
        </View>

        <WebView
          source={{ uri: 'https://animeon.cc/' }}
          style={styles.webview}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          injectedJavaScript={LOGIN_POLL_JS}
          onMessage={handleMessage}
        />
      </View>
    </Modal>
  );
};

const LIGHTWEIGHT_AO_ORIGIN_URI = 'https://animeon.cc/robots.txt';

export const AnimeOnStreamSniffer: React.FC<AnimeOnStreamSnifferProps> = ({
  pageUrl,
  malId,
  aoAnimeId,
  trackName,
  episode,
  requestKey,
  active = true,
  expanded = false,
  onCloseExpanded,
  onStatus,
  onResolved,
  onError,
}) => {
  const webViewRef = useRef<any>(null);
  const loadedRef = useRef<boolean>(false);
  const doneRef = useRef<boolean>(false);
  const episodeRef = useRef<number>(episode);
  episodeRef.current = episode;
  const [useFullPageFallback, setUseFullPageFallback] = useState<boolean>(false);
  const useFullPageFallbackRef = useRef<boolean>(false);
  useFullPageFallbackRef.current = useFullPageFallback;
  const latestCfgRef = useRef({
    aoAnimeId,
    malId,
    pageUrl,
    episode,
    trackName,
    expanded,
    active,
    useFullPageFallback,
  });
  latestCfgRef.current = {
    aoAnimeId,
    malId,
    pageUrl,
    episode,
    trackName,
    expanded,
    active,
    useFullPageFallback,
  };

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    setUseFullPageFallback(false);
  }, [pageUrl, requestKey, episode]);

  const bootUri = useMemo(() => {
    if (!pageUrl) return '';
    if (expanded || useFullPageFallback) {
      const sep = pageUrl.includes('?') ? '&' : '?';
      return `${pageUrl}${sep}episode=${Math.max(1, Math.floor(episodeRef.current))}&source=animeon`;
    }
    // Tiny 200-byte static same-origin document: loads in ~80ms instead of 5MB 113-chunk Next.js bundle!
    return LIGHTWEIGHT_AO_ORIGIN_URI;
  }, [pageUrl, requestKey, expanded, useFullPageFallback]);

  useEffect(() => {
    loadedRef.current = false;
  }, [bootUri, requestKey]);

  // Trigger direct resolve whenever active/episode/trackName/requestKey changes on the warm WebView
  useEffect(() => {
    if (!pageUrl || !bootUri) return;
    if (!active) {
      doneRef.current = true;
      try {
        webViewRef.current?.injectJavaScript(
          `document.querySelectorAll('video, audio').forEach(function(v){try{v.muted=true;v.volume=0;v.pause();}catch(e){}}); true;`
        );
      } catch {}
      return;
    }

    doneRef.current = false;
    if (loadedRef.current) {
      try {
        webViewRef.current?.injectJavaScript(
          buildDirectInvokeJs({
            aoAnimeId,
            malId,
            pageUrl,
            episode,
            trackName,
            expanded,
            skipDirect: useFullPageFallback,
          })
        );
      } catch {}
    }

    const timeoutMs = expanded ? 120000 : useFullPageFallback ? 25000 : 12000;
    const timer = setTimeout(() => {
      if (!doneRef.current) {
        doneRef.current = true;
        onErrorRef.current('timeout');
      }
    }, timeoutMs);
    return () => clearTimeout(timer);
  }, [
    pageUrl,
    bootUri,
    aoAnimeId,
    malId,
    trackName,
    episode,
    requestKey,
    active,
    expanded,
    useFullPageFallback,
  ]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg?.type === 'animeon-status' && msg.text) {
        onStatusRef.current?.(String(msg.text));
      } else if (msg?.type === 'animeon-direct-fallback') {
        if (doneRef.current) return;
        if (!useFullPageFallbackRef.current && !expanded) {
          onStatusRef.current?.('Пробуем резервный запуск AnimeOn 2.0…');
          setUseFullPageFallback(true);
        } else {
          doneRef.current = true;
          onErrorRef.current('direct_failed');
        }
      } else if (msg?.type === 'animeon-resolve' && msg.data?.hls_url) {
        const msgEp = Number(msg.episode || 0);
        if (msgEp > 0 && msgEp !== episodeRef.current) {
          return;
        }
        if (doneRef.current) return;
        doneRef.current = true;
        const rawTracks: any[] = Array.isArray(msg.data.audio_tracks)
          ? msg.data.audio_tracks
          : [];
        const audioTracks: AnimeOnAudioTrack[] = rawTracks
          .filter((t) => t && (t.name || t.translation))
          .map((t, idx) => ({
            index: typeof t.index === 'number' ? t.index : idx,
            name: String(t.name || t.translation || `Дорожка ${idx + 1}`).trim(),
            lang: typeof t.lang === 'string' ? t.lang : undefined,
            translation: typeof t.translation === 'string' ? t.translation : undefined,
            isDefault: Boolean(t.default),
          }));
        const resolved: AnimeOnResolved = {
          hlsUrl: String(msg.data.hls_url),
          audioTracks,
          defaultAudioIndex:
            typeof msg.data.default_audio_index === 'number'
              ? msg.data.default_audio_index
              : 0,
          exp: typeof msg.data.exp === 'number' ? msg.data.exp : 0,
          durationSec:
            typeof msg.data.episode_duration === 'number' ? msg.data.episode_duration : 0,
        };
        onResolvedRef.current(resolved);
      } else if (msg?.type === 'animeon-login-required') {
        if (doneRef.current) return;
        doneRef.current = true;
        onErrorRef.current('login_required');
      } else if (msg?.type === 'animeon-resolve-error') {
        if (doneRef.current) return;
        if (msg.status === 401 || msg.status === 403 || msg.code === 'auth_required') {
          doneRef.current = true;
          onErrorRef.current('login_required');
        } else if (msg.status >= 400) {
          doneRef.current = true;
          onErrorRef.current(`http_${msg.status}`);
        }
      }
    } catch {
      // Ignore unrelated WebView messages
    }
  };

  if (!pageUrl || !bootUri) return null;

  const webViewEl = (
    <WebView
      ref={webViewRef}
      key={`ao-sniff-${bootUri}-${requestKey}`}
      source={{ uri: bootUri }}
      style={expanded ? styles.webview : styles.hiddenWebView}
      javaScriptEnabled
      domStorageEnabled
      sharedCookiesEnabled
      thirdPartyCookiesEnabled
      mediaPlaybackRequiresUserAction={false}
      allowsInlineMediaPlayback
      injectedJavaScriptBeforeContentLoaded={SNIFFER_BEFORE_LOAD_JS}
      injectedJavaScriptBeforeContentLoadedForMainFrameOnly
      onLoadEnd={() => {
        loadedRef.current = true;
        const cfg = latestCfgRef.current;
        if (!cfg.active) return;
        try {
          webViewRef.current?.injectJavaScript(SNIFFER_BEFORE_LOAD_JS);
          webViewRef.current?.injectJavaScript(
            buildDirectInvokeJs({
              aoAnimeId: cfg.aoAnimeId,
              malId: cfg.malId,
              pageUrl: cfg.pageUrl,
              episode: cfg.episode,
              trackName: cfg.trackName,
              expanded: cfg.expanded,
              skipDirect: cfg.useFullPageFallback,
            })
          );
        } catch {}
      }}
      onMessage={handleMessage}
    />
  );

  if (expanded) {
    return (
      <Modal visible animationType="slide" onRequestClose={onCloseExpanded}>
        <View style={styles.modalRoot}>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={onCloseExpanded}>
              <Text style={styles.headerBtnText}>← Назад в плеер</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle}>AnimeOn 2.0 • Серия {episode}</Text>
            <View style={{ width: 60 }} />
          </View>
          <View style={styles.hintBar}>
            <Text style={styles.hintText}>
              Выбери «AnimeOn 2.0» и нажми Play на нужной серии — AniFlow сам перехватит 1080p поток и вернёт тебя в плеер.
            </Text>
          </View>
          {webViewEl}
        </View>
      </Modal>
    );
  }

  return (
    <View pointerEvents="none" style={styles.hiddenSniffer}>
      {webViewEl}
    </View>
  );
};

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: Platform.OS === 'ios' ? 48 : 14,
    paddingBottom: 12,
    paddingHorizontal: 14,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '800',
  },
  headerBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  headerBtnText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  headerBtnPrimary: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  headerBtnPrimaryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  hintBar: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  hintText: {
    color: '#DDD6FE',
    fontSize: 12,
    lineHeight: 16,
  },
  webview: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  hiddenSniffer: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 64,
    height: 64,
    opacity: 0.01,
    overflow: 'hidden',
    zIndex: 0,
  },
  hiddenWebView: {
    width: 64,
    height: 64,
  },
});
