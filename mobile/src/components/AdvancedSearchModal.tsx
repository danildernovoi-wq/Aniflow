import React, { useEffect, useState } from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AdvancedSearchFilters, SHIKIMORI_GENRES } from '../api/catalog';
import { COLORS } from '../theme/colors';

interface AdvancedSearchModalProps {
  visible: boolean;
  initialFilters: AdvancedSearchFilters;
  randomLoading?: boolean;
  onClose: () => void;
  onApply: (filters: AdvancedSearchFilters) => void;
  onRandom?: (filters: AdvancedSearchFilters) => void;
  onReset: () => void;
}

const FORMAT_OPTIONS: Array<{ key: NonNullable<AdvancedSearchFilters['kind']>; label: string }> = [
  { key: '', label: 'Любой' },
  { key: 'tv', label: 'Сериалы' },
  { key: 'movie', label: 'Фильмы' },
  { key: 'ova', label: 'OVA' },
  { key: 'ona', label: 'ONA' },
  { key: 'special', label: 'Спешлы' },
];

const STATUS_OPTIONS: Array<{ key: NonNullable<AdvancedSearchFilters['status']>; label: string }> = [
  { key: '', label: 'Любой' },
  { key: 'ongoing', label: 'Онгоинг' },
  { key: 'released', label: 'Вышло' },
];

const ORDER_OPTIONS: Array<{ key: NonNullable<AdvancedSearchFilters['order']>; label: string }> = [
  { key: 'popularity', label: 'Популярные' },
  { key: 'ranked', label: 'По рейтингу' },
  { key: 'aired_on', label: 'Новые' },
];

const YEAR_OPTIONS: Array<{ key: NonNullable<AdvancedSearchFilters['yearPreset']>; label: string }> = [
  { key: '', label: 'Любой' },
  { key: '2024_2026', label: '2024–2026' },
  { key: '2020_2023', label: '2020–2023' },
  { key: '2015_2019', label: '2015–2019' },
  { key: '2010_2014', label: '2010–2014' },
  { key: '1980_2009', label: 'До 2010' },
];

const SCORE_OPTIONS: Array<{ key: number; label: string }> = [
  { key: 0, label: 'Любой' },
  { key: 7, label: '7+' },
  { key: 8, label: '8+' },
  { key: 9, label: '9+' },
];

export function countActiveAdvancedFilters(f: AdvancedSearchFilters | null | undefined): number {
  if (!f) return 0;
  let count = 0;
  if (f.kind) count += 1;
  if (f.status) count += 1;
  if (f.order && f.order !== 'popularity') count += 1;
  if (f.yearPreset) count += 1;
  if (f.minScore && f.minScore > 0) count += 1;
  if (f.genreIds && f.genreIds.length > 0) count += f.genreIds.length;
  if (f.hasRuDub) count += 1;
  if (f.hasEnDub) count += 1;
  return count;
}

