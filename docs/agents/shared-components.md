# Shared components

Use React Native primitives and `styled-components/native`. Preserve touch, web, keyboard and TV remote behavior.

1. Reuse an existing control where possible. Keep each component in one platform-neutral file. The [toast exports](../../apps/shared/package.json) are a documented exception.
2. Export controls through [the component barrel](../../apps/shared/src/components/index.ts) for `@repo/shared/native`. Only new entry points need package exports.
3. Add normal, disabled and error examples where useful to the [development Components screen](<../../apps/native/src/app/(tabs)/components.tsx>). Only this screen can use untranslated example text.
4. Run `pnpm.cmd --filter @repo/shared check` and `pnpm.cmd --filter @repo/native check`. Follow [AGENTS.md](../../AGENTS.md#validation) for bundling and manual checks.

## Styling and focus

- [Theme](../../apps/shared/src/config/theme.ts) spacing, radius, border, font and line-height values include units. Interpolate directly. Use explicit rem line heights for precise native typography.
- Theme colors resolve in styled templates and shared `Text`. Use `useThemeColors()` for raw icon, placeholder and inline colors.
- Keep visible keyboard and D-pad focus. Use `${outlineOffset('2px')}` in focus styles. Raw `outline-offset` can crash Android TV.
- Use transient props for persistent state. Web can drop a styled Pressable's `style` callback. Use `:active` for simple feedback and explicit state for complex interactions. Pass styles directly to children on native.
- Register Lucide icons by their original names in [icons.ts](../../apps/shared/src/assets/icons.ts). Render `<Icon.Eye />` from `@repo/shared/native`. Buttons supply the text and icon color. Use `TextProvider` and `IconProvider` for custom groups.

## Interactions

- Supply roles, labels and accessibility state. Use `aria-hidden` for decorative SVGs on web. Set expanded state on menu and drawer triggers.
- Web maps `editable={false}` to read-only. Add `disabled` when needed. Wrap multiline inputs in a `Pressable` if they miss presses.
- Use `Select` for an input-like trigger and `Dropdown` for custom triggers. Keep the `Modal` fallback on native, mobile web and browsers without anchored popovers. Set popover insets explicitly on desktop.
- Use `keyboardShouldPersistTaps="handled"` on scrolling pages with inline menus. Keep backdrop hit testing on a plain `View` with `pointerEvents="box-none"`.
