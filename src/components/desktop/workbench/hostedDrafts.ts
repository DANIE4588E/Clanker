type Draft = { text: string; original: string };

/** Drafts survive a chat switch, just like the local editor's drafts. The key includes the host. */
export const drafts = new Map<string, Draft>();
export const draftKey = (deviceId: string, chatId: string, path: string) => `${deviceId}\n${chatId}\n${path}`;
