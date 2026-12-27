export const COLORS = {
  bg: '#0B0B10',
  surface: '#12121A',
  surfaceElevated: '#1A1A26',
  border: '#1F1F2E',
  accent: '#8B5CF6',
  accentSoft: 'rgba(139, 92, 246, 0.14)',
  success: '#22C55E',
  successSoft: 'rgba(34, 197, 94, 0.12)',
  warning: '#F59E0B',
  danger: '#EF4444',
  textPrimary: '#F4F4F8',
  textSecondary: '#9898AD',
  textMuted: '#68687D',
};

export function getRatingColor(score: number | null | undefined): string {
  if (!score || !Number.isFinite(score) || score <= 0) return COLORS.textMuted;
  if (score >= 8.0) return '#A3E635';
  if (score >= 7.0) return '#7CB342';
  if (score >= 6.0) return '#FACC15';
  if (score >= 5.0) return '#FB923C';
  return '#F87171';
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}
