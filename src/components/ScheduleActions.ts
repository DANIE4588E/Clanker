import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { nextRun } from '@/lib/schedules/cron';
import { runScheduleNow } from '@/lib/schedules/runner';
import { deviceChoices, deviceLabel } from '@/lib/schedules/where';
import { useChats } from '@/store/chats';
import { ANY_DEVICE, limitReached, useSchedules, type Schedule } from '@/store/schedules';
import { useUI } from '@/store/ui';
import { choose, confirm, notify } from './Dialogs';
import { openProjectChat } from './ProjectMenu';

/** When a schedule runs next, or null when it won't (paused, a one-off that has run, or done all its runs). */
export function nextOf(s: Schedule, from = Date.now()): number | null {
  if (!s.enabled || limitReached(s)) return null;
  try {
    return nextRun(s.when, s.timezone, from);
  } catch {
    return null;
  }
}

const DAY = 86_400_000;

/** The time now, as of the last minute: re-renders every minute so "Next …" and "Today …" stay right. */
export function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** A time soon in few words: "Today 08:00", "Tomorrow 08:00", "Mon 08:00", "18 Dec 08:00". */
export function shortTime(t: number, now = Date.now()) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date(now).setHours(0, 0, 0, 0);
  const day = new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day - today) / DAY);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} ${time}`;
}

/** What a schedule's row says under its name: running, paused, or when it runs next. */
export function statusOf(s: Schedule) {
  if (s.lastRun?.status === 'running') return `Running${s.lastRun.deviceName ? ` on ${s.lastRun.deviceName}` : ''}`;
  if (!s.enabled) return 'Paused';
  if (limitReached(s)) return `Done: ran ${s.maxRuns} time${s.maxRuns === 1 ? '' : 's'}`;
  const next = nextOf(s);
  if (next === null) return s.lastRun ? 'Done' : 'Not due again';
  return `Next ${shortTime(next)}`;
}

/** Opens one of a schedule's chats. */
export function openScheduleChat(chatId: string) {
  const c = useChats.getState().conversations[chatId];
  if (!c) return notify('That chat was deleted');
  if (c.projectId) return openProjectChat(c.projectId, chatId);
  useUI.getState().open(chatId);
  router.dismissTo('/');
}

/** Opens the form for a new schedule, or to change one. */
export const editSchedule = (id?: string) => router.push({ pathname: '/schedules/edit', params: id ? { id } : {} });

/** Starts a new chat with `text` in the box, to set up or change a schedule there. */
export function scheduleInChat(text: string) {
  useUI.getState().startWith({ attachments: [], text, send: false });
  if (router.canDismiss()) router.dismissTo('/');
}

export const newScheduleInChat = () => scheduleInChat('Schedule a task: ');

export const editScheduleInChat = (s: Schedule) => scheduleInChat(`Change my schedule "${s.title}" (id ${s.id}): `);

export function runNow(s: Schedule) {
  try {
    void Promise.resolve(runScheduleNow(s.id)).catch((e) => notify('Couldn’t run it', e instanceof Error ? e.message : String(e)));
  } catch (e) {
    notify('Couldn’t run it', e instanceof Error ? e.message : String(e));
  }
}

/**
 * Picks the device a schedule runs on: this one, a paired one, or Automatic (experimental).
 * `current` is the device it's set to now.
 */
export function pickScheduleDevice(current: string, onPick: (id: string) => void) {
  const choices = deviceChoices();
  choose({
    title: 'Runs on',
    message: 'It runs only there, at its set times, while Clanker is open (on a phone: open, or with “Stay reachable” on). Its chats sync to your other devices.',
    choices: [
      ...choices.map((d) => ({
        label: d.self ? `This device (${d.name})` : d.name,
        icon: { feather: d.phone ? 'smartphone' : 'monitor' } as const,
        selected: current === d.id,
        onPress: () => onPick(d.id),
      })),
      ...(current !== ANY_DEVICE && !choices.some((d) => d.id === current)
        ? [{ label: deviceLabel(current), icon: { feather: 'alert-circle' } as const, selected: true, onPress: () => onPick(current) }]
        : []),
      {
        label: 'Automatic (experimental)',
        detail: 'Whichever device is online when it’s due, computers first',
        icon: { feather: 'shuffle' } as const,
        selected: current === ANY_DEVICE,
        onPress: () => onPick(ANY_DEVICE),
      },
    ],
  });
}

export function confirmDeleteSchedule(s: Schedule, onDeleted?: () => void) {
  confirm({
    title: `Delete "${s.title}"?`,
    message: 'It stops running on all your devices. Chats its runs made stay.',
    confirmLabel: 'Delete',
    destructive: true,
    onConfirm: () => {
      useSchedules.getState().remove(s.id);
      onDeleted?.();
    },
  });
}
