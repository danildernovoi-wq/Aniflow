import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { AudioTrack, useVideoPlayer, VideoSource, VideoView } from 'expo-video';
import {
  EmbeddedAudioTrack,
  VideoSurfaceHandle,
  VideoSurfaceProps,
} from './VideoSurface.types';

export const VideoSurface = forwardRef<VideoSurfaceHandle, VideoSurfaceProps>(
  (
    {
      uri,
      headers,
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
    const pendingInitialSeekRef = useRef<number>(initialPositionSec);
    const audioTracksCacheRef = useRef<AudioTrack[]>([]);

    useEffect(() => {
      pendingInitialSeekRef.current = initialPositionSec;
    }, [uri, initialPositionSec]);

    const headersKey = useMemo(() => {
      if (!headers || Object.keys(headers).length === 0) return '';
      return JSON.stringify(headers);
    }, [headers]);

    const videoSource = useMemo<VideoSource>(() => {
      if (!uri) return null;
      if (headersKey) {
        return { uri, headers: JSON.parse(headersKey) as Record<string, string> };
      }
      return uri;
    }, [uri, headersKey]);

    const player = useVideoPlayer(videoSource, (instance) => {
      instance.loop = false;
      instance.timeUpdateEventInterval = 0.25;
      instance.keepScreenOnWhilePlaying = true;
      instance.preservesPitch = true;
    });

    useImperativeHandle(ref, () => ({
      seekTo: (seconds: number) => {
        if (Number.isFinite(seconds)) {
          player.currentTime = Math.max(0, seconds);
        }
      },
      getCurrentTime: () => {
        return player.currentTime || 0;
      },
      setEmbeddedAudioTrack: (trackId: string) => {
        const found = audioTracksCacheRef.current.find(
          (t, idx) => (t.id || `${t.language}-${idx}`) === trackId
        );
        if (found) {
          player.audioTrack = found;
        }
      },
    }));

    useEffect(() => {
      player.preservesPitch = true;
      player.playbackRate = playbackRate || 1;
    }, [player, playbackRate]);

    useEffect(() => {
      if (playing) {
        player.play();
      } else {
        player.pause();
      }
    }, [player, playing]);

    useEffect(() => {
      const subLoad = player.addListener('sourceLoad', (payload) => {
        if (pendingInitialSeekRef.current > 0.5) {
          player.currentTime = pendingInitialSeekRef.current;
          pendingInitialSeekRef.current = 0;
        }
        audioTracksCacheRef.current = payload.availableAudioTracks || [];
        const embedded: EmbeddedAudioTrack[] = audioTracksCacheRef.current.map((t, idx) => ({
          id: t.id || `${t.language}-${idx}`,
          label: t.label || t.name || t.language || `Дорожка ${idx + 1}`,
          language: t.language,
        }));
        onReady(payload.duration || player.duration || 0, embedded);
        if (playing) {
          player.play();
        }
      });

      const subTime = player.addListener('timeUpdate', (payload) => {
        onProgress(payload.currentTime || 0, player.duration || 0);
      });

      const subStatus = player.addListener('statusChange', (payload) => {
        if (payload.status === 'loading') {
          onBufferingChange?.(true);
        } else if (payload.status === 'readyToPlay') {
          onBufferingChange?.(false);
        } else if (payload.status === 'error') {
          onBufferingChange?.(false);
          onError(
            payload.error?.message ||
              'Ошибка воспроизведения потока. Проверьте доступность источника или формат видео.'
          );
        }
      });

      const subEnd = player.addListener('playToEnd', () => {
        onEnded();
      });

      return () => {
        subLoad.remove();
        subTime.remove();
        subStatus.remove();
        subEnd.remove();
      };
    }, [player, playing, onReady, onProgress, onBufferingChange, onEnded, onError]);

    return (
      <View pointerEvents="none" style={styles.container}>
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          nativeControls={false}
          contentFit="contain"
          allowsPictureInPicture={false}
        />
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
