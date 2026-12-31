# Shared components

Reuse and export controls in [`@repo/shared/native`](../../apps/shared/src/components/index.ts). Prefer one file with React Native primitives and `styled-components/native`. Only new entry points need [package exports](../../apps/shared/package.json).

## Layout and focus

- [SideDrawer](../../apps/shared/src/components/side-drawer.tsx) supports desktop push, modal overlay and persistent TV rail modes. All three use the same [navigation menu](../../apps/native/src/components/navigation.tsx). The rail expands over content so the focused Gallery row stays in place.
- [Theme](../../apps/shared/src/config/theme.ts) dimensions include units. Use rem for explicit line heights. Styled templates and shared `Text` resolve theme colors. Use `useThemeColors()` for raw colors.
- Use one `SettingsPanel` per save action. Group with headings, spacing and fills. Reserve outlines for focus, errors and selection.
- Keep keyboard and D-pad focus visible with `${focusOutline()}` or `${outlineOffset('2px')}`. Raw `outline-offset` can crash Android TV.
- Set accessible roles, labels and state, including expanded state on triggers. Hide decorative web SVGs with `aria-hidden`.
- Register Lucide icons by original name in [icon-set.ts](../../apps/shared/src/assets/icon-set.ts). Buttons provide text and icon colors.
- Use `IconButton` for a single icon and give it an `accessibilityLabel`. On web the shared button sets the tooltip on the underlying element because React Native Web filters out `title`.
- Use `ListRow` for search results and `Disclosure` for expandable details. Use `EmptyState compact` inside panels. Modal bodies already use compact states.

## Dialogs and inputs

- Use [FormModal](../../apps/native/src/components/modals/Confirm.modal.tsx) for cancel/confirm. Otherwise place `ModalButtons` directly under [Modal](../../apps/shared/src/components/modal.tsx). Right-align `FormActions` and `ModalButtons`, primary last. Let labels wrap.
- Return the submit promise or pass mutation state as `loading`. Keep submit buttons enabled until saving starts. Validate on submit and put errors below the affected controls. The shared button disables itself while loading. Forms also disable cancel and backdrop dismissal while saving. Pass a translated `closeLabel` to dialogs, selects and menus.
- [FullScreenModal](../../apps/shared/src/components/full-screen-modal.tsx) handles system bars and web scroll locking for dialogs, drawers, the loader and media viewer. Native download errors use a system alert so they appear above the viewer.
- Keep [ModalSurface](../../apps/shared/src/components/modal-surface.tsx) around the app and each modal window so Android 12+ can blur the layer behind a drawer or dialog. iOS and web blur the backdrop directly. Older Android devices and TV use a darker scrim.
- Use `ErrorMessage` for load failures. Use the field's `error` prop or `InputInfo error` for validation.
- Use `required` for mandatory fields and `info` for field-specific guidance. Use `FieldLabel` for grouped controls and `SearchInput` for searches. A translated `clearLabel` enables the shared clear button.
- Use [formInputActions](../../apps/native/src/components/FormInput.tsx) with the same guarded submit handler as the save button. Enter submits on web. Native Next moves focus and Done submits. Use `useInputSequence` for groups of plain inputs.
- `Dropzone` sends both dropped files and browser picker selections to `onWebFiles`. Supply `onPress` for the native picker and `accept` for the browser filter.
- Use `size="wide"` for editors, multi-column forms and detailed lists. Keep loading and empty states in the scrolling body. Only pickers may need separate scrolling.
- Choose `Select` for input-like triggers or `Dropdown` for custom triggers. Set desktop popover insets and retain modal fallback on native, mobile web and unsupported browsers.
- Use `DropdownAction` for commands and `DropdownChoice` for selectable rows. Set `destructive` on actions and `Select` options so their labels and icons use the theme's error color.
- For inline menus set `keyboardShouldPersistTaps="handled"` on the scroll view. Handle backdrop hits with a plain `View` and `pointerEvents="box-none"`.
- On web, `editable={false}` means read-only. Add `disabled` as needed. Wrap multiline inputs in a `Pressable` if taps miss.
- Styled `Pressable` can lose its `style` callback on web. Use `:active` for feedback, transient props for persistent state and direct child styles on native.
- Preserve tap on native and click, Enter and Space on web in `@repo/shared/native/toast`. Use the [app toast helper](../../apps/native/src/lib/toast.ts) for feedback.

## Validation

Show relevant normal, disabled and error cases on the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>). Only this screen allows untranslated examples. [Check both packages](../../README.md#validation) (`@repo/shared`, `@repo/native`).
