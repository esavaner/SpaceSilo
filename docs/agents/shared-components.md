# Shared components

Reuse [`@repo/shared/native` controls](../../apps/shared/src/components/index.ts). Add new controls to that index. Prefer one platform-neutral file with React Native primitives and `styled-components/native`. Only new entry points need [package exports](../../apps/shared/package.json).

## Layout and focus

- [Theme dimensions](../../apps/shared/src/config/theme.ts) include units. Use explicit rem line heights where needed. Styled templates and shared `Text` resolve theme colors. Use `useThemeColors()` for raw colors.
- Group settings saved together in one `SettingsPanel`. Use headings, spacing and fills for grouping. Reserve outlines for focus, errors and selection.
- Right-align `FormActions` or `ModalButtons`. Put the primary action last and let labels wrap.
- Keep keyboard and D-pad focus visible. Use `${focusOutline()}` or `${outlineOffset('2px')}` because raw `outline-offset` can crash Android TV.
- Set accessible roles, labels and state, including expanded state on triggers. Hide decorative web SVGs with `aria-hidden`.
- Register Lucide icons by original name in [icon-set.ts](../../apps/shared/src/assets/icon-set.ts). Use `<Icon.Eye />`. Buttons supply colors through `TextProvider` and `IconProvider`.

## Dialogs and inputs

- Use [FormModal](../../apps/native/src/components/modals/Confirm.modal.tsx) for cancel/confirm. For custom dialogs, put `ModalButtons` directly under [Modal](../../apps/shared/src/components/modal.tsx) so actions stay visible when space allows. Use `size="wide"` for editors, multi-column forms and detailed lists.
- Keep `LoadingState` and `EmptyState` in the scrolling body. Only add independent scrolling for pickers that need it.
- Use `Select` for input-like triggers and `Dropdown` for custom triggers. Set desktop popover insets explicitly. Keep the modal fallback for native, mobile web and browsers without anchored popovers.
- In scroll views with inline menus, set `keyboardShouldPersistTaps="handled"`. Use a plain `View` with `pointerEvents="box-none"` for backdrop hit testing.
- On web, `editable={false}` means read-only. Add `disabled` as needed. Wrap multiline inputs in a `Pressable` if taps miss.
- Web can drop a styled Pressable's `style` callback. Use `:active` for simple feedback and transient props for persistent state. On native, style children directly.
- Keep tap handling on native and click, Enter and Space on web in `@repo/shared/native/toast`. For app feedback use the [Activity-aware helper](../../apps/native/src/lib/toast.ts).

## Validation

Add relevant normal, disabled and error examples to the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>). Only this screen allows untranslated examples. [Check both packages](../../README.md#validation) (`@repo/shared` and `@repo/native`). Follow the [manual and bundling rules](../../AGENTS.md#validation).
