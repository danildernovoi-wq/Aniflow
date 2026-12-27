import React, { useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { ServerHealthResult } from '../api/sourceClient';
import { AnimeOnLoginModal } from '../components/AnimeOnSession';
import { COLORS } from '../theme/colors';
import { CoverQualityMode, ServerConfig, UpscaleMode } from '../types/anime';

const COVER_QUALITY_OPTIONS: ReadonlyArray<{
  mode: CoverQualityMode;
  title: string;
  desc: string;
}> = [
  {
    mode: 'anilist_uhd',
    title: 'Ultra HD (AniList)',
    desc: 'Сначала родные обложки, затем фоновая подгрузка UHD',
  },
  {
    mode: 'shikimori_hd',
    title: 'Full HD (Shikimori)',
    desc: 'Чёткие родные обложки без запросов к AniList',
  },
  {
    mode: 'compact',
    title: 'Эконом (LQ)',
    desc: 'Лёгкие обложки всегда — быстрее грузится в РФ и на мобильном',
  },
];

const UPSCALE_OPTIONS: ReadonlyArray<{
  mode: UpscaleMode;
  title: string;
  desc: string;
}> = [
  {
    mode: 'off',
    title: 'Выкл',
    desc: 'Оригинальный поток без обработки',
  },
  {
    mode: 'eco',
    title: 'Экономный',
    desc: 'Anime4K 720p→1080p (на 1080p не нагружает GPU)',
  },
  {
    mode: 'max',
    title: 'Максимум',
    desc: '720p→1080p + чёткость, на 1080p лёгкий Ultra-шейдер',
  },
];

interface SettingsScreenProps {
  config: ServerConfig;
  health: ServerHealthResult | null;
  checking: boolean;
  coverQualityMode: CoverQualityMode;
  onChangeCoverQualityMode: (mode: CoverQualityMode) => void;
  onSaveAndTest: (nextConfig: ServerConfig) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  config,
  coverQualityMode,
  onChangeCoverQualityMode,
  onSaveAndTest,
}) => {
  const [aoLoginOpen, setAoLoginOpen] = useState<boolean>(false);
  const [notice, setNotice] = useState<string>('');

  const handleAoLoggedIn = (label: string) => {
    setAoLoginOpen(false);
    onSaveAndTest({
      ...config,
      animeonLoggedIn: true,
      animeonUserLabel: label,
    });
    setNotice('Вход в AnimeOn сохранён на устройстве.');
    setTimeout(() => setNotice(''), 3000);
  };

  const handleAoLogout = () => {
    onSaveAndTest({
      ...config,
      animeonLoggedIn: false,
      animeonUserLabel: '',
    });
    setNotice('Вы вышли из аккаунта AnimeOn.');
    setTimeout(() => setNotice(''), 3000);
  };

  const currentUpscale: UpscaleMode =
    config.upscaleMode === 'off' || config.upscaleMode === 'max' || config.upscaleMode === 'eco'
      ? config.upscaleMode
      : 'eco';

  const handleSelectUpscale = (mode: UpscaleMode) => {
    if (mode === currentUpscale) return;
    onSaveAndTest({
      ...config,
      upscaleMode: mode,
    });
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.pageTitle}>Настройки</Text>

      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>AnimeOn 2.0</Text>
          {config.animeonLoggedIn ? (
            <Text style={styles.statusOk}>Подключён</Text>
          ) : (
            <Text style={styles.statusMuted}>Не выполнен вход</Text>
          )}
        </View>

        {Platform.OS === 'web' ? (
          <Text style={styles.description}>
            Авторизация и 1080p поток AnimeOn 2.0 работают в Android-приложении. В браузере на ПК используются прямые потоки без входа.
          </Text>
        ) : (
          <>
            <Text style={styles.description}>
              {config.animeonLoggedIn
                ? `Аккаунт: ${config.animeonUserLabel || 'AnimeOn'}. Сессия хранится только на телефоне и используется для резервных 1080p озвучек.`
                : 'Войдите один раз в аккаунт AnimeOn — сессия сохранится на телефоне и подключит 1080p поток, когда его нет в основных источниках.'}
            </Text>

            {config.animeonLoggedIn ? (
              <View style={styles.actionsRow}>
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => setAoLoginOpen(true)}
                >
                  <Text style={styles.secondaryBtnText}>Перевойти</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.dangerBtn}
                  onPress={handleAoLogout}
                >
                  <Text style={styles.dangerBtnText}>Выйти</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => setAoLoginOpen(true)}
              >
                <Text style={styles.primaryBtnText}>Войти в AnimeOn</Text>
              </TouchableOpacity>
            )}
          </>
        )}

        {notice ? <Text style={styles.noticeText}>{notice}</Text> : null}
      </View>

      <View style={[styles.card, styles.cardGap]}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Апскейл видео (Anime4K v4)</Text>
          <Text style={currentUpscale === 'off' ? styles.statusMuted : styles.statusAccent}>
            {currentUpscale === 'off'
              ? 'Выкл'
              : currentUpscale === 'max'
              ? 'Максимум'
              : 'Экономный'}
          </Text>
        </View>

        <Text style={styles.description}>
          Применяется ко всем аниме по умолчанию (можно переключить и в плеере). Работает для всех источников через официальные шейдеры Anime4K CNN.
        </Text>

        <View style={styles.upscaleList}>
          {UPSCALE_OPTIONS.map((opt) => {
            const active = currentUpscale === opt.mode;
            return (
              <TouchableOpacity
                key={`settings-upscale-${opt.mode}`}
                style={[styles.upscaleItem, active && styles.upscaleItemActive]}
                onPress={() => handleSelectUpscale(opt.mode)}
              >
                {active && <View style={styles.upscaleItemBar} />}
                <View style={styles.upscaleItemBody}>
                  <Text style={[styles.upscaleItemTitle, active && styles.upscaleItemTitleActive]}>
                    {opt.title}
                  </Text>
                  <Text style={styles.upscaleItemDesc}>{opt.desc}</Text>
                </View>
                {active && <Text style={styles.upscaleItemCheck}>✓</Text>}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={[styles.card, styles.cardGap]}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Качество обложек</Text>
          <Text style={styles.statusAccent}>
            {coverQualityMode === 'anilist_uhd'
              ? 'Ultra HD'
              : coverQualityMode === 'shikimori_hd'
              ? 'Full HD'
              : 'Эконом'}
          </Text>
        </View>

        <Text style={styles.description}>
          Сохраняется и применяется во всём приложении. В режимах Full HD и Эконом запросы к AniList не отправляются.
        </Text>

        <View style={styles.upscaleList}>
          {COVER_QUALITY_OPTIONS.map((opt) => {
            const active = coverQualityMode === opt.mode;
            return (
              <TouchableOpacity
                key={`settings-cover-${opt.mode}`}
                style={[styles.upscaleItem, active && styles.upscaleItemActive]}
                onPress={() => {
                  if (coverQualityMode !== opt.mode) {
                    onChangeCoverQualityMode(opt.mode);
                  }
                }}
              >
                {active && <View style={styles.upscaleItemBar} />}
                <View style={styles.upscaleItemBody}>
                  <Text style={[styles.upscaleItemTitle, active && styles.upscaleItemTitleActive]}>
                    {opt.title}
                  </Text>
                  <Text style={styles.upscaleItemDesc}>{opt.desc}</Text>
                </View>
                {active && <Text style={styles.upscaleItemCheck}>✓</Text>}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={[styles.card, styles.cardGap]}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Пропускать филлеры</Text>
          <Text style={config.skipFillers ? styles.statusAccent : styles.statusMuted}>
            {config.skipFillers ? 'Вкл' : 'Выкл'}
          </Text>
        </View>

        <Text style={styles.description}>
          При включении кнопки «След. серия», автопереход и «Продолжить просмотр» перепрыгивают филлерные серии. Вручную открыть любую серию с меткой F можно всегда.
        </Text>

        <View style={styles.upscaleList}>
          {(
            [
              {
                val: false,
                title: 'Выкл',
                desc: 'Показывать все серии по порядку (филлеры отмечены буквой F)',
              },
              {
                val: true,
                title: 'Вкл',
                desc: 'Автоматически пропускать филлерные серии при переходе вперёд',
              },
            ] as const
          ).map((opt) => {
            const active = Boolean(config.skipFillers) === opt.val;
            return (
              <TouchableOpacity
                key={`settings-filler-${String(opt.val)}`}
                style={[styles.upscaleItem, active && styles.upscaleItemActive]}
                onPress={() => {
                  if (Boolean(config.skipFillers) !== opt.val) {
                    onSaveAndTest({ ...config, skipFillers: opt.val });
                  }
                }}
              >
                {active && <View style={styles.upscaleItemBar} />}
                <View style={styles.upscaleItemBody}>
                  <Text style={[styles.upscaleItemTitle, active && styles.upscaleItemTitleActive]}>
                    {opt.title}
                  </Text>
                  <Text style={styles.upscaleItemDesc}>{opt.desc}</Text>
                </View>
                {active && <Text style={styles.upscaleItemCheck}>✓</Text>}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <AnimeOnLoginModal
        visible={aoLoginOpen}
        onClose={() => setAoLoginOpen(false)}
        onLoggedIn={handleAoLoggedIn}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 32,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  pageTitle: {
    color: COLORS.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 16,
    letterSpacing: -0.3,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 18,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  statusOk: {
    color: COLORS.success,
    fontSize: 12,
    fontWeight: '600',
  },
  statusMuted: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  description: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 16,
  },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    minHeight: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    minHeight: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  dangerBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnText: {
    color: '#FCA5A5',
    fontSize: 14,
    fontWeight: '600',
  },
  noticeText: {
    color: COLORS.success,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 12,
  },
  cardGap: {
    marginTop: 14,
  },
  statusAccent: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  upscaleList: {
    gap: 8,
  },
  upscaleItem: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
    overflow: 'hidden',
    gap: 10,
  },
  upscaleItemActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  upscaleItemBar: {
    position: 'absolute',
    left: 0,
    top: 8,
    bottom: 8,
    width: 3,
    borderRadius: 2,
    backgroundColor: COLORS.accent,
  },
  upscaleItemBody: {
    flex: 1,
    gap: 2,
  },
  upscaleItemTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  upscaleItemTitleActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  upscaleItemDesc: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  upscaleItemCheck: {
    color: COLORS.accent,
    fontSize: 15,
    fontWeight: '700',
  },
});
