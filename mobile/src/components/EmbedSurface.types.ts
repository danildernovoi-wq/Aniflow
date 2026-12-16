export interface EmbedSurfaceProps {
  uri: string;
  youtubeId?: string | null;  
  headers?: Record<string, string>;        
  initialPositionSec?: number;
  onProgress?: (currentTime: number, duration: number) => void;
  onSnifferMessage?: (raw: string) => void;  
  snifferMode?: boolean;                     
}