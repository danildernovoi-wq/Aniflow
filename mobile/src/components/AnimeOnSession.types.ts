import type { AnimeOnResolved } from '../types/anime';

export interface AnimeOnLoginModalProps {
  visible: boolean;
  onClose: () => void;
  onLoggedIn: (label: string) => void;
}

export interface AnimeOnStreamSnifferProps {
  pageUrl: string;
  malId?: string;
  aoAnimeId?: string;
  trackName?: string;
  episode: number;
  requestKey: number;
  active?: boolean;
  expanded?: boolean;
  onCloseExpanded?: () => void;
  onStatus?: (statusText: string) => void;
  onResolved: (resolved: AnimeOnResolved) => void;
  onError: (reason: string) => void;
}
