import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import { normalizeEmbedUrl } from '../utils/streamUrl';
import { EmbedSurfaceProps } from './EmbedSurface.types';

const SNIFFER_HOOK = `
(function() {
  if (window.__aniflowHooked) return;
  window.__aniflowHooked = true;

  var UA = navigator.userAgent;
  var origin = window.location.origin;
  var referer = window.location.href;
  var pageUrl = '';
  try { pageUrl = window.top.location.href; } catch (e) { pageUrl = document.referrer || ''; }

  var send = function(type, url) {
    if (!url) return;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: type, url: url, origin: origin, referer: referer, pageUrl: pageUrl, ua: UA
      }));
    } catch (e) {}
  };

  var classify = function(u) {
    if (!u || typeof u !== 'string') return null;
    var clean = u.split('?')[0];
    if (/\\.m3u8$/i.test(clean)) {
      if (/master|playlist/i.test(clean)) return 'hls-master';
      if (/index|variant|chunk/i.test(clean)) return 'hls-variant';
      return 'hls-master';
    }
    if (/\\.vtt$/i.test(clean)) return 'vtt';
    return null;
  };

  var rawFetch = window.fetch;
  if (rawFetch) {
    window.fetch = function(input, init) {
      var u = typeof input === 'string' ? input : (input && input.url);
      var t = classify(u);
      if (t) send(t, u);
      return rawFetch.apply(this, arguments);
    };
  }

  var rawOpen = XMLHttpRequest.prototype.open;
  var rawSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__aniflowUrl = typeof url === 'string' ? url : '';
    var t = classify(url);
    if (t) send(t, url);
    return rawOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function() {
    var xhr = this;
    var u = xhr.__aniflowUrl || '';
    if (u.indexOf('ajax/server?get=') !== -1) {
      xhr.addEventListener('load', function() {
        try {
          var j = JSON.parse(xhr.responseText);
          if (j && j.result && j.result.url) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'anikoto-embed',
              embedUrl: j.result.url
            }));
          }
        } catch (e) {}
      });
    }
    return rawSend.apply(this, arguments);
  };

  var attachObserver = function() {
    if (!document.documentElement) return;
    var obs = new MutationObserver(function(muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (!n || n.nodeType !== 1) continue;
          if (n.tagName === 'VIDEO') {
            var s = n.currentSrc || n.src;
            var t = classify(s);
            if (t) send(t, s);
          } else if (n.tagName === 'IFRAME' && n.src && /megaplay|vidtube|megacloud|vidplay|rabbit/i.test(n.src)) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'anikoto-embed',
              embedUrl: n.src
            }));
          }
        }
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
  } else {
    attachObserver();
  }

  function collectAnikotoSearch() {
    if (window.location.pathname.indexOf('/filter') !== 0) return;
    setTimeout(function() {
      var nameLinks = Array.prototype.slice.call(
        document.querySelectorAll('a.name.d-title[href*="/watch/"]')
      );
      var candidates = nameLinks.map(function(el) {
        var href = el.getAttribute('href') || '';
        try {
          href = new URL(href, window.location.origin).href;
        } catch (e) {}
        href = href.split('#')[0].split('?')[0].replace(/\\/ep-\\d+\\/?$/i, '');
        var titleEn = (el.textContent || '').trim();
        var titleJp = (el.getAttribute('data-jp') || '').trim();
        var card = el.closest('.item') || el.parentElement;
        var year = '';
        if (card) {
          var metaText = (card.textContent || '');
          var ym = metaText.match(/\\b(19\\d{2}|20\\d{2})\\b/);
          if (ym) year = ym[1];
        }
        return { baseUrl: href, titleEn: titleEn, titleJp: titleJp, year: year };
      }).filter(function(c) { return c.baseUrl.indexOf('/watch/') !== -1 && (c.titleEn || c.titleJp); });

      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'anikoto-search',
        candidates: candidates
      }));
    }, 900);
  }

  if (window.location.pathname.indexOf('/filter') !== 0 && window.performance && performance.getEntriesByType) {
    var seenPerf = {};
    var triedAutoPlay = 0;
    setInterval(function() {
      try {
        var entries = performance.getEntriesByType('resource') || [];
        for (var i = 0; i < entries.length; i++) {
          var ru = entries[i].name;
          if (!ru || seenPerf[ru]) continue;
          var rt = classify(ru);
          if (rt) {
            seenPerf[ru] = true;
            send(rt, ru);
          }
        }
        if (triedAutoPlay < 8) {
          triedAutoPlay++;
          var vids = document.querySelectorAll('video');
          for (var v = 0; v < vids.length; v++) {
            if (vids[v].paused && vids[v].play) {
              vids[v].muted = true;
              vids[v].play().catch(function() {});
            }
          }
          var playBtn = document.querySelector(
            '.jw-icon-display, .plyr__control--overlaid, .vjs-big-play-button, button[aria-label*="Play" i], .btn-play'
          );
          if (playBtn && playBtn.click) playBtn.click();
        }
      } catch (e) {}
    }, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', collectAnikotoSearch, { once: true });
  } else {
    collectAnikotoSearch();
  }
})();
true;
`;

