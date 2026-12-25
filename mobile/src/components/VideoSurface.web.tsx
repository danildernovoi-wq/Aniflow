import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  EmbeddedAudioTrack,
  VideoSurfaceHandle,
  VideoSurfaceProps,
} from './VideoSurface.types';
import { Anime4kWebGl2Upscaler } from '../utils/anime4kWebGl2';

const HLS_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js',
  'https://unpkg.com/hls.js@1/dist/hls.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.17/hls.min.js',
];

let hlsLoaderPromise: Promise<any> | null = null;

function loadScriptOnce(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    const timer = setTimeout(() => {
      script.remove();
      resolve(false);
    }, 8000);
    script.onload = () => {
      clearTimeout(timer);
      resolve(true);
    };
    script.onerror = () => {
      clearTimeout(timer);
      script.remove();
      resolve(false);
    };
    document.head.appendChild(script);
  });
}

function loadHlsJs(): Promise<any> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const w = window as any;
  if (w.Hls) return Promise.resolve(w.Hls);
  if (!hlsLoaderPromise) {
    hlsLoaderPromise = (async () => {
      for (const cdnUrl of HLS_CDN_URLS) {
        const ok = await loadScriptOnce(cdnUrl);
        if (ok && (window as any).Hls) {
          return (window as any).Hls;
        }
      }
      // Reset so next playback attempt can retry loading hls.js
      hlsLoaderPromise = null;
      return null;
    })();
  }
  return hlsLoaderPromise;
}

