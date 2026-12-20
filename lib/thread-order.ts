export type OrderableRoot = {
  id: string;
  updatedAt: number;
};

/**
 * Sort root threads for a bot:
 * - Regular threads come first: newly created / unranked threads (newest first),
 *   followed by ranked regular threads in their saved threadOrder.
 * - Thread bots (Reviewer, Lander, etc.) always follow at the end (preserving
 *   any saved relative order, otherwise newest first).
 * - Dream bot threads always appear last.
 */
export function sortBotRoots<T extends OrderableRoot>(
  roots: readonly T[],
  threadOrder: readonly string[],
  threadBotIds: ReadonlySet<string>,
  dreamThreadIds: ReadonlySet<string> = new Set(),
): T[] {
  const rank = new Map(threadOrder.map((id, idx) => [id, idx]));

  const unrankedNormal: T[] = [];
  const rankedNormal: T[] = [];
  const rankedBots: T[] = [];
  const unrankedBots: T[] = [];
  const dreams: T[] = [];

  for (const root of roots) {
    if (dreamThreadIds.has(root.id)) {
      dreams.push(root);
      continue;
    }
    const isBot = threadBotIds.has(root.id);
    const isRanked = rank.has(root.id);
    if (isBot && isRanked) rankedBots.push(root);
    else if (isBot) unrankedBots.push(root);
    else if (!isRanked) unrankedNormal.push(root);
    else rankedNormal.push(root);
  }

  unrankedNormal.sort((a, b) => b.updatedAt - a.updatedAt);
  rankedNormal.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  rankedBots.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  unrankedBots.sort((a, b) => b.updatedAt - a.updatedAt);
  dreams.sort((a, b) => b.updatedAt - a.updatedAt);

  return [
    ...unrankedNormal,
    ...rankedNormal,
    ...rankedBots,
    ...unrankedBots,
    ...dreams,
  ];
}

/**
 * Identify the single most recently active root thread independent of manual display order.
 * Auto-settle must NEVER settle this thread.
 */
export function mostRecentRootId<T extends OrderableRoot>(
  roots: readonly T[],
  activityOf: (root: T) => number = (r) => r.updatedAt,
): string | null {
  let bestId: string | null = null;
  let bestAt = -Infinity;
  for (const root of roots) {
    const at = activityOf(root);
    if (at > bestAt) {
      bestAt = at;
      bestId = root.id;
    }
  }
  return bestId;
}
