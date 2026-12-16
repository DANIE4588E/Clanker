import { useMemo } from 'react';
import { create } from 'zustand';
import { compactCommand, goalControl, planControl, studyControl } from '@/lib/commands';
import { useCompaction } from '@/lib/compact';
import { mirror } from '@/lib/mirror';
import { isWorking, useChats, type Conversation, type Message, type QueuedMessage } from '@/store/chats';

/**
 * A message on its way to the device its chat runs on (./hosted sends it). It's kept in the chat's
 * queue until that device has it, so it isn't lost; but with no reply running there's nothing for it
 * to wait behind, so it shows in the chat as sent rather than above the box as queued. Which one that
 * is isn't saved: after a restart mid-way, the message waits in the queue to be sent again.
 */
type Sending = { id: string; at: number };

export const useSending = create<Record<string, Sending | undefined>>(() => ({}));
mirror('sending', useSending);

const find = (queue: QueuedMessage[] | undefined, sending: Sending | undefined) =>
  sending && queue?.find((m) => m.unsent && m.id === sending.id);

/** The message of a chat that shows as sent while it's on its way. */
export const outgoingOf = (c: Pick<Conversation, 'id' | 'queue'> | undefined) => c && find(c.queue, useSending.getState()[c.id]);

/** Whether a message sent now would start a turn, rather than wait for one or only change the chat's mode. */
export function startsTurn(c: Conversation, text: string, attachments: unknown[]) {
  if (isWorking(c) || useCompaction.getState()[c.id]?.status === 'running' || outgoingOf(c)) return false;
  return attachments.length > 0 || !(goalControl(text) || planControl(text) || studyControl(text) || compactCommand(text));
}

export const setSending = (chatId: string, id: string) => useSending.setState({ [chatId]: { id, at: Date.now() } });

export function doneSending(chatId: string, id: string) {
  if (useSending.getState()[chatId]?.id === id) useSending.setState({ [chatId]: undefined });
}

/** The message on its way in a chat, if it shows as sent. */
export function useOutgoing(chatId: string | null | undefined): QueuedMessage | undefined {
  const sending = useSending((s) => (chatId ? s[chatId] : undefined));
  return useChats((s) => (chatId ? find(s.conversations[chatId]?.queue, sending) : undefined));
}

/** A chat's messages with the one on its way after them, and the reply it waits for. */
export function useWithOutgoing(chatId: string, messages: Message[]): Message[] {
  const outgoing = useOutgoing(chatId);
  const at = useSending((s) => s[chatId]?.at ?? 0);
  return useMemo(() => {
    if (!outgoing) return messages;
    const { id, text, attachments } = outgoing;
    return [
      ...messages,
      { id, role: 'user', content: [...attachments, ...(text ? [{ type: 'text' as const, text }] : [])], createdAt: at, status: 'done' },
      { id: `${id}-reply`, role: 'assistant', content: [], createdAt: at, status: 'streaming' },
    ];
  }, [messages, outgoing, at]);
}
