import type { UpscaleMode } from '../types/anime';

export interface EmbeddedAudioTrack {
  id: string;
  label: string;
  language?: string;
}

export interface VideoSurfaceHandle {
  seekTo: (seconds: number) => void;
  getCurrentTime: () => number;
  setEmbeddedAudioTrack?: (trackId: string) => void;
}

export interface VideoSurfaceProps {
  uri: string;
  headers?: Record<string, string>;
  contentType?: 'auto' | 'hls' | 'progressive';
  playing: boolean;
  playbackRate: number;
  preferredQuality?: 'auto' | number;
  preferredAudioTrackName?: string;
  initialPositionSec?: number;
  upscaleMode?: UpscaleMode;
  onUpscaleStatusChange?: (info: {
    active: boolean;
    outputHeight: number | null;
    fallbackReason?: string;
  }) => void;
  onProgress: (currentTimeSec: number, durationSec: number) => void;
  onReady: (durationSec: number, embeddedAudioTracks: EmbeddedAudioTrack[]) => void;
  onBufferingChange?: (buffering: boolean) => void;
  onEnded: () => void;
  onError: (errMessage: string) => void;
  onPlaybackStuck?: () => void;
  onQualitiesChanged?: (info: { heights: number[]; activeHeight: number | null }) => void;
}
