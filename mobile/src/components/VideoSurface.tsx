import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { AudioTrack, useVideoPlayer, VideoSource, VideoView } from 'expo-video';
import {
  EmbeddedAudioTrack,
  VideoSurfaceHandle,
  VideoSurfaceProps,
} from './VideoSurface.types';

function normalizeAudioTrackText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/_tv\b/gi, '')
    .replace(/\b2\.0\b/g, '')
    .replace(/[\s_\-.()[\]]+/g, '');
}

function findMatchingAudioTrack(
  tracks: AudioTrack[],
  preferredName?: string
): AudioTrack | null {
  if (!preferredName || tracks.length === 0) return null;
  const target = normalizeAudioTrackText(preferredName);
  if (!target) return null;
  for (const t of tracks) {
    const labelNorm = normalizeAudioTrackText(t.label || '');
    const nameNorm = normalizeAudioTrackText(t.name || '');
    const idNorm = normalizeAudioTrackText(t.id || '');
    if (
      (labelNorm && (labelNorm.includes(target) || target.includes(labelNorm))) ||
      (nameNorm && (nameNorm.includes(target) || target.includes(nameNorm))) ||
      (idNorm && idNorm.includes(target))
    ) {
      return t;
    }
  }
  return null;
}

export const VideoSurface = forwardRef<VideoSurfaceHandle, VideoSurfaceProps>(
  (
    {
      uri,
      headers,
      playing,
      playbackRate,
      preferredQuality = 'auto',
      preferredAudioTrackName,
      initialPositionSec = 0,
      onProgress,
      onReady,
      onBufferingChange,
      onEnded,
      onError,
      onPlaybackStuck,
      onQualitiesChanged,
    },
    ref
  ) => {
    const pendingInitialSeekRef = useRef<number>(initialPositionSec);
    const lastKnownTimeRef = useRef<number>(initialPositionSec);
    const audioTracksCacheRef = useRef<AudioTrack[]>([]);
    const preferredAudioNameRef = useRef<string | undefined>(preferredAudioTrackName);
    preferredAudioNameRef.current = preferredAudioTrackName;
    const recoveryRef = useRef<{ count: number; lastTs: number }>({ count: 0, lastTs: 0 });
    const stableResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      pendingInitialSeekRef.current = initialPositionSec;
      lastKnownTimeRef.current = initialPositionSec;
    }, [uri, initialPositionSec]);

    useEffect(() => {
      return () => {
        if (stableResetTimerRef.current) {
          clearTimeout(stableResetTimerRef.current);
          stableResetTimerRef.current = null;
        }
      };
    }, []);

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
      // Set preservesPitch ONLY once here — expo-video's Kotlin setter lacks IgnoreSameSet
      // and dispatches duplicate async PlaybackParameters coroutines if updated repeatedly.
      instance.preservesPitch = true;
      try {
        instance.bufferOptions = {
          minBufferForPlayback: 1.5,
          preferredForwardBufferDuration: 24,
          maxBufferBytes: 0,
        };
      } catch {
        // Ignore on platforms/builds without bufferOptions support
      }
    });

    useImperativeHandle(ref, () => ({
      seekTo: (seconds: number) => {
        if (Number.isFinite(seconds)) {
          const clamped = Math.max(0, seconds);
          lastKnownTimeRef.current = clamped;
          player.currentTime = clamped;
        }
      },
      getCurrentTime: () => {
        return player.currentTime || lastKnownTimeRef.current || 0;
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
      const targetRate = playbackRate || 1;
      try {
        if (Platform.OS === 'android' && targetRate > 1.05) {
          player.maxResolution = { width: 1280, height: 720 };
        } else if (typeof preferredQuality === 'number' && preferredQuality > 0) {
          player.maxResolution = {
            width: Math.round((preferredQuality * 16) / 9),
            height: preferredQuality,
          };
        } else {
          player.maxResolution = null;
        }
      } catch {
        // Ignore if unsupported
      }
      try {
        if (Math.abs((player.playbackRate || 1) - targetRate) > 0.01) {
          player.playbackRate = targetRate;
        }
      } catch {
        // Ignore transient native rate errors
      }
    }, [player, playbackRate, preferredQuality]);

    useEffect(() => {
      if (playing) {
        player.play();
      } else {
        player.pause();
      }
    }, [player, playing]);

    useEffect(() => {
      if (!preferredAudioTrackName) return;
      const tracks =
        audioTracksCacheRef.current.length > 0
          ? audioTracksCacheRef.current
          : player.availableAudioTracks || [];
      const match = findMatchingAudioTrack(tracks, preferredAudioTrackName);
      if (match) {
        try {
          player.audioTrack = match;
        } catch {
          // Ignore transient native track selection error
        }
      }
    }, [player, preferredAudioTrackName]);

    useEffect(() => {
      const applyPreferredTrack = (tracks: AudioTrack[]) => {
        const pref = preferredAudioNameRef.current;
        if (!pref || tracks.length === 0) return;
        const match = findMatchingAudioTrack(tracks, pref);
        if (match) {
          try {
            player.audioTrack = match;
          } catch {
            // Ignore transient native track selection error
          }
        }
      };

      const subAudioTracks = player.addListener('availableAudioTracksChange', (payload) => {
        const list = payload.availableAudioTracks || [];
        audioTracksCacheRef.current = list;
        applyPreferredTrack(list);
      });

      const subLoad = player.addListener('sourceLoad', (payload) => {
        if (pendingInitialSeekRef.current > 0.5) {
          player.currentTime = pendingInitialSeekRef.current;
          pendingInitialSeekRef.current = 0;
        }
        audioTracksCacheRef.current = payload.availableAudioTracks || [];
        applyPreferredTrack(audioTracksCacheRef.current);
        const embedded: EmbeddedAudioTrack[] = audioTracksCacheRef.current.map((t, idx) => ({
          id: t.id || `${t.language}-${idx}`,
          label: t.label || t.name || t.language || `Дорожка ${idx + 1}`,
          language: t.language,
        }));
        try {
          const vTracks =
            (payload as any)?.availableVideoTracks || (player as any)?.availableVideoTracks || [];
          const hSet = new Set<number>();
          for (const vt of vTracks) {
            const h = Number(vt?.size?.height || vt?.height || 0);
            if (h > 0) hSet.add(h);
          }
          const heights = Array.from(hSet).sort((a, b) => b - a);
          if (heights.length > 0) {
            onQualitiesChanged?.({ heights, activeHeight: heights[0] });
          }
        } catch {}
        onReady(payload.duration || player.duration || 0, embedded);
        if (playing) {
          player.play();
        }
      });

      const subTime = player.addListener('timeUpdate', (payload) => {
        const cur = payload.currentTime || 0;
        if (cur > 0) {
          lastKnownTimeRef.current = cur;
        }
        onProgress(cur, player.duration || 0);
      });

      const subStatus = player.addListener('statusChange', (payload) => {
        if (payload.status === 'loading') {
          if (stableResetTimerRef.current) {
            clearTimeout(stableResetTimerRef.current);
            stableResetTimerRef.current = null;
          }
          onBufferingChange?.(true);
        } else if (payload.status === 'readyToPlay') {
          onBufferingChange?.(false);
          if (stableResetTimerRef.current) {
            clearTimeout(stableResetTimerRef.current);
          }
          stableResetTimerRef.current = setTimeout(() => {
            recoveryRef.current.count = 0;
            stableResetTimerRef.current = null;
          }, 5000);
        } else if (payload.status === 'error') {
          if (stableResetTimerRef.current) {
            clearTimeout(stableResetTimerRef.current);
            stableResetTimerRef.current = null;
          }
          onPlaybackStuck?.();
          const now = Date.now();
          if (now - recoveryRef.current.lastTs > 12000) {
            recoveryRef.current.count = 0;
          }
          if (recoveryRef.current.count < 2 && videoSource) {
            recoveryRef.current.count += 1;
            recoveryRef.current.lastTs = now;
            onBufferingChange?.(true);
            try {
              player.maxResolution = null;
            } catch {}
            try {
              player.playbackRate = 1;
            } catch {}
            pendingInitialSeekRef.current = Math.max(0, lastKnownTimeRef.current);
            player
              .replaceAsync(videoSource)
              .then(() => {
                if (playing) {
                  player.play();
                }
              })
              .catch(() => {
                onBufferingChange?.(false);
                onError(
                  payload.error?.message ||
                    'Ошибка воспроизведения потока. Проверьте доступность источника или формат видео.'
                );
              });
            return;
          }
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
        subAudioTracks.remove();
        subLoad.remove();
        subTime.remove();
        subStatus.remove();
        subEnd.remove();
      };
    }, [
      player,
      videoSource,
      playing,
      onReady,
      onProgress,
      onBufferingChange,
      onEnded,
      onError,
      onPlaybackStuck,
    ]);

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
