import { NativeModules, Platform } from 'react-native';
import type { UpscaleMode } from '../types/anime';

interface Anime4kNativeInterface {
  setMode?: (mode: UpscaleMode) => Promise<boolean>;
  applyNow?: () => Promise<boolean>;
}

function getNativeModule(): Anime4kNativeInterface | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, any>)?.Anime4kUpscaler;
  return mod && typeof mod === 'object' ? (mod as Anime4kNativeInterface) : null;
}

export function setNativeAnime4kMode(mode: UpscaleMode): void {
  const mod = getNativeModule();
  if (!mod?.setMode) return;
  try {
    const p = mod.setMode(mode);
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  } catch {
    // Ignore on builds without native Anime4K module (e.g. Expo Go)
  }
}

export function applyNativeAnime4kNow(): void {
  const mod = getNativeModule();
  if (!mod?.applyNow) return;
  try {
    const p = mod.applyNow();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  } catch {
    // Ignore on builds without native Anime4K module
  }
}