function isHlsStreamUri(url: string): boolean {
  if (/\.m3u8(\?|#|$)/i.test(url)) return true;
  if (/[?&]hls=1(?:&|$)/i.test(url)) return true;
  if (/\/hls\//i.test(url) || /libria\.fun/i.test(url)) return true;
  if (url.includes('/api/proxy?')) {
    try {
      const decoded = decodeURIComponent(url);
      if (/\.m3u8(\?|#|$)/i.test(decoded)) return true;
      return false;
    } catch {
      return /m3u8/i.test(url);
    }
  }
  return false;
}

function getSortedUniqueHeights(hls: any): number[] {
  if (!hls || !Array.isArray(hls.levels)) return [];
  const set = new Set<number>();
  for (const lvl of hls.levels) {
    const h = Number(lvl?.height || 0);
    if (h > 0) set.add(h);
  }
  return Array.from(set).sort((a, b) => b - a);
}

function findBestLevelIndex(hls: any, targetHeight: number): number {
  const levels = Array.isArray(hls?.levels) ? hls.levels : [];
  if (levels.length === 0) return -1;
  let exactIdx = -1;
  let exactBw = -1;
  let leqIdx = -1;
  let leqH = -1;
  let leqBw = -1;
  let bestIdx = 0;
  let bestH = -1;
  let bestBw = -1;

  levels.forEach((lvl: any, idx: number) => {
    const h = Number(lvl?.height || 0);
    const bw = Number(lvl?.bitrate || 0);
    if (h === targetHeight && bw > exactBw) {
      exactIdx = idx;
      exactBw = bw;
    }
    if (h > 0 && h <= targetHeight && (h > leqH || (h === leqH && bw > leqBw))) {
      leqIdx = idx;
      leqH = h;
      leqBw = bw;
    }
    if (h > bestH || (h === bestH && bw > bestBw)) {
      bestIdx = idx;
      bestH = h;
      bestBw = bw;
    }
  });

  if (exactIdx !== -1) return exactIdx;
  if (leqIdx !== -1) return leqIdx;
  return bestIdx;
}

function applyHlsQuality(hls: any, mode: 'auto' | number): number | null {
  if (!hls || !Array.isArray(hls.levels) || hls.levels.length === 0) return null;
  if (mode === 'auto') {
    hls.autoLevelCapping = -1;
    hls.loadLevel = -1;
    hls.nextLevel = -1;
    hls.currentLevel = -1;
    const cur = hls.levels[hls.currentLevel];
    return cur?.height ? Number(cur.height) : null;
  }
  const bestIdx = findBestLevelIndex(hls, mode);
  if (bestIdx >= 0) {
    // Hard-lock ABR off so poor Wi-Fi never silently drops resolution
    hls.autoLevelCapping = bestIdx;
    hls.startLevel = bestIdx;
    hls.loadLevel = bestIdx;
    hls.nextLevel = bestIdx;
    hls.currentLevel = bestIdx;
    const chosen = hls.levels[bestIdx];
    return chosen?.height ? Number(chosen.height) : null;
  }
  return null;
}

export const VideoSurface = forwardRef<VideoSurfaceHandle, VideoSurfaceProps>(
  (
    {
      uri,
      contentType = 'auto',
      playing,
      playbackRate,
      preferredQuality = 1080,
      initialPositionSec = 0,
      upscaleMode = 'eco',
      onUpscaleStatusChange,
      onProgress,
      onReady,
      onBufferingChange,
      onEnded,
      onError,
      onQualitiesChanged,
    },
    ref
  ) => {
    const videoRef = useRef<any>(null);
    const canvasRef = useRef<any>(null);
    const upscalerRef = useRef<Anime4kWebGl2Upscaler | null>(null);
    const lastUpscalerUriRef = useRef<string>('');
    const [upscaleCanvasActive, setUpscaleCanvasActive] = useState<boolean>(false);
    const onUpscaleStatusChangeRef = useRef(onUpscaleStatusChange);
    onUpscaleStatusChangeRef.current = onUpscaleStatusChange;
    const hlsInstanceRef = useRef<any>(null);
    const preferredQualityRef = useRef<'auto' | number>(preferredQuality);
    preferredQualityRef.current = preferredQuality;
    const onQualitiesChangedRef = useRef(onQualitiesChanged);
    onQualitiesChangedRef.current = onQualitiesChanged;
    const knownHeightsRef = useRef<number[]>([]);
    const pendingInitialSeekRef = useRef<number>(initialPositionSec);
    const usingHlsJsRef = useRef<boolean>(false);
    const mediaRecoveredRef = useRef<boolean>(false);
    const networkRetryRef = useRef<number>(0);

    useEffect(() => {
      pendingInitialSeekRef.current = initialPositionSec;
    }, [uri, initialPositionSec]);

    useImperativeHandle(ref, () => ({
      seekTo: (seconds: number) => {
        const el = videoRef.current;
        if (el && Number.isFinite(seconds)) {
          el.currentTime = Math.max(0, seconds);
        }
      },
      getCurrentTime: () => {
        return Number(videoRef.current?.currentTime || 0);
      },
    }));

    useEffect(() => {
      const el = videoRef.current;
      if (!el) return;
      el.preservesPitch = true;
      el.mozPreservesPitch = true;
      el.webkitPreservesPitch = true;
      el.playbackRate = playbackRate || 1;
    }, [playbackRate]);

    useEffect(() => {
      if (hlsInstanceRef.current) {
        const activeH = applyHlsQuality(hlsInstanceRef.current, preferredQuality);
        const heights = knownHeightsRef.current;
        if (heights.length > 0) {
          onQualitiesChangedRef.current?.({ heights, activeHeight: activeH });
        }
      }
    }, [preferredQuality]);

    useEffect(() => {
      const el = videoRef.current;
      if (!el || !uri) return;
      let hlsInstance: any = null;
      let cancelled = false;
      mediaRecoveredRef.current = false;
      networkRetryRef.current = 0;
      knownHeightsRef.current = [];

      const useHls =
        contentType === 'hls'
          ? true
          : contentType === 'progressive'
            ? false
            : isHlsStreamUri(uri);
      if (useHls) {
        usingHlsJsRef.current = true;
        loadHlsJs().then((Hls) => {
          if (cancelled || !videoRef.current) return;
          if (Hls && Hls.isSupported()) {
            hlsInstance = new Hls({
              enableWorker: true,
              capLevelToPlayerSize: false,
              manifestLoadingMaxRetry: 3,
              levelLoadingMaxRetry: 3,
              fragLoadingMaxRetry: 4,
            });
            hlsInstanceRef.current = hlsInstance;
            hlsInstance.loadSource(uri);
            hlsInstance.attachMedia(el);
            hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
              networkRetryRef.current = 0;
              const heights = getSortedUniqueHeights(hlsInstance);
              knownHeightsRef.current = heights;
              const activeH = applyHlsQuality(hlsInstance, preferredQualityRef.current);
              if (heights.length > 0) {
                onQualitiesChangedRef.current?.({
                  heights,
                  activeHeight: activeH ?? heights[0] ?? null,
                });
              }
            });
            hlsInstance.on(Hls.Events.LEVEL_SWITCHED, (_ev: any, data: any) => {
              const lvl = hlsInstance.levels?.[data?.level];
              const h = Number(lvl?.height || 0) || null;
              const heights =
                knownHeightsRef.current.length > 0
                  ? knownHeightsRef.current
                  : getSortedUniqueHeights(hlsInstance);
              knownHeightsRef.current = heights;
              onQualitiesChangedRef.current?.({ heights, activeHeight: h });
            });
            hlsInstance.on(Hls.Events.ERROR, (_ev: any, data: any) => {
              if (data?.fatal) {
                if (
                  data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                  networkRetryRef.current < 2
                ) {
                  networkRetryRef.current += 1;
                  try {
                    hlsInstance.startLoad();
                    return;
                  } catch {}
                }
                if (
                  data.type === Hls.ErrorTypes.MEDIA_ERROR &&
                  !mediaRecoveredRef.current
                ) {
                  mediaRecoveredRef.current = true;
                  hlsInstance.recoverMediaError();
                  return;
                }
                onBufferingChange?.(false);
                onError('Ошибка загрузки HLS-потока (.m3u8).');
              }
            });
          } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
            // Native HLS (Safari / iOS)
            usingHlsJsRef.current = false;
            el.src = uri;
          } else {
            onBufferingChange?.(false);
            onError('Не удалось загрузить HLS-плеер (hls.js). Проверьте подключение к интернету.');
          }
        });
      } else {
        usingHlsJsRef.current = false;
        el.src = uri;
      }

      return () => {
        cancelled = true;
        if (hlsInstanceRef.current === hlsInstance) {
          hlsInstanceRef.current = null;
        }
        if (hlsInstance) {
          try {
            hlsInstance.detachMedia();
          } catch {}
          if (typeof hlsInstance.destroy === 'function') {
            hlsInstance.destroy();
          }
        }
      };
    }, [uri, contentType]);

    useEffect(() => {
      const el = videoRef.current;
      if (!el) return;
      if (playing) {
        const p = el.play?.();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      } else {
        el.pause?.();
      }
    }, [playing, uri]);

    useEffect(() => {
      const videoEl = videoRef.current;
      const canvasEl = canvasRef.current;
      if (upscaleMode === 'off' || !videoEl || !canvasEl || !uri) {
        upscalerRef.current?.setMode('off');
        setUpscaleCanvasActive(false);
        onUpscaleStatusChangeRef.current?.({ active: false, outputHeight: null });
        return;
      }
      if (!upscalerRef.current) {
        upscalerRef.current = new Anime4kWebGl2Upscaler(videoEl, canvasEl, (info) => {
          setUpscaleCanvasActive(info.active);
          onUpscaleStatusChangeRef.current?.(info);
        });
      }
      if (lastUpscalerUriRef.current !== uri) {
        lastUpscalerUriRef.current = uri;
        upscalerRef.current.resetForNewSource();
      }
      upscalerRef.current.setMode(upscaleMode);
      if (Number(videoEl.readyState || 0) >= 2) {
        upscalerRef.current.renderOnce();
      }
    }, [upscaleMode, uri]);

    useEffect(() => {
      return () => {
        if (upscalerRef.current) {
          upscalerRef.current.destroy();
          upscalerRef.current = null;
        }
      };
    }, []);

    return (
      <View style={styles.container}>
        {React.createElement('video', {
          ref: videoRef,
          playsInline: true,
          crossOrigin: 'anonymous',
          style: {
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            backgroundColor: '#000000',
            opacity: upscaleCanvasActive ? 0 : 1,
          },
          onLoadedMetadata: (e: any) => {
            const el = e.currentTarget;
            el.preservesPitch = true;
            el.mozPreservesPitch = true;
            el.webkitPreservesPitch = true;
            el.playbackRate = playbackRate || 1;
            const vh = Number(el.videoHeight || 0);
            if (vh > 0 && knownHeightsRef.current.length === 0) {
              knownHeightsRef.current = [vh];
              onQualitiesChangedRef.current?.({ heights: [vh], activeHeight: vh });
            }
            if (pendingInitialSeekRef.current > 0.5) {
              el.currentTime = pendingInitialSeekRef.current;
              pendingInitialSeekRef.current = 0;
            }
            const embedded: EmbeddedAudioTrack[] = [];
            onReady(Number(el.duration || 0), embedded);
            onBufferingChange?.(false);
            if (playing) {
              const p = el.play?.();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            }
            upscalerRef.current?.renderOnce();
          },
          onLoadedData: () => {
            upscalerRef.current?.renderOnce();
          },
          onSeeked: () => {
            upscalerRef.current?.renderOnce();
          },
          onResize: (e: any) => {
            const vh = Number(e?.currentTarget?.videoHeight || 0);
            if (vh > 0 && knownHeightsRef.current.length === 0) {
              knownHeightsRef.current = [vh];
              onQualitiesChangedRef.current?.({ heights: [vh], activeHeight: vh });
            }
            upscalerRef.current?.renderOnce();
          },
          onTimeUpdate: (e: any) => {
            const el = e.currentTarget;
            onProgress(Number(el.currentTime || 0), Number(el.duration || 0));
          },
          onWaiting: () => onBufferingChange?.(true),
          onPlaying: () => onBufferingChange?.(false),
          onCanPlay: () => onBufferingChange?.(false),
          onEnded,
          onError: () => {
            if (usingHlsJsRef.current) return;
            onBufferingChange?.(false);
            onError('Не удалось воспроизвести видеопоток. Проверьте URL или формат (.mp4 / .m3u8).');
          },
        })}
        {React.createElement('canvas', {
          ref: canvasRef,
          style: {
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            pointerEvents: 'none',
            backgroundColor: '#000000',
            display: upscaleCanvasActive ? 'block' : 'none',
          },
        })}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
});
