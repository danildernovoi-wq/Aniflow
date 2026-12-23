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
import { ServerConfig } from '../types/anime';

interface SettingsScreenProps {
  config: ServerConfig;
  health: ServerHealthResult | null;
  checking: boolean;
  onSaveAndTest: (nextConfig: ServerConfig) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  config,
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
});
