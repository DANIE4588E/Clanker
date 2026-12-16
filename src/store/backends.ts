import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import type { RemoteBackend } from '@/lib/remote/types';
import { apiKeys, jsonFileStorage } from '@/lib/storage';

interface BackendsState {
  remotes: RemoteBackend[];
  selected: string;
  /** The paired device new chats run on, when it isn't this one; `selected` is "local" then. */
  device: string | null;
  select: (id: string) => void;
  selectDevice: (id: string) => void;
  save: (backend: RemoteBackend) => void;
  remove: (id: string) => void;
}

export const useBackends = create<BackendsState>()(persist((set) => ({
  remotes: [],
  selected: 'local',
  device: null,
  select: (selected) => set({ selected, device: null }),
  selectDevice: (device) => set({ selected: 'local', device }),
  // Updated in place: selecting a backend refreshes its models, which mustn't reorder the list.
  save: (backend) =>
    set((s) => ({
      remotes: s.remotes.some((b) => b.id === backend.id)
        ? s.remotes.map((b) => (b.id === backend.id ? backend : b))
        : [...s.remotes, backend],
    })),
  remove: (id) => {
    void apiKeys.remove(`bridge_${id}`);
    set((s) => ({ remotes: s.remotes.filter((b) => b.id !== id), selected: s.selected === id ? 'local' : s.selected }));
  },
}), { name: 'backends', storage: jsonFileStorage }));

// Like the model, the backend for new chats is each page's own pick (see store/settings).
mirror('backends', useBackends, {
  own: ['selected', 'device'],
  ownActions: ['select', 'selectDevice'],
  settle: ({ selected, remotes }: BackendsState) =>
    selected === 'local' || remotes.some((b) => b.id === selected) ? null : { selected: 'local' },
});
