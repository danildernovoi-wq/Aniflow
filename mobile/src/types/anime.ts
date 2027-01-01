export type CoverQualityMode = 'anilist_uhd' | 'shikimori_hd' | 'compact';
export type UpscaleMode = 'off' | 'eco' | 'max';

export interface CoverOption {
  id: string;
  label: string;
  badge: string;
  url: string;
}

export interface AnimeItem {
  id: string;
  malId: string;
  titleRu: string;
  titleEn: string;
  titleJp: string;
  titleRomaji: string;
  posterUrl: string;
  posterAnilistUhd?: string;
  posterShikimoriHd?: string;
  posterCompact?: string;
  bannerUrl?: string;
  screenshots?: string[];
  score: number;
  year: number | null;
  kind: string;
  status: string;
  episodesTotal: number;
  episodesAired: number;
  durationMin?: number | null;
  descriptionRu: string;
  genres: string[];
}

export type StreamKind = 'mp4' | 'hls' | 'youtube' | 'embed';

export interface VideoStreamVariant {
  quality: string;
  height?: number;
  url: string;
  type?: StreamKind;
  headers?: Record<string, string>;
}

export type SubtitleFormat = 'srt' | 'ass' | 'vtt';

export interface SubtitleTrack {
  id: string;
  lang: string;
  label: string;
  format: SubtitleFormat;
  url?: string;
  rawContent?: string;
  headers?: Record<string, string>;
  isStreamNative?: boolean;
  alignedCues?: SubtitleCue[];
}

export interface EpisodeSource {
  malId: string;
  episode: number;
  title?: string;
  tracks: Record<string, VideoStreamVariant[]>;
  subtitles: SubtitleTrack[];
  thumbnailsVttUrl?: string;
  referenceVttUrl?: string;
  referenceVttUrlByAudio?: Record<string, string>;
  headers?: Record<string, string>;
  isDemo?: boolean;
  sourceLabel?: string;
}

export interface ServerEpisodeSummary {
  number: number;
  title: string;
  audioTracks: string[];
  qualities: string[];
  hasRuSub: boolean;
}

export interface SubtitleCue {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SavedTrack {
  id: string;
  title: string;
  artist: string;
  type: 'op' | 'ed';
  index: number;
  coverUrl?: string;
  spotifyUrl?: string;
  yandexUrl?: string | null;
  animeMalId: string;
  animeTitle: string;
  episode: number;
  addedAt: number;
}

export interface WatchProgress {
  malId: string;
  animeTitle: string;
  posterUrl: string;
  episode: number;
  positionSec: number;
  durationSec: number;
  preferredAudio: string;
  subtitleOffsetSec: number;
  updatedAt: number;
  franchiseKey?: string;
  franchiseTitle?: string;
  seasonNumber?: number;
}

export interface ServerConfig {
  mode: 'server' | 'manifest';
  serverUrl: string;
  apiToken: string;
  openSubtitlesApiKey?: string;
  aiTranslateApiKey?: string;
  animeonAccessToken?: string;
  animeonLoggedIn?: boolean;
  animeonUserLabel?: string;
  upscaleMode?: UpscaleMode;
  skipFillers?: boolean;
}

export interface AnimeOnAudioTrack {
  index: number;
  name: string;
  lang?: string;
  translation?: string;
  isDefault?: boolean;
}

export interface AnimeOnResolved {
  hlsUrl: string;
  audioTracks: AnimeOnAudioTrack[];
  defaultAudioIndex: number;
  exp: number;
  durationSec: number;
}

export interface RuVoiceOption {
  id: string;
  studio: string;
  rawDubbing: string;
  player: string;
  embedUrl: string;
  isDub: boolean;
  priorityScore: number;
  maxHeight?: number;
  fallbackEmbedUrl?: string;
  directVariants?: VideoStreamVariant[];
  aoTrackName?: string;
  aoPageUrl?: string;
  aoAnimeId?: string;
  isOriginalJp?: boolean;
  jpSourceKind?: 'cvh' | 'animeon' | 'kodik_sub';
  isUncensoredDub?: boolean;
  episodeCount?: number;
}

export interface EpisodeMetaEntry {
  episode: number;
  titleRu: string;
  titleEn: string;
  airDate: string | null;
  isFiller: boolean;
}

export interface AnimeEpisodeMeta {
  malId: string;
  totalPlanned: number;
  episodes: EpisodeMetaEntry[];
  fillerEpisodes: number[];
}

export interface FranchiseNode {
  malId: string;
  titleRu: string;
  posterUrl: string;
  year: number | null;
  kind: string;
  score: number;
  episodesTotal: number;
  status: string;
  dateTs: number;
  inSequelChain?: boolean;
}

export interface ExternalSourceMapping {
  malId: string;
  provider: string;       
  externalSlug: string;   
  updatedAt: number;
}


export type CatalogFilter = 'popular' | 'ongoing' | 'top' | 'movie';
