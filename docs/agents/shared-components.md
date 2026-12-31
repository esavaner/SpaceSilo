# Shared components

Reuse and export controls in [`@repo/shared/native`](../../apps/shared/src/components/index.ts). Prefer one file with React Native primitives and `styled-components/native`. Update [package exports](../../apps/shared/package.json) only for new entry points.

## Layout and focus

- Use [theme](../../apps/shared/src/config/theme.ts) dimensions with units, `rem` line heights, theme placeholders in styled templates and `useThemeColors()` for raw colors.
- Keep keyboard and D-pad focus visible with `${focusOutline()}` or `${outlineOffset('2px')}`. **Raw `outline-offset` can crash Android TV.** Reserve outlines for focus, errors and selection.
- Set roles, labels and state, including `expanded` on triggers. Hide decorative web SVGs with `aria-hidden`. Register [Lucide icons](../../apps/shared/src/assets/icon-set.ts) by original name. Buttons supply colors. Give `IconButton` an `accessibilityLabel` for screen readers and web tooltips.
- Use one `SettingsPanel` per save, `ListRow` for results, `Disclosure` for details and `EmptyState compact` inside panels. Modal bodies default to compact.
- [SideDrawer](../../apps/shared/src/components/side-drawer.tsx) shares [navigation](../../apps/native/src/components/navigation.tsx) across desktop push, overlay and TV rail. Expand the rail over content to preserve Gallery focus.

## Dialogs and inputs

**Keep submit enabled until saving.** Validate on submit. Put errors below fields with `error` or `InputInfo error`. Reserve `ErrorMessage` for load failures.

- **Saving** — Return the submit promise or pass `loading`. Buttons disable while loading. Block cancel and backdrop dismissal while saving.
- **Dialogs** — Use [FormModal](../../apps/native/src/components/modals/Confirm.modal.tsx) for cancel/confirm. Otherwise put `ModalButtons` directly under [Modal](../../apps/shared/src/components/modal.tsx). Right-align actions, primary last. Let labels wrap. Use `size="wide"` for editors, columns and detailed lists. Keep loading and empty states in the scrolling body.
- **Fields** — Set `required` and `info` as needed. Use `FieldLabel` for groups and `SearchInput` for search. Translate `clearLabel` for clear buttons and `closeLabel` for dialogs, selects and menus.
- **Keyboard** — Share the guarded submit handler with [formInputActions](../../apps/native/src/components/FormInput.tsx). Web Enter and native Done submit. Next advances focus. Use `useInputSequence` for plain inputs.
- **Files** — `Dropzone` routes drops and browser picks to `onWebFiles`. Use `accept` for browser filtering and `onPress` for native picking.

## Menus

- Use `Select` for field triggers, `Dropdown` for custom triggers, `DropdownAction` for commands and `DropdownChoice` for choices. Mark destructive actions and options `destructive`.
- Set desktop popover insets and preserve modal fallback elsewhere. Inline menus need `keyboardShouldPersistTaps="handled"` on the scroll view and a plain `View` with `pointerEvents="box-none"` for backdrop hits.

## Platform behavior

- [FullScreenModal](../../apps/shared/src/components/full-screen-modal.tsx) handles system bars and web scroll locking. Keep [ModalSurface](../../apps/shared/src/components/modal-surface.tsx) around the app and each modal window for Android 12+ blur. Older Android and TV use a scrim. Native download errors use a system alert above the viewer.
- On web, `editable={false}` means read-only. Add `disabled` if needed. If multiline taps miss, wrap the input in `Pressable`. Styled `Pressable` may drop `style` callbacks. Use `:active` on web, transient props for persistent state and direct child styles on native.
- Use the [toast helper](../../apps/native/src/lib/toast.ts). Preserve native taps and web click, Enter and Space.

## Validation

Show normal, disabled and error cases on the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>). Only this screen allows untranslated examples. [Check shared and native](../../README.md#validation).
