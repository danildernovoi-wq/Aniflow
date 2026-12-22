import React, { useEffect, useMemo, useRef } from 'react';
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
  setInterval(check, 1500);
})();
true;
`;

const SNIFFER_BEFORE_LOAD_JS = `
(function() {
  if (window.__aniflowAoHooked) return;
  window.__aniflowAoHooked = true;
  window.__aniflowAoResolved = false;

  function post(payload) {
    try {
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    } catch (e) {}
  }

  function handleResolvePayload(status, json) {
    if (status >= 200 && status < 300 && json && typeof json.hls_url === 'string' && json.hls_url) {
      window.__aniflowAoResolved = true;
      post({
        type: 'animeon-resolve',
        status: status,
        data: {
          hls_url: json.hls_url,
          audio_tracks: Array.isArray(json.audio_tracks) ? json.audio_tracks : [],
          default_audio_index: typeof json.default_audio_index === 'number' ? json.default_audio_index : 0,
          exp: typeof json.exp === 'number' ? json.exp : 0,
          episode_duration: typeof json.episode_duration === 'number' ? json.episode_duration : 0,
        },
      });
      try {
        document.querySelectorAll('video').forEach(function(v) {
          v.muted = true;
          v.pause();
        });
      } catch (e) {}
    } else {
      post({
        type: 'animeon-resolve-error',
        status: status || 0,
        code: (json && typeof json.error === 'string') ? json.error : '',
      });
    }
  }

  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      var url = typeof input === 'string' ? input : (input && input.url ? String(input.url) : '');
      var isResolve = url.indexOf('/api/playback/resolve') !== -1;
      var p = origFetch.apply(this, arguments);
      if (isResolve) {
        p.then(function(resp) {
          try {
            var st = resp.status;
            resp.clone().json().then(function(data) {
              handleResolvePayload(st, data);
            }).catch(function() {
              handleResolvePayload(st, null);
            });
          } catch (e) {}
        }).catch(function() {
          post({ type: 'animeon-resolve-error', status: 0, code: 'network' });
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
  XMLHttpRequest.prototype.send = function() {
    var xhr = this;
    if (xhr.__aniflowAoUrl && xhr.__aniflowAoUrl.indexOf('/api/playback/resolve') !== -1) {
      xhr.addEventListener('load', function() {
        try {
          var data = JSON.parse(xhr.responseText || '{}');
          handleResolvePayload(xhr.status, data);
        } catch (e) {
          handleResolvePayload(xhr.status, null);
        }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
true;
`;

function buildSnifferDriverJs(episode: number): string {
  const ep = Math.max(1, Math.floor(episode));
  return `
(function() {
  if (window.__aniflowAoDriverStarted) return;
  window.__aniflowAoDriverStarted = true;
  var targetEp = ${ep};
  var startedAt = Date.now();
  var clickedEp = false;
  var clickedPlay = false;
  var sentLoginReq = false;

  function post(payload) {
    try {
      window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    } catch (e) {}
  }

  function silenceVideos() {
    try {
      var vids = document.querySelectorAll('video');
      for (var i = 0; i < vids.length; i++) {
        vids[i].muted = true;
        vids[i].pause();
      }
    } catch (e) {}
  }

  function findButtonByExactText(txt) {
    var btns = document.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || '').trim();
      if (t === txt) return btns[i];
    }
    return null;
  }

  function findEpisodeButton() {
    var exact = document.querySelector('button[aria-label="Серия ' + targetEp + '"]');
    if (exact) return exact;
    var btns = document.querySelectorAll('button');
    var epStr = String(targetEp);
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || '').trim();
      if (t === epStr) {
        var aria = (btns[i].getAttribute('aria-label') || '');
        if (!aria || aria.indexOf('Серия') !== -1 || aria.indexOf('эпизод') !== -1) {
          return btns[i];
        }
      }
    }
    return null;
  }

  function findPlayButton() {
    var btns = document.querySelectorAll('button');
    var re = /смотреть|продолжить|воспроизвести/i;
    for (var i = 0; i < btns.length; i++) {
      var aria = btns[i].getAttribute('aria-label') || '';
      var t = (btns[i].textContent || '').trim();
      if (re.test(aria) || re.test(t)) return btns[i];
    }
    return null;
  }

  var timer = setInterval(function() {
    if (window.__aniflowAoResolved) {
      silenceVideos();
      return;
    }

    if (Date.now() - startedAt > 25000) {
      clearInterval(timer);
      return;
    }

    try {
      var hasAccount = Boolean(document.querySelector('[aria-label^="Меню аккаунта"]'));
      var loginBtn = findButtonByExactText('Войти');
      if (loginBtn && !hasAccount && Date.now() - startedAt > 2100) {
        if (!sentLoginReq) {
          sentLoginReq = true;
          post({ type: 'animeon-login-required' });
        }
        clearInterval(timer);
        return;
      }

      var aoBtn = findButtonByExactText('AnimeOn 2.0');
      if (aoBtn && aoBtn.getAttribute('aria-pressed') !== 'true') {
        aoBtn.click();
        return;
      }

      if (!clickedEp) {
        var epBtn = findEpisodeButton();
        if (epBtn) {
          clickedEp = true;
          epBtn.click();
          return;
        }
      }

      if (!clickedPlay && Date.now() - startedAt > 3000) {
        var playBtn = findPlayButton();
        if (playBtn) {
          clickedPlay = true;
          playBtn.click();
        } else {
          var v = document.querySelector('video');
          if (v && typeof v.play === 'function') {
            clickedPlay = true;
            v.muted = true;
            var pr = v.play();
            if (pr && pr.catch) pr.catch(function() {});
          }
        }
      }
    } catch (e) {}
  }, 700);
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
  onResolved,
  onError,
}) => {
  const doneRef = useRef<boolean>(false);
  const driverJs = useMemo(() => buildSnifferDriverJs(episode), [episode]);

  useEffect(() => {
    doneRef.current = false;
    const timer = setTimeout(() => {
      if (!doneRef.current) {
        doneRef.current = true;
        onError('timeout');
      }
    }, 25000);
    return () => clearTimeout(timer);
  }, [pageUrl, episode, requestKey, onError]);

  const handleMessage = (event: WebViewMessageEvent) => {
    if (doneRef.current) return;
    try {
      const msg = JSON.parse(event.nativeEvent.data || '{}');
      if (msg?.type === 'animeon-resolve' && msg.data?.hls_url) {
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
        onResolved(resolved);
      } else if (msg?.type === 'animeon-login-required') {
        doneRef.current = true;
        onError('login_required');
      } else if (msg?.type === 'animeon-resolve-error') {
        if (msg.status === 401 || msg.status === 403 || msg.code === 'auth_required') {
          doneRef.current = true;
          onError('login_required');
        } else if (msg.status >= 400) {
          doneRef.current = true;
          onError(`http_${msg.status}`);
        }
      }
    } catch {
      // Ignore unrelated WebView messages
    }
  };

  if (!pageUrl) return null;

  return (
    <View pointerEvents="none" style={styles.hiddenSniffer}>
      <WebView
        key={`ao-sniff-${requestKey}`}
        source={{ uri: pageUrl }}
        style={styles.hiddenWebView}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        mediaPlaybackRequiresUserAction={false}
        injectedJavaScriptBeforeContentLoaded={SNIFFER_BEFORE_LOAD_JS}
        injectedJavaScript={driverJs}
        onMessage={handleMessage}
      />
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
    width: 2,
    height: 2,
    opacity: 0.01,
    overflow: 'hidden',
    left: 0,
    top: 0,
  },
  hiddenWebView: {
    width: 2,
    height: 2,
  },
});
