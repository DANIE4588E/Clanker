import type { Choice, ModelSection } from '@/components/ModelPicker';

/** What a favorite is saved under: its provider (or bridge) and model, or the Orchestrator pair. */
export const favoriteModelKey = (sourceId: string, model: string) => `${sourceId}/${model}`;
export const favoritePairKey = (pairId: string) => `orchestrator/${pairId}`;

/**
 * The model lists with each row marked as a favorite or not, and the favorites that are among them
 * repeated in a section on top, in the user's own order. They stay in their provider's list too, so
 * its order and usage still make sense. A search shows each match once, so it gets no such section.
 */
export function withFavorites(sections: ModelSection[], favorites: string[], searching: boolean, move: (key: string, target: string) => void): ModelSection[] {
  const chosen = new Set(favorites);
  const rows = new Map<string, { item: Choice; title: string }>();
  const marked = sections.map((section) => ({
    ...section,
    data: section.data.map((row) => {
      if (!row.favoriteKey) return row;
      const item = { ...row, favorite: chosen.has(row.favoriteKey) };
      if (item.favorite) rows.set(row.favoriteKey, { item, title: section.title });
      return item;
    }),
  }));
  const picked = favorites.flatMap((key) => rows.get(key) ?? []);
  if (searching || !picked.length) return marked;
  const data = picked.map(({ item, title }): Choice => ({
    ...item,
    key: `favorite-${item.key}`,
    // The same model from two providers says which is which.
    from: picked.some((o) => o.item !== item && o.item.display === item.display) ? title : undefined,
    moveTo: (target) => {
      if (target.favoriteKey) move(item.favoriteKey!, target.favoriteKey);
    },
  }));
  // The side chat's "Same as the chat" stays first: it's the default there.
  const at = marked[0]?.key === 'side-follow' ? 1 : 0;
  return [...marked.slice(0, at), { key: 'favorites', title: 'Favorites', data }, ...marked.slice(at)];
}
