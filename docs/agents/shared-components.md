# Shared components

Reuse controls from [`@repo/shared/native`](../../apps/shared/src/components/index.ts). Build new ones in a single platform-neutral file with React Native primitives and `styled-components/native`. Export through the same index. Only new entry points need [package exports](../../apps/shared/package.json). Toast has separate native and web implementations.

## Styling and focus

- Interpolate [theme dimensions](../../apps/shared/src/config/theme.ts) directly. They include units. Use explicit rem line heights for precise native typography.
- Theme colors resolve in styled templates and shared `Text`. Use `useThemeColors()` for raw colors.
- Keep keyboard and D-pad focus visible. Use `${outlineOffset('2px')}` because raw `outline-offset` can crash Android TV.
- Web can drop a styled Pressable's `style` callback. Use `:active` for simple feedback and transient props for persistent state. On native, pass styles directly to children.
- Register Lucide icons by original name in [icons.ts](../../apps/shared/src/assets/icons.ts). Use `<Icon.Eye />`. Buttons supply colors through `TextProvider` and `IconProvider`.

## Interactions

- Set accessible roles, labels and state, including expanded state on triggers. Hide decorative web SVGs with `aria-hidden`.
- On web, `editable={false}` means read-only. Add `disabled` as needed. Wrap multiline inputs in a `Pressable` if they miss taps.
- Use `Select` for input-like triggers and `Dropdown` for custom triggers. Set desktop popover insets explicitly. Keep the `Modal` fallback on native, mobile web and browsers without anchored popovers.
- For inline menus in scroll views, use `keyboardShouldPersistTaps="handled"`. Keep backdrop hit testing on a plain `View` with `pointerEvents="box-none"`.
- Use the [app toast helper](../../apps/native/src/lib/toast.ts) to classify feedback for Activity. The shared Toaster uses Sonner’s tap gesture on native. On web, Sonner exposes no whole-toast click handler, so its focusable toast handles clicks, Enter and Space.

## Validation

Add relevant normal, disabled and error examples to the [Components screen](<../../apps/native/src/app/(tabs)/components.tsx>). Only this screen allows untranslated examples. Run `pnpm.cmd --filter @repo/shared check` and `pnpm.cmd --filter @repo/native check`. Follow [AGENTS.md](../../AGENTS.md#validation) for bundling and manual checks.
