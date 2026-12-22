/**
 * Lets changes to a chat or project that belongs to another device be told to that device as well.
 * The stores name the actions here as they're made; ./hosted, which knows whose is whose, does the
 * telling. Apart from both, so neither has to import the other.
 */
type Tell = (kind: 'chat' | 'project', id: string, action: string, args: unknown[]) => void;

let tell: Tell = () => {};
export const setTelling = (fn: Tell) => void (tell = fn);

export const CHAT_ACTIONS = ['rename', 'remove', 'setModel', 'setRemoteModel', 'setPinned', 'setArchived', 'setGoal', 'setMode', 'grantTool', 'setStudy', 'setTodos', 'switchVersion'] as const;
export const PROJECT_ACTIONS = ['update', 'setPinned', 'remove'] as const;

/** Has a store's actions, which take the id first, tell the device it belongs to too. Before anything else uses the store. */
export function tellOwner(kind: 'chat' | 'project', state: object, actions: readonly string[]) {
  const all = state as Record<string, (...args: unknown[]) => unknown>;
  for (const name of actions) {
    const own = all[name];
    all[name] = (id, ...args) => {
      tell(kind, id as string, name, args);
      return own(id, ...args);
    };
  }
}
