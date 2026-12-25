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
  setInterval(check, 1200);
})();
true;
`;

const SNIFFER_BEFORE_LOAD_JS = `
(function() {
  try { localStorage.setItem('preferredPlayerSource', 'animeon'); } catch (e) {}
  if (window.__aniflowAoHooked) return;
  window.__aniflowAoHooked = true;
  window.__aniflowAoResolvedEp = 0;
  window.__aniflowEpConfirmedFor = 0;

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
    if (url.indexOf('/api/playback/resolve') !== -1 || url.indexOf('animeon.cc/api/') !== -1) {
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
    setTimeout(function() {
      if (window.__aniflowExpanded) return;
      try {
        document.querySelectorAll('video, audio').forEach(function(v) {
          v.muted = true;
          v.volume = 0;
          v.pause();
          v.removeAttribute('src');
          if (typeof v.load === 'function') v.load();
        });
      } catch (e) {}
    }, 250);
  }

  function handleResolvePayload(status, json, reqEp) {
    if (status >= 200 && status < 300 && json && typeof json.hls_url === 'string' && json.hls_url) {
      var epNum =
        Number(reqEp) ||
        Number(json.episode || json.episode_number || json.episodeNumber || json.ep) ||
        0;
      var targetEp = Number(window.__aniflowTargetEp) || 0;
      if (epNum > 0 && targetEp > 0 && epNum !== targetEp) {
        if (!window.__aniflowExpanded) {
          silenceAndReleaseVideos();
        }
        return;
      }
      if (
        epNum === 0 &&
        targetEp > 0 &&
        !window.__aniflowExpanded &&
        window.__aniflowEpConfirmedFor !== targetEp
      ) {
        silenceAndReleaseVideos();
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
      if (!window.__aniflowExpanded) {
        silenceAndReleaseVideos();
      }
    } else if (status >= 400) {
      post({
        type: 'animeon-resolve-error',
        episode: Number(reqEp) || 0,
        status: status || 0,
        code: (json && typeof json.error === 'string') ? json.error : '',
      });
    }
  }

  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      var url = typeof input === 'string' ? input : (input && input.url ? String(input.url) : '');
      if (isBlockedMediaUrl(url)) {
        return Promise.resolve(new Response('', { status: 204 }));
      }
      var isResolve = url.indexOf('/api/playback/resolve') !== -1;
      var reqEp = isResolve ? extractReqEpisode(init && init.body, url) : 0;
      if (isResolve) {
        post({ type: 'animeon-status', text: 'Запрос 1080p потока AnimeOn 2.0…' });
      }
      var p = origFetch.apply(this, arguments);
      if (isResolve) {
        p.then(function(resp) {
          try {
            var st = resp.status;
            resp.clone().json().then(function(data) {
              handleResolvePayload(st, data, reqEp);
            }).catch(function() {
              handleResolvePayload(st, null, reqEp);
            });
          } catch (e) {}
        }).catch(function() {
          post({ type: 'animeon-resolve-error', episode: reqEp, status: 0, code: 'network' });
        });
      }
      return p;
    };
  }

  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__aniflowAoUrl = typeof url === 'string' ? url : '';
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(body) {
    var xhr = this;
    if (isBlockedMediaUrl(xhr.__aniflowAoUrl)) {
      return;
    }
    if (xhr.__aniflowAoUrl && xhr.__aniflowAoUrl.indexOf('/api/playback/resolve') !== -1) {
      var reqEp = extractReqEpisode(body, xhr.__aniflowAoUrl);
      post({ type: 'animeon-status', text: 'Запрос 1080p потока AnimeOn 2.0…' });
      xhr.addEventListener('load', function() {
        try {
          var data = JSON.parse(xhr.responseText || '{}');
          handleResolvePayload(xhr.status, data, reqEp);
        } catch (e) {
          handleResolvePayload(xhr.status, null, reqEp);
        }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
true;
`;

function buildSnifferDriverBootJs(episode: number, isExpanded: boolean): string {
  const ep = Math.max(1, Math.floor(episode));
  return `
(function() {
  try { localStorage.setItem('preferredPlayerSource', 'animeon'); } catch (e) {}
  window.__aniflowTargetEp = ${ep};
  window.__aniflowExpanded = ${isExpanded ? 'true' : 'false'};

  if (typeof window.__aniflowSetTarget !== 'function') {
    window.__aniflowEpConfirmedFor = 0;
    window.__aniflowState = {
      startedAt: Date.now(),
      clickedEpFor: 0,
      clickedEpAt: 0,
      navigatedEp: 0,
      lastPlayClickAt: 0,
      sentLoginReq: false,
    };
    window.__aniflowSetTarget = function(nextEp, nextExpanded) {
      var cleanEp = Math.max(1, Math.floor(Number(nextEp) || 1));
      var changed = window.__aniflowTargetEp !== cleanEp;
      window.__aniflowTargetEp = cleanEp;
      window.__aniflowExpanded = Boolean(nextExpanded);
      if (changed) {
        window.__aniflowAoResolvedEp = 0;
        window.__aniflowEpConfirmedFor = 0;
        window.__aniflowState.startedAt = Date.now();
        window.__aniflowState.clickedEpFor = 0;
        window.__aniflowState.clickedEpAt = 0;
        window.__aniflowState.navigatedEp = 0;
        window.__aniflowState.lastPlayClickAt = 0;
        window.__aniflowState.sentLoginReq = false;
      }
    };
  } else {
    window.__aniflowSetTarget(${ep}, ${isExpanded ? 'true' : 'false'});
  }

  if (window.__aniflowAoDriverStarted) return;
  window.__aniflowAoDriverStarted = true;

  function post(payload) {
    try {
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    } catch (e) {}
  }

  function realClick(el) {
    if (!el) return;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    var opts = { bubbles: true, cancelable: true, view: window };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) {}
    try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (e) {}
    try { el.click(); } catch (e) {}
  }

  function findAoSourceButton() {
    var btns = document.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var compact = (btns[i].textContent || '').replace(/\\s+/g, '');
      if (compact === 'AnimeOn2.0' || /^AnimeOn2\\.0/i.test(compact)) {
        return btns[i];
      }
    }
    return null;
  }

  function findEpisodeButton(targetEp) {
    var exact = document.querySelector('button[data-episode="' + targetEp + '"]');
    if (exact) return exact;
    var ariaExact = document.querySelector('button[aria-label="Серия ' + targetEp + '"]');
    if (ariaExact) return ariaExact;
    var ariaPrefix = document.querySelector('button[aria-label^="Серия ' + targetEp + ' "]');
    if (ariaPrefix) return ariaPrefix;
    return null;
  }

  function isEpisodeButtonActive(btn) {
    if (!btn) return false;
    if (btn.getAttribute('aria-pressed') === 'true') return true;
    if (btn.getAttribute('aria-current') === 'true') return true;
    if (btn.getAttribute('data-active') === 'true') return true;
    return /(?:^|\\s)bg-primary(?:\\s|$|\\/)/.test(String(btn.className || ''));
  }

  function findPosterOverlay() {
    var divs = document.querySelectorAll('div.cursor-pointer');
    for (var i = 0; i < divs.length; i++) {
      var d = divs[i];
      var cls = String(d.className || '');
      if (cls.indexOf('inset-0') === -1) continue;
      var txt = d.textContent || '';
      if (d.querySelector('.rounded-full.bg-primary') || /\\d+\\s*эпизод/i.test(txt)) {
        return d;
      }
    }
    var playCircle = document.querySelector('.aspect-video .rounded-full.bg-primary');
    if (playCircle) {
      return playCircle.closest('div.cursor-pointer') || playCircle;
    }
    return null;
  }

  function parseOverlayEpisode(overlay) {
    if (!overlay) return 0;
    var m = (overlay.textContent || '').match(/(\\d+)\\s*эпизод/i);
    return m ? Number(m[1]) || 0 : 0;
  }

  post({ type: 'animeon-status', text: 'Подключаем AnimeOn 2.0 (1080p)…' });

  setInterval(function() {
    if (window.__aniflowExpanded) return;
    try {
      document.querySelectorAll('video, audio').forEach(function(v) {
        v.muted = true;
        v.volume = 0;
        if (!v.paused) v.pause();
      });
    } catch (e) {}
    var targetEp = Number(window.__aniflowTargetEp) || 1;
    if (window.__aniflowAoResolvedEp === targetEp) return;

    var st = window.__aniflowState;
    var elapsed = Date.now() - st.startedAt;

    try {
      // Step A: Definitive AnimeOn 2.0 source & auth check (from real 5402.js bundle)
      var aoBtn = findAoSourceButton();
      if (aoBtn) {
        var aoAria = (aoBtn.getAttribute('aria-label') || '').toLowerCase();
        if (aoAria.indexOf('войдите') !== -1 && elapsed > 4000) {
          if (!st.sentLoginReq) {
            st.sentLoginReq = true;
            post({ type: 'animeon-login-required' });
          }
          return;
        }
        if (aoBtn.getAttribute('aria-pressed') !== 'true') {
          post({ type: 'animeon-status', text: 'Выбираем плеер AnimeOn 2.0…' });
          realClick(aoBtn);
          return;
        }
      }

      // Step B: Select and confirm exact episode via data-episode before allowing overlay click
      var epBtn = findEpisodeButton(targetEp);
      var overlay = findPosterOverlay();
      var overlayEp = parseOverlayEpisode(overlay);

      if (epBtn) {
        if (
          overlayEp === targetEp ||
          (st.clickedEpFor === targetEp &&
            (isEpisodeButtonActive(epBtn) ||
              (Date.now() - st.clickedEpAt >= 450 && (overlayEp === 0 || overlayEp === targetEp))))
        ) {
          window.__aniflowEpConfirmedFor = targetEp;
        } else if (
          st.clickedEpFor !== targetEp ||
          (Date.now() - st.clickedEpAt >= 1800 && overlayEp !== targetEp && !isEpisodeButtonActive(epBtn))
        ) {
          st.clickedEpFor = targetEp;
          st.clickedEpAt = Date.now();
          window.__aniflowEpConfirmedFor = 0;
          post({ type: 'animeon-status', text: 'Выбираем серию ' + targetEp + '…' });
          realClick(epBtn);
          return;
        } else {
          return;
        }
      } else {
        if (document.querySelector('button[data-episode]') && st.navigatedEp !== targetEp) {
          st.navigatedEp = targetEp;
          window.__aniflowEpConfirmedFor = 0;
          post({ type: 'animeon-status', text: 'Переходим к серии ' + targetEp + '…' });
          window.location.assign(window.location.pathname + '?episode=' + targetEp + '&source=animeon');
          return;
        }
        if (overlayEp === targetEp) {
          window.__aniflowEpConfirmedFor = targetEp;
        } else if (overlayEp === 0 && !document.querySelector('button[data-episode]') && elapsed >= 1500) {
          window.__aniflowEpConfirmedFor = targetEp;
        }
      }

      // Step C: Click poster overlay div only after target episode is confirmed
      if (overlay && window.__aniflowEpConfirmedFor === targetEp) {
        if (overlayEp > 0 && overlayEp !== targetEp && epBtn) {
          window.__aniflowEpConfirmedFor = 0;
          st.clickedEpFor = targetEp;
          st.clickedEpAt = Date.now();
          realClick(epBtn);
          return;
        }
        if (Date.now() - st.lastPlayClickAt > 1600) {
          st.lastPlayClickAt = Date.now();
          post({ type: 'animeon-status', text: 'Запускаем 1080p поток…' });
          realClick(overlay);
        }
      }
    } catch (e) {}
  }, 250);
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

export const AnimeOnStreamSniffer: React.FC<AnimeOnStreamSnifferProps> = ({
  pageUrl,
  episode,
  requestKey,
  expanded = false,
  onCloseExpanded,
  onStatus,
  onResolved,
  onError,
}) => {
  const webViewRef = useRef<any>(null);
  const doneRef = useRef<boolean>(false);
  const episodeRef = useRef<number>(episode);
  const mountedKeyRef = useRef<string>('');
  episodeRef.current = episode;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [bootUri, setBootUri] = useState<string>('');

  // Only reload the WebView when pageUrl or requestKey changes — episode changes happen in-place!
  useEffect(() => {
    if (!pageUrl) {
      setBootUri('');
      return;
    }
    const sep = pageUrl.includes('?') ? '&' : '?';
    const nextBoot = `${pageUrl}${sep}episode=${Math.max(1, Math.floor(episodeRef.current))}&source=animeon`;
    mountedKeyRef.current = `${pageUrl}:${requestKey}`;
    setBootUri(nextBoot);
  }, [pageUrl, requestKey]);

  const driverBootJs = useMemo(
    () => buildSnifferDriverBootJs(episodeRef.current, expanded),
    // Rebuild only when pageUrl/requestKey mounts a fresh WebView; episode updates go via injectJavaScript
    [pageUrl, requestKey]
  );

  // Per-episode timeout + in-place episode switching on the already-warm WebView
  useEffect(() => {
    if (!pageUrl || !bootUri) return;
    doneRef.current = false;
    const ep = Math.max(1, Math.floor(episode));
    try {
      webViewRef.current?.injectJavaScript(
        `window.__aniflowSetTarget && window.__aniflowSetTarget(${ep}, ${expanded ? 'true' : 'false'}); true;`
      );
    } catch {}

    const timeoutMs = expanded ? 120000 : 28000;
    const timer = setTimeout(() => {
      if (!doneRef.current) {
        doneRef.current = true;
        onErrorRef.current('timeout');
      }
    }, timeoutMs);
    return () => clearTimeout(timer);
  }, [pageUrl, bootUri, episode, requestKey, expanded]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg?.type === 'animeon-status' && msg.text) {
        onStatusRef.current?.(String(msg.text));
      } else if (msg?.type === 'animeon-resolve' && msg.data?.hls_url) {
        const msgEp = Number(msg.episode || 0);
        if (msgEp > 0 && msgEp !== episodeRef.current) {
          // Ignore stale episode response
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
      key={`ao-sniff-${pageUrl}-${requestKey}`}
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
      injectedJavaScript={driverBootJs}
      onLoadEnd={() => {
        try {
          webViewRef.current?.injectJavaScript(SNIFFER_BEFORE_LOAD_JS);
          webViewRef.current?.injectJavaScript(
            buildSnifferDriverBootJs(episodeRef.current, expanded)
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
  // On-screen behind the opaque black <VideoSurface> so Android Chromium does NOT throttle timers/lazy chunks
  hiddenSniffer: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 360,
    height: 640,
    opacity: 0.01,
    overflow: 'hidden',
    zIndex: 0,
  },
  hiddenWebView: {
    width: 360,
    height: 640,
  },
});
