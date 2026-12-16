import { useEffect } from 'react';
import { useAsks } from '@/store/asks';
import { choose, confirm } from './Dialogs';

/** Mount once, at the root: shows what the app's work asks (see store/asks), one at a time. */
export function Asks() {
  const ask = useAsks((s) => s.asks[0]);
  useEffect(() => {
    if (!ask) return;
    const { id, title, message, choices } = ask;
    const answer = (value: string | null) => useAsks.getState().answer(id, value);
    // Answered somewhere else in the meantime, its dialog closes here too.
    return choices
      ? choose({
          title,
          message,
          choices: choices.map((c) => ({ label: c.label, icon: { feather: c.icon }, onPress: () => answer(c.value) })),
          onDismiss: () => answer(null),
        })
      : confirm({ title, message, confirmLabel: 'OK', noCancel: true, onConfirm: () => answer(null), onDismiss: () => answer(null) });
  }, [ask]);
  return null;
}
