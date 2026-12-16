import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  EmbeddedAudioTrack,
  VideoSurfaceHandle,
  VideoSurfaceProps,
} from './VideoSurface.types';

let hlsLoaderPromise: Promise<any> | null = null;

function loadHlsJs(): Promise<any> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const w = window as any;
  if (w.Hls) return Promise.resolve(w.Hls);
  if (!hlsLoaderPromise) {
    hlsLoaderPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
      script.async = true;
      script.onload = () => resolve((window as any).Hls || null);
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    });
  }
  return hlsLoaderPromise;
}

function isHlsStreamUri(url: string): boolean {
  if (/\.m3u8(\?|$)/i.test(url)) return true;
  if (url.includes('/api/proxy?')) {
    try {
      const decoded = decodeURIComponent(url);
      return /\.m3u8(\?|$)/i.test(decoded);
    } catch {
      return /m3u8/i.test(url);
    }
  }
  return false;
}

export const VideoSurface = forwardRef<VideoSurfaceHandle, VideoSurfaceProps>(
  (
    {
      uri,
      playing,
      playbackRate,
      initialPositionSec = 0,
      onProgress,
      onReady,
      onBufferingChange,
      onEnded,
      onError,
    },
    ref
  ) => {
    const videoRef = useRef<any>(null);
    const pendingInitialSeekRef = useRef<number>(initialPositionSec);
    const usingHlsJsRef = useRef<boolean>(false);
    const mediaRecoveredRef = useRef<boolean>(false);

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
      el.playbackRate = playbackRate || 1;
    }, [playbackRate]);

    useEffect(() => {
      const el = videoRef.current;
      if (!el || !uri) return;
      let hlsInstance: any = null;
      let cancelled = false;
      mediaRecoveredRef.current = false;

      if (isHlsStreamUri(uri) && !el.canPlayType('application/vnd.apple.mpegurl')) {
        usingHlsJsRef.current = true;
        loadHlsJs().then((Hls) => {
          if (cancelled || !videoRef.current) return;
          if (Hls && Hls.isSupported()) {
            hlsInstance = new Hls({ enableWorker: true });
            hlsInstance.loadSource(uri);
            hlsInstance.attachMedia(el);
            hlsInstance.on(Hls.Events.ERROR, (_ev: any, data: any) => {
              if (data?.fatal) {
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
          } else {
            usingHlsJsRef.current = false;
            el.src = uri;
          }
        });
      } else {
        usingHlsJsRef.current = false;
        el.src = uri;
      }

      return () => {
        cancelled = true;
        if (hlsInstance) {
          try {
            hlsInstance.detachMedia();
          } catch {}
          if (typeof hlsInstance.destroy === 'function') {
            hlsInstance.destroy();
          }
        }
      };
    }, [uri]);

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

    return (
      <View style={styles.container}>
        {React.createElement('video', {
          ref: videoRef,
          playsInline: true,
          style: {
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            backgroundColor: '#000000',
          },
          onLoadedMetadata: (e: any) => {
            const el = e.currentTarget;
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
