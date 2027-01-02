import { useState } from 'react';
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { create } from 'zustand';
import { DIALOG_MAX, useWideLayout } from '@/lib/layout';
import { popupRadius, useTheme } from '@/lib/theme';
import { MenuGlyph, type MenuIcon } from './ContextMenu';

/**
 * Themed dialogs, called from anywhere and shown by the one DialogHost at the root. Android's
 * Alert can't color a button red or follow the dark theme, so confirmations go through here.
 */

type Confirm = {
  kind: 'confirm';
  title: string;
  message?: string;
  confirmLabel: string;
  /** Red confirm button, for deleting. */
  destructive?: boolean;
  /** Only the confirm button, for a notice. */
  noCancel?: boolean;
  /** In place of "Cancel"; with onCancel, a second choice rather than a way out. */
  cancelLabel?: string;
  /** Called by the cancel button only; tapping outside or going back still just closes. */
  onCancel?: () => void;
  onConfirm: () => void;
};

type Prompt = {
  kind: 'prompt';
  title: string;
  message?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel: string;
  maxLength?: number;
  /** Called with the trimmed text, which is never empty. */
  onSubmit: (text: string) => void;
};

export type Choice = { label: string; icon: MenuIcon; detail?: string; selected?: boolean; onPress: () => void };

type Choose = { kind: 'choose'; title: string; message?: string; choices: Choice[] };

/** Called when the dialog closes without a choice: the backdrop, Back, Cancel, or another dialog replacing it. */
type Dismissable = { onDismiss?: () => void };

type Dialog = (Confirm | Prompt | Choose) & Dismissable & { id: number };

const useDialogs = create<{ dialog: Dialog | null }>()(() => ({ dialog: null }));

let nextId = 1;
/** Shows a dialog. The function it returns closes it, if it's still up, without telling its owner. */
const show = (dialog: (Confirm | Prompt | Choose) & Dismissable) => {
  const replaced = useDialogs.getState().dialog;
  const id = nextId++;
  useDialogs.setState({ dialog: { ...dialog, id } });
  replaced?.onDismiss?.();
  return () => {
    if (useDialogs.getState().dialog?.id === id) close();
  };
};
const close = () => useDialogs.setState({ dialog: null });
/** Closes without a choice, telling the dialog's owner. */
const dismiss = () => {
  const open = useDialogs.getState().dialog;
  close();
  open?.onDismiss?.();
};

/**
 * An iPhone shows confirmations and notices in the system's own alert. That can't be closed from
 * here, so the function returned does nothing; the user answers it.
 */
const systemAlert = (opts: Omit<Confirm, 'kind'> & Dismissable) => {
  // One asking takes the place of any dialog of ours, as another of ours would.
  dismiss();
  Alert.alert(opts.title, opts.message, [
    ...(opts.noCancel ? [] : [{ text: opts.cancelLabel ?? 'Cancel', style: 'cancel' as const, onPress: opts.onCancel ?? opts.onDismiss }]),
    { text: opts.confirmLabel, style: opts.destructive ? 'destructive' : 'default', onPress: opts.onConfirm },
  ]);
  return () => {};
};

export const confirm = (opts: Omit<Confirm, 'kind'> & Dismissable) =>
  Platform.OS === 'ios' ? systemAlert(opts) : show({ kind: 'confirm', ...opts });
/** A notice with an OK button. */
export const notify = (title: string, message?: string) =>
  confirm({ title, message, confirmLabel: 'OK', noCancel: true, onConfirm: () => {} });
export const prompt = (opts: Omit<Prompt, 'kind'>) => show({ kind: 'prompt', ...opts });
export const choose = (opts: Omit<Choose, 'kind'> & Dismissable) => show({ kind: 'choose', ...opts });

/** True while any dialog is up (the desktop workbench hides its browsers, which would cover it). */
export const useDialogOpen = () => useDialogs((s) => !!s.dialog);

/** True while a dialog asking for text is up, with the keyboard open for it. */
export const usePromptOpen = () => useDialogs((s) => s.dialog?.kind === 'prompt');