export const AdvancedSearchModal: React.FC<AdvancedSearchModalProps> = ({
  visible,
  initialFilters,
  randomLoading = false,
  onClose,
  onApply,
  onRandom,
  onReset,
}) => {
  const [draft, setDraft] = useState<AdvancedSearchFilters>(initialFilters);

  useEffect(() => {
    if (visible) {
      setDraft({
        order: initialFilters.order || 'popularity',
        kind: initialFilters.kind || '',
        status: initialFilters.status || '',
        genreIds: [...(initialFilters.genreIds || [])],
        yearPreset: initialFilters.yearPreset || '',
        minScore: initialFilters.minScore || 0,
        hasRuDub: Boolean(initialFilters.hasRuDub),
        hasEnDub: Boolean(initialFilters.hasEnDub),
      });
    }
  }, [visible, initialFilters]);

  const toggleGenre = (id: number) => {
    setDraft((prev) => {
      const cur = prev.genreIds || [];
      const exists = cur.includes(id);
      return {
        ...prev,
        genreIds: exists ? cur.filter((x) => x !== id) : [...cur, id],
      };
    });
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.headerBackBtn}
            onPress={onClose}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text style={styles.headerBackText}>←</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Расширенный поиск</Text>
          <TouchableOpacity
            onPress={() => {
              const empty: AdvancedSearchFilters = {
                order: 'popularity',
                kind: '',
                status: '',
                genreIds: [],
                yearPreset: '',
                minScore: 0,
                hasRuDub: false,
                hasEnDub: false,
              };
              setDraft(empty);
              onReset();
            }}
          >
            <Text style={styles.resetText}>Сбросить</Text>
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <Text style={styles.sectionLabel}>ФОРМАТ</Text>
          <View style={styles.chipsWrap}>
            {FORMAT_OPTIONS.map((opt) => {
              const active = (draft.kind || '') === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key || 'all'}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setDraft((p) => ({ ...p, kind: opt.key }))}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>ОЗВУЧКА И ДУБЛЯЖ</Text>
          <View style={styles.checksList}>
            <TouchableOpacity
              style={[styles.checkRow, draft.hasRuDub && styles.checkRowActive]}
              onPress={() => setDraft((p) => ({ ...p, hasRuDub: !p.hasRuDub }))}
            >
              <View style={[styles.checkbox, draft.hasRuDub && styles.checkboxActive]}>
                {draft.hasRuDub ? <Text style={styles.checkMark}>✓</Text> : null}
              </View>
              <View style={styles.checkMeta}>
                <Text style={styles.checkTitle}>Есть русский дубляж</Text>
                <Text style={styles.checkSub}>
                  Проверяет наличие официального или полного дубляжа на RU
                </Text>
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.checkRow, draft.hasEnDub && styles.checkRowActive]}
              onPress={() => setDraft((p) => ({ ...p, hasEnDub: !p.hasEnDub }))}
            >
              <View style={[styles.checkbox, draft.hasEnDub && styles.checkboxActive]}>
                {draft.hasEnDub ? <Text style={styles.checkMark}>✓</Text> : null}
              </View>
              <View style={styles.checkMeta}>
                <Text style={styles.checkTitle}>Есть английский дубляж</Text>
                <Text style={styles.checkSub}>
                  Проверяет наличие EN-дорожки через Anikoto
                </Text>
              </View>
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionLabel}>СТАТУС</Text>
          <View style={styles.chipsWrap}>
            {STATUS_OPTIONS.map((opt) => {
              const active = (draft.status || '') === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key || 'all'}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setDraft((p) => ({ ...p, status: opt.key }))}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>СОРТИРОВКА</Text>
          <View style={styles.chipsWrap}>
            {ORDER_OPTIONS.map((opt) => {
              const active = (draft.order || 'popularity') === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setDraft((p) => ({ ...p, order: opt.key }))}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>ГОД ВЫХОДА</Text>
          <View style={styles.chipsWrap}>
            {YEAR_OPTIONS.map((opt) => {
              const active = (draft.yearPreset || '') === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key || 'all'}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setDraft((p) => ({ ...p, yearPreset: opt.key }))}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>РЕЙТИНГ MAL</Text>
          <View style={styles.chipsWrap}>
            {SCORE_OPTIONS.map((opt) => {
              const active = (draft.minScore || 0) === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setDraft((p) => ({ ...p, minScore: opt.key }))}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>ЖАНРЫ</Text>
          <View style={styles.chipsWrap}>
            {SHIKIMORI_GENRES.map((g) => {
              const active = (draft.genreIds || []).includes(g.id);
              return (
                <TouchableOpacity
                  key={g.id}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => toggleGenre(g.id)}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {g.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        <View style={styles.footer}>
          <View style={styles.footerRow}>
            {onRandom && (
              <TouchableOpacity
                style={styles.randomBtn}
                disabled={randomLoading}
                onPress={() => onRandom(draft)}
              >
                <Text style={styles.randomBtnText}>
                  {randomLoading ? 'Подбираем...' : 'Случайное'}
                </Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={styles.applyBtn}
              onPress={() => onApply(draft)}
            >
              <Text style={styles.applyBtnText}>Показать результаты</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop:
      Platform.OS === 'ios'
        ? 48
        : Platform.OS === 'android'
        ? Math.max(36, (RNStatusBar.currentHeight || 28) + 10)
        : 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerBackBtn: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerBackText: {
    color: COLORS.textPrimary,
    fontSize: 22,
    fontWeight: '500',
  },
  headerTitle: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 17,
    fontWeight: '700',
    marginLeft: 4,
  },
  resetText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 28,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  sectionLabel: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    marginTop: 18,
    marginBottom: 10,
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
  },
  chipActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  chipText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  checksList: {
    gap: 8,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  checkRowActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: COLORS.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  checkMark: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  checkMeta: {
    flex: 1,
  },
  checkTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  checkSub: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  footer: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'android' ? 46 : 16,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.bg,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  randomBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.accent,
    minHeight: 46,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  randomBtnText: {
    color: '#EDE9FE',
    fontSize: 14,
    fontWeight: '700',
  },
  applyBtn: {
    flex: 1,
    backgroundColor: COLORS.accent,
    minHeight: 46,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});
