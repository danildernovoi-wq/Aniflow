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

export function isContinuationPartTitle(title: string): boolean {
  const t = String(title || '').trim();
  if (!t) return false;
  if (/(?:^|[\s.:,\-–])(?:часть|part|cour|кур)\s*(?:[2-9]|ii|iii|iv)\b/i.test(t)) {
    return true;
  }
  if (/\b(?:2nd|3rd|4th)\s*(?:cour|part)\b/i.test(t)) {
    return true;
  }
  if (/заключительная\s+глава|final\s+chapters?/i.test(t)) {
    return true;
  }
  return false;
}

export interface GroupedSeason {
  seasonNumber: number;
  primaryNode: FranchiseNode;
  parts: FranchiseNode[];
  totalEpisodes: number;
}

export function groupMainSeasonNodes(
  nodes: FranchiseNode[],
  currentMalId?: string
): GroupedSeason[] {
  const mainSeasons = getMainSeasonNodes(nodes, currentMalId);
  const groups: GroupedSeason[] = [];

  for (const node of mainSeasons) {
    if (groups.length > 0 && isContinuationPartTitle(node.titleRu)) {
      groups[groups.length - 1].parts.push(node);
    } else {
      groups.push({
        seasonNumber: groups.length + 1,
        primaryNode: node,
        parts: [node],
        totalEpisodes: 0,
      });
    }
  }

  for (const g of groups) {
    g.totalEpisodes = g.parts.reduce(
      (sum, p) => sum + Math.max(0, Number(p.episodesTotal || 0)),
      0
    );
  }
  return groups;
}

export function getPartEpisodeOffset(group: GroupedSeason, malId: string): number {
  let offset = 0;
  for (const p of group.parts) {
    if (p.malId === malId) return offset;
    offset += Math.max(1, Number(p.episodesTotal || 0));
  }
  return 0;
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
  const flatIdx = mainSeasons.findIndex((n) => n.malId === currentMalId);
  const grouped = groupMainSeasonNodes(nodes, currentMalId);
  const curGroup = grouped.find((g) => g.parts.some((p) => p.malId === currentMalId));

  if (mainSeasons.length === 0 || flatIdx < 0 || !curGroup) {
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
  const nextNode = flatIdx + 1 < mainSeasons.length ? mainSeasons[flatIdx + 1] : null;
  const nextGroup = nextNode
    ? grouped.find((g) => g.parts.some((p) => p.malId === nextNode.malId))
    : undefined;

  return {
    franchiseKey: `f-${root.malId}`,
    franchiseTitle: rootTitle,
    currentSeasonNumber: curGroup.seasonNumber,
    totalSeasons: grouped.length,
    nextNode,
    nextSeasonNumber: nextGroup ? nextGroup.seasonNumber : null,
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
