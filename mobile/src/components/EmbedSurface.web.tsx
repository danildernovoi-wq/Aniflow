import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { normalizeEmbedUrl } from '../utils/streamUrl';
import { EmbedSurfaceProps } from './EmbedSurface.types';

export const EmbedSurface: React.FC<EmbedSurfaceProps> = ({
  uri,
  youtubeId,
  headers,
  initialPositionSec = 0,
  onProgress,
}) => {
  const iframeRef = useRef<any>(null);

  const embedSrc = useMemo(() => {
    if (youtubeId) {
      const start = Math.max(0, Math.floor(initialPositionSec || 0));
      return `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&start=${start}`;
    }
    return normalizeEmbedUrl(uri);
  }, [uri, youtubeId, initialPositionSec]);

  useEffect(() => {
    if (!youtubeId || typeof window === 'undefined') return;

    const handleMessage = (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.event === 'infoDelivery' && msg?.info) {
          if (typeof msg.info.currentTime === 'number') {
            onProgress?.(
              Number(msg.info.currentTime || 0),
              Number(msg.info.duration || 0)
            );
          }
        }
      } catch {
        // Ignore unrelated postMessages
      }
    };

    window.addEventListener('message', handleMessage);
    const interval = setInterval(() => {
      try {
        iframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({ event: 'listening', id: 1 }),
          '*'
        );
      } catch {
        // Ignore cross-origin handshake timing
      }
    }, 1000);

    return () => {
      window.removeEventListener('message', handleMessage);
      clearInterval(interval);
    };
  }, [youtubeId, onProgress]);

  return (
    <View style={styles.container}>
      {React.createElement('iframe', {
        ref: iframeRef,
        src: embedSrc,
        allow: 'autoplay; fullscreen; encrypted-media; picture-in-picture',
        allowFullScreen: true,
        style: {
          width: '100%',
          height: '100%',
          border: '0',
          backgroundColor: '#000000',
        },
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
});