/** Mount once, at the root, above every screen. */
export function DialogHost() {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const dialog = useDialogs((s) => s.dialog);

  // A choice or a confirmation may open the next dialog, so close this one before acting.
  const act = (fn: () => void) => {
    close();
    fn();
  };

  return (
    <Modal visible={!!dialog} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss}>
      <Pressable style={[styles.backdrop, { backgroundColor: colors.overlay }]} onPress={dismiss}>
        <Pressable
          style={[styles.dialog, wide && styles.dialogWide, { backgroundColor: colors.popover, borderColor: colors.popoverBorder }]}
          {...({ role: 'alertdialog' } as object)}
        >
          {dialog && (
            <>
              <Text style={[styles.title, wide && styles.titleWide, { color: colors.text }]}>{dialog.title}</Text>
              {/* A long message scrolls, so the buttons under it always stay in the card. It runs out
                  to the card's edge, where its scrollbar sits clear of the text and the corners. */}
              {!!dialog.message && (
                <ScrollView style={[styles.scroll, wide && styles.scrollWide]} contentContainerStyle={wide && styles.scrollInnerWide} bounces={false}>
                  <Text style={[styles.message, wide && styles.messageWide, { color: colors.textSecondary }]}>{dialog.message}</Text>
                </ScrollView>
              )}
              {dialog.kind === 'confirm' && (
                <View style={styles.buttons}>
                  {!dialog.noCancel && (
                    <Button
                      label={dialog.cancelLabel ?? 'Cancel'}
                      onPress={dialog.onCancel ? () => act(dialog.onCancel!) : dismiss}
                    />
                  )}
                  <Button
                    label={dialog.confirmLabel}
                    variant={dialog.destructive ? 'danger' : 'primary'}
                    onPress={() => act(dialog.onConfirm)}
                  />
                </View>
              )}
              {/* Keyed by the dialog, so a new prompt starts from its own initial text. */}
              {dialog.kind === 'prompt' && <PromptBody key={dialog.id} dialog={dialog} onDone={act} />}
              {dialog.kind === 'choose' && (
                <>
                  <ScrollView style={[styles.choices, wide && styles.scrollWide]} bounces={false}>
                    {dialog.choices.map((c, i) => (
                      <Pressable
                        // Two can share a label: one model from two providers.
                        key={`${i}-${c.label}`}
                        onPress={() => act(c.onPress)}
                        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                          styles.choice,
                          wide && styles.choiceWide,
                          (pressed || hovered) && { backgroundColor: colors.popoverHover },
                        ]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: c.selected }}
                      >
                        <MenuGlyph icon={c.icon} size={wide ? 18 : 20} color={colors.textSecondary} />
                        <View style={styles.choiceText}>
                          <Text numberOfLines={1} style={[styles.choiceLabel, wide && styles.choiceLabelWide, { color: colors.text }]}>
                            {c.label}
                          </Text>
                          {!!c.detail && (
                            <Text numberOfLines={1} style={[styles.choiceDetail, { color: colors.textTertiary }]}>
                              {c.detail}
                            </Text>
                          )}
                        </View>
                        {c.selected && <MenuGlyph icon={{ feather: 'check' }} size={18} color={colors.accentText} />}
                      </Pressable>
                    ))}
                  </ScrollView>
                  <View style={styles.buttons}>
                    <Button label="Cancel" onPress={dismiss} />
                  </View>
                </>
              )}
            </>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function PromptBody({ dialog, onDone }: { dialog: Prompt; onDone: (fn: () => void) => void }) {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const [text, setText] = useState(dialog.initial ?? '');
  const [focused, setFocused] = useState(false);
  const submit = () => {
    const t = text.trim();
    if (t) onDone(() => dialog.onSubmit(t));
  };
  return (
    <>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={dialog.placeholder}
        placeholderTextColor={colors.textTertiary}
        maxLength={dialog.maxLength}
        autoFocus
        selectTextOnFocus
        returnKeyType="done"
        onSubmitEditing={submit}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          styles.input,
          wide && styles.inputWide,
          // The box itself shows it has the keyboard, as the page's focus ring is off for text boxes.
          { color: colors.text, borderColor: focused && wide ? colors.accent : colors.border },
        ]}
      />
      <View style={styles.buttons}>
        <Button label="Cancel" onPress={close} />
        <Button label={dialog.confirmLabel} variant="primary" disabled={!text.trim()} onPress={submit} />
      </View>
    </>
  );
}

function Button({
  label,
  onPress,
  variant,
  disabled,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'danger';
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const bg = variant === 'danger' ? colors.danger : variant === 'primary' ? colors.sendBg : 'transparent';
  const fg = variant === 'danger' ? '#FFFFFF' : variant === 'primary' ? colors.sendFg : colors.textSecondary;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.button,
        wide && styles.buttonWide,
        { backgroundColor: bg },
        !variant && hovered && !disabled && { backgroundColor: colors.popoverHover },
        variant && hovered && !disabled && { opacity: 0.88 },
        (pressed || disabled) && { opacity: disabled ? 0.4 : 0.7 },
      ]}
    >
      <Text style={{ color: fg, fontSize: wide ? 14 : 16, fontWeight: variant ? '600' : '500' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: 28 },
  // Kept to a readable width on a tablet or desktop window rather than spanning it.
  dialog: { width: '100%', maxWidth: DIALOG_MAX, alignSelf: 'center', borderRadius: Platform.OS === 'ios' ? 32 : 24, padding: 22, gap: 14, borderWidth: StyleSheet.hairlineWidth, maxHeight: '80%' },
  dialogWide: {
    maxWidth: 420,
    borderRadius: popupRadius.dialog + 2,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 40,
    shadowOffset: { width: 0, height: 18 },
  },
  title: { fontSize: 19, fontWeight: '600' },
  titleWide: { fontSize: 16, lineHeight: 22 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  // Out to the card's edge, with the text kept where it was.
  scrollWide: { marginHorizontal: -20 },
  scrollInnerWide: { paddingHorizontal: 20 },
  message: { fontSize: 15, lineHeight: 21 },
  messageWide: { fontSize: 14, lineHeight: 20 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  inputWide: { borderRadius: 10, paddingVertical: 8, fontSize: 14 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 4 },
  button: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 999 },
  buttonWide: { height: 34, paddingVertical: 0, paddingHorizontal: 16, justifyContent: 'center' },
  choices: { marginHorizontal: -10, flexGrow: 0, flexShrink: 1 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 10, paddingVertical: 12, borderRadius: 12 },
  choiceWide: { gap: 12, paddingVertical: 8, marginHorizontal: 10, borderRadius: popupRadius.row + 2 },
  choiceText: { flex: 1 },
  choiceLabel: { fontSize: 16 },
  choiceLabelWide: { fontSize: 14 },
  choiceDetail: { fontSize: 13, marginTop: 1 },
});
