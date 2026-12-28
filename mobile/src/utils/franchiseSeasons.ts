import { FranchiseNode, WatchProgress } from '../types/anime';

export function isWatchableChronologyNode(
  node: FranchiseNode,
  currentMalId?: string
): boolean {
  if (node.malId === currentMalId) return true;
  const k = (node.kind || '').trim().toLowerCase();
  const junkKinds = [
    'реклам',
    'cm',
    'commercial',
    'клип',
    'music',
    'музык',
    'промо',
    'pv',
    'promo',
    'трейлер',
    'trailer',
    'тизер',
    'teaser',
  ];
  if (junkKinds.some((w) => k.includes(w))) return false;
  return true;
}

export function isMainSeasonNode(node: FranchiseNode, currentMalId?: string): boolean {
  if (node.inSequelChain === false) return false;
  if (node.status === 'anons' && node.malId !== currentMalId) return false;
  if (!node.year && node.malId !== currentMalId) return false;
  const k = (node.kind || '').trim().toLowerCase();
  if (
    k.includes('фильм') ||
    k.includes('movie') ||
    k.includes('ova') ||
    k.includes('спец') ||
    k.includes('special') ||
    k.includes('music') ||
    k.includes('клип') ||
    k.includes('pv') ||
    k.includes('cm') ||
    k.includes('реклама') ||
    k.includes('ad') ||
    k.includes('promotional')
  ) {
    return false;
  }
  if (k.includes('ona')) {
    return node.inSequelChain === true && ((node.episodesTotal || 0) >= 6 || node.malId === currentMalId);
  }
  return k === 'tv' || k.includes('тв') || k.includes('tv') || k.includes('сериал');
}

export function getMainSeasonNodes(
  nodes: FranchiseNode[],
  currentMalId?: string
): FranchiseNode[] {
  return nodes.filter((n) => isMainSeasonNode(n, currentMalId));
}

export interface FranchiseSeasonInfo {
  franchiseKey: string;
  franchiseTitle: string;
  currentSeasonNumber: number;
  totalSeasons: number;
  nextNode: FranchiseNode | null;
  nextSeasonNumber: number | null;
}

export function getFranchiseSeasonInfo(
  nodes: FranchiseNode[],
  currentMalId: string,
  fallbackTitle: string
): FranchiseSeasonInfo {
  const mainSeasons = getMainSeasonNodes(nodes, currentMalId);
  const idx = mainSeasons.findIndex((n) => n.malId === currentMalId);

  if (mainSeasons.length === 0 || idx < 0) {
    return {
      franchiseKey: `m-${currentMalId}`,
      franchiseTitle: fallbackTitle,
      currentSeasonNumber: 1,
      totalSeasons: 1,
      nextNode: null,
      nextSeasonNumber: null,
    };
  }

  const root = mainSeasons[0];
  const rootTitle = (root.titleRu || fallbackTitle).trim() || fallbackTitle;
  const nextNode = idx + 1 < mainSeasons.length ? mainSeasons[idx + 1] : null;

  return {
    franchiseKey: `f-${root.malId}`,
    franchiseTitle: rootTitle,
    currentSeasonNumber: idx + 1,
    totalSeasons: mainSeasons.length,
    nextNode,
    nextSeasonNumber: nextNode ? idx + 2 : null,
  };
}

export function dedupeWatchHistoryByFranchise(
  entries: WatchProgress[]
): WatchProgress[] {
  const byKey = new Map<string, WatchProgress>();
  for (const entry of entries) {
    const key = entry.franchiseKey ? entry.franchiseKey : `m-${entry.malId}`;
    const prev = byKey.get(key);
    if (!prev || (entry.updatedAt || 0) >= (prev.updatedAt || 0)) {
      byKey.set(key, entry);
    }
  }
  return Array.from(byKey.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
}