export const EmbedSurface: React.FC<EmbedSurfaceProps> = ({
  uri,
  youtubeId,
  headers,
  initialPositionSec = 0,
  onProgress,
  onSnifferMessage,
  snifferMode = false,
}) => {
  const youtubeHtml = useMemo(() => {
    if (!youtubeId) return null;
    const startSec = Math.max(0, Math.floor(initialPositionSec || 0));
    return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
    #player { width: 100%; height: 100%; border: 0; }
  </style>
</head>
<body>
  <div id="player"></div>
  <script src="https://www.youtube.com/iframe_api"></script>
  <script>
    var player;
    function onYouTubeIframeAPIReady() {
      player = new YT.Player('player', {
        videoId: '${youtubeId}',
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          start: ${startSec}
        },
        events: {
          onReady: function() {
            setInterval(function() {
              if (player && typeof player.getCurrentTime === 'function' && window.ReactNativeWebView) {
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'yt-progress',
                  currentTime: player.getCurrentTime() || 0,
                  duration: player.getDuration() || 0
                }));
              }
            }, 250);
          }
        }
      });
    }
  </script>
</body>
</html>`;
  }, [youtubeId, initialPositionSec]);

  const handleMessage = (event: WebViewMessageEvent) => {
    const raw = event.nativeEvent.data;
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.type === 'yt-progress') {
        onProgress?.(Number(parsed.currentTime || 0), Number(parsed.duration || 0));
        return;
      }
      if (
        onSnifferMessage &&
        (parsed?.type === 'hls-master' ||
          parsed?.type === 'hls-variant' ||
          parsed?.type === 'vtt' ||
          parsed?.type === 'anikoto-search' ||
          parsed?.type === 'anikoto-embed')
      ) {
        onSnifferMessage(raw);
      }
    } catch {
      // Ignore non-JSON messages
    }
  };

  return (
    <View style={styles.container}>
      {youtubeHtml ? (
        <WebView
          originWhitelist={['*']}
          source={{
            html: youtubeHtml,
            baseUrl: 'https://www.youtube-nocookie.com',
          }}
          style={styles.webview}
          javaScriptEnabled
          domStorageEnabled
          allowsFullscreenVideo
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          onMessage={handleMessage}
        />
      ) : (
        <WebView
          originWhitelist={['*']}
          source={
            headers && Object.keys(headers).length > 0
              ? { uri: normalizeEmbedUrl(uri), headers }
              : { uri: normalizeEmbedUrl(uri) }
          }
          style={styles.webview}
          javaScriptEnabled
          domStorageEnabled
          allowsFullscreenVideo
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(req) => {
            const u = req.url || '';
            if (!/^(https?|about|blob|data):/i.test(u)) return false;
            if (/t\.me|telegram\.|nekostream\.site|pahe\.win/i.test(u)) return false;
            if (snifferMode && req.isTopFrame !== false && /^https?:/i.test(u)) {
              return /anikoto\.|megaplay\.|vidtube\.|megacloud\.|vidplay\.|rabbitstream\./i.test(u);
            }
            return true;
          }}
          injectedJavaScriptBeforeContentLoaded={snifferMode ? SNIFFER_HOOK : undefined}
          injectedJavaScriptForMainFrameOnly={snifferMode ? false : true}
          onMessage={handleMessage}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  webview: {
    flex: 1,
    backgroundColor: '#000000',
  },
});