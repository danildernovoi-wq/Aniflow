import type { AnimeOnResolved } from '../types/anime';

export interface AnimeOnLoginModalProps {
  visible: boolean;
  onClose: () => void;
  onLoggedIn: (label: string) => void;
}

export interface AnimeOnStreamSnifferProps {
  pageUrl: string;
  episode: number;
  requestKey: number;
  onResolved: (resolved: AnimeOnResolved) => void;
  onError: (reason: string) => void;
}
