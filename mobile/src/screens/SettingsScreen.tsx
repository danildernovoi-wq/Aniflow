import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { ServerHealthResult } from '../api/sourceClient';
import { COLORS } from '../theme/colors';
import { ServerConfig } from '../types/anime';

interface SettingsScreenProps {
  config: ServerConfig;
  health: ServerHealthResult | null;
  checking: boolean;
  onSaveAndTest: (nextConfig: ServerConfig) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  config,
  health,
  checking,
  onSaveAndTest,
}) => {
  const [mode, setMode] = useState<'server' | 'manifest'>(config.mode);
  const [serverUrl, setServerUrl] = useState<string>(config.serverUrl);
  const [apiToken, setApiToken] = useState<string>(config.apiToken);
  const [openSubtitlesApiKey, setOpenSubtitlesApiKey] = useState<string>(
    config.openSubtitlesApiKey || ''
  );
  const [showGuide, setShowGuide] = useState<boolean>(false);
  const [savedNotice, setSavedNotice] = useState<string>('');

  useEffect(() => {
    setMode(config.mode);
    setServerUrl(config.serverUrl);
    setApiToken(config.apiToken);
    setOpenSubtitlesApiKey(config.openSubtitlesApiKey || '');
  }, [config]);

  const handleSaveAll = (overrideUrl?: string, overrideMode?: 'server' | 'manifest') => {
    const nextMode = overrideMode ?? mode;
    const nextUrl = overrideUrl !== undefined ? overrideUrl : serverUrl;
    setMode(nextMode);
    setServerUrl(nextUrl);
    onSaveAndTest({
      mode: nextMode,
      serverUrl: nextUrl,
      apiToken,
      openSubtitlesApiKey,
    });
    setSavedNotice('Настройки сохранены на устройстве.');
    setTimeout(() => setSavedNotice(''), 3000);
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* OpenSubtitles Official REST API Card */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Автопоиск русских субтитров (OpenSubtitles API)</Text>
        <Text style={styles.cardSubtitle}>
          Впишите свой бесплатный API-ключ с официального портала opensubtitles.com/consumers — тогда прямо в плеере можно будет одной кнопкой искать и скачивать в кэш русские .SRT субтитры по названию аниме и номеру серии.
        </Text>

        <Text style={styles.inputLabel}>OpenSubtitles API-ключ (Api-Key)</Text>
        <TextInput
          value={openSubtitlesApiKey}
          onChangeText={setOpenSubtitlesApiKey}
          placeholder="Вставьте ваш Api-Key с opensubtitles.com"
          placeholderTextColor={COLORS.textMuted}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <TouchableOpacity style={styles.saveBtn} onPress={() => handleSaveAll()}>
          <Text style={styles.saveBtnText}>Сохранить ключ OpenSubtitles</Text>
        </TouchableOpacity>

        {savedNotice ? <Text style={styles.savedText}>✓ {savedNotice}</Text> : null}
      </View>

      {/* Base Source URL / Manifest / Personal Server Card */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Базовый URL вашего источника / манифеста</Text>
        <Text style={styles.cardSubtitle}>
          Можно менять в любой момент без пересборки APK: укажите URL статичного JSON-манифеста (например, бесплатный GitHub Gist или Cloudflare R2) либо вашего личного сервера (server/).
        </Text>

        <View style={styles.modeRow}>
          <TouchableOpacity
            style={[styles.modeBtn, mode === 'manifest' && styles.modeBtnActive]}
            onPress={() => setMode('manifest')}
          >
            <Text style={[styles.modeBtnText, mode === 'manifest' && styles.modeBtnTextActive]}>
              JSON-манифест (Без сервера)
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.modeBtn, mode === 'server' && styles.modeBtnActive]}
            onPress={() => setMode('server')}
          >
            <Text style={[styles.modeBtnText, mode === 'server' && styles.modeBtnTextActive]}>
              Свой сервер (Node.js API)
            </Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.inputLabel}>
          {mode === 'server' ? 'Базовый URL вашего API-сервера' : 'Прямой URL на manifest.json'}
        </Text>
        <TextInput
          value={serverUrl}
          onChangeText={setServerUrl}
          placeholder={
            mode === 'server'
              ? 'http://185.x.x.x:4000 или https://anime.myserver.com'
              : 'https://gist.githubusercontent.com/.../raw/manifest.json'
          }
          placeholderTextColor={COLORS.textMuted}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
        />

        <Text style={styles.inputLabel}>
          Bearer-токен авторизации (передаётся в заголовке Authorization для API и видеопотока)
        </Text>
        <TextInput
          value={apiToken}
          onChangeText={setApiToken}
          placeholder="Необязательно"
          placeholderTextColor={COLORS.textMuted}
          style={styles.input}
          autoCapitalize="none"
          secureTextEntry
        />

        <TouchableOpacity
          style={styles.saveBtn}
          disabled={checking}
          onPress={() => handleSaveAll()}
        >
          {checking ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Text style={styles.saveBtnText}>Проверить источник и сохранить</Text>
          )}
        </TouchableOpacity>

        <View style={styles.presetRow}>
          <TouchableOpacity
            style={styles.presetBtn}
            onPress={() => handleSaveAll('http://localhost:4000', 'server')}
          >
            <Text style={styles.presetBtnText}>⚡ Локальный тест (localhost:4000)</Text>
          </TouchableOpacity>

          {serverUrl.length > 0 && (
            <TouchableOpacity
              style={styles.presetClearBtn}
              onPress={() => handleSaveAll('', mode)}
            >
              <Text style={styles.presetClearText}>Очистить URL</Text>
            </TouchableOpacity>
          )}
        </View>

        {health && (
          <View
            style={[
              styles.statusBox,
              health.ok ? styles.statusBoxOk : styles.statusBoxWarn,
            ]}
          >
            <Text
              style={[
                styles.statusText,
                health.ok ? styles.statusTextOk : styles.statusTextWarn,
              ]}
            >
              {health.ok ? '✓ ' : 'ℹ '}
              {health.message}
            </Text>
          </View>
        )}
      </View>

      {/* Cheat Sheet Guide */}
      <View style={styles.card}>
        <TouchableOpacity
          style={styles.guideHeader}
          onPress={() => setShowGuide((s) => !s)}
        >
          <Text style={styles.cardTitle}>Шпаргалка по формату файлов и плейлистов</Text>
          <Text style={styles.guideToggle}>{showGuide ? 'Скрыть ▲' : 'Показать ▼'}</Text>
        </TouchableOpacity>

        {showGuide && (
          <View style={styles.guideBody}>
            <Text style={styles.guideStep}>
              • <Text style={styles.code}>Без сервера:</Text> откройте любое аниме → нажмите «📥 Импорт сезона» и вставьте список ссылок (.mp4, .m3u8, YouTube) или файл .m3u на весь сезон.
            </Text>
            <Text style={styles.guideStep}>
              • <Text style={styles.code}>Через свой сервер:</Text> запустите <Text style={styles.code}>node server/index.js</Text> и кладите файлы в <Text style={styles.code}>server/media/&lt;MAL_ID&gt;/</Text> (<Text style={styles.code}>ep1_jp.mp4</Text>, <Text style={styles.code}>ep1_en.mp4</Text>, <Text style={styles.code}>ep1_ru.ass</Text>).
            </Text>
          </View>
        )}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  content: {
    padding: 14,
    paddingBottom: 32,
    gap: 14,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  cardSubtitle: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
    marginBottom: 14,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  modeBtn: {
    flex: 1,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
    alignItems: 'center',
  },
  modeBtnActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  modeBtnText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  modeBtnTextActive: {
    color: '#FFFFFF',
  },
  inputLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  input: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: COLORS.textPrimary,
    fontSize: 14,
    marginBottom: 12,
  },
  saveBtn: {
    backgroundColor: COLORS.accent,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 2,
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  savedText: {
    color: COLORS.success,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 10,
    textAlign: 'center',
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  presetBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  presetBtnText: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '600',
  },
  presetClearBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: COLORS.danger,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
  },
  presetClearText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '700',
  },
  statusBox: {
    marginTop: 14,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  statusBoxOk: {
    backgroundColor: COLORS.successSoft,
    borderColor: COLORS.success,
  },
  statusBoxWarn: {
    backgroundColor: 'rgba(148, 163, 184, 0.12)',
    borderColor: COLORS.border,
  },
  statusText: {
    fontSize: 13,
    fontWeight: '600',
  },
  statusTextOk: {
    color: '#86EFAC',
  },
  statusTextWarn: {
    color: COLORS.textSecondary,
  },
  guideHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  guideToggle: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  guideBody: {
    marginTop: 12,
    gap: 10,
  },
  guideStep: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  code: {
    color: '#E2E8F0',
    fontWeight: '700',
  },
});
