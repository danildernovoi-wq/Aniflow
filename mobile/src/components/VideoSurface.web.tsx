import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  EmbeddedAudioTrack,
  VideoSurfaceHandle,
  VideoSurfaceProps,
} from './VideoSurface.types';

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
          src: uri,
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
