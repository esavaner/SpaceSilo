# Shared component rules

Read this before changing `apps/shared/src/components`.

## Required behavior

- Components must work on a real Expo device first and on web through react-native-web second.
- Keep one component per file. Do not introduce `.native.tsx` and `.web.tsx` variants unless an existing exception requires it.
- Keep web behavior and visual design. Web-only hover, cursor, outline, resize, and popover enhancements are allowed.
- Use `styled-components/native`.
- Import and export Lucide icons under their original names from `apps/shared/src/assets/icons.ts`.
- Ignore `apps/docs`.
- Every production user-facing string must use i18n. The shared component test page is the only translation exception.

## Workflow

1. Reuse existing shared patterns and React Native primitives.
2. Export a new component through `apps/shared/package.json` and the component barrel when required.
3. Add useful normal, error, and disabled examples to `apps/native/src/app/(tabs)/index.tsx`.
4. Rebuild shared because native consumes `dist`:

```powershell
pnpm.cmd --filter @repo/shared build
```

5. Validate after edits:

```powershell
pnpm.cmd --filter @repo/shared typecheck
pnpm.cmd --filter @repo/native typecheck
pnpm.cmd --filter @repo/shared lint
pnpm.cmd --filter @repo/native exec eslint <changed-files>
```

Run an Expo Android export only after dependency, package-export, or Metro/Babel changes. Do not start Expo or a browser for routine component work; describe the manual checks the user should perform.

## Platform lessons

### Styling

- Spacing, radius, border-weight, and font-size tokens are complete CSS strings with units. Interpolate them directly.
- Theme color placeholders resolve inside styled templates and `Text` color props. For raw props such as icon `color`, `placeholderTextColor`, or inline styles, use `useThemeColors()`.
- `style={({ pressed }) => ...}` on styled-components/native Pressables is dropped on web. Put persistent state in transient props and reserve the callback for native pressed feedback.
- For simple shared pressed feedback, styled `:active` works on native and web.
- Complex selectors such as `& > svg` and `*` are ignored on native. Pass properties directly when possible.
- Write focus offsets as `${outlineOffset('2px')}`, never raw `outline-offset`. styled-components passes it to native as a string, and `:focus-visible` maps to native focus, which crashes Android TV on its first focused view.
- A native percentage line height can resolve against the inherited font size. Use explicit rem values when a typography preset needs a precise line height.

### Inputs and interactions

- Native pseudo-selectors are not reliable for active state. Track focus/press state and pass transient props; retain CSS `:focus` and `:hover` on web.
- react-native-web maps `editable={false}` to `readOnly`, so web-only inputs may also need `disabled`.
- Wrap a web multiline `TextInput` behavior that does not support the required press event in `Pressable`.
- Give page-level `ScrollView` containers hosting inline modal menus `keyboardShouldPersistTaps="handled"` so the first tap is not consumed by keyboard dismissal.
- Keep modal backdrop hit testing on a plain React Native `View` with `pointerEvents="box-none"`.

### Menus and popovers

- Shared `Select` and `Dropdown` use `Modal` on mobile web and native.
- Desktop menus may use an anchored browser top-layer popover. Set every used inset explicitly because browser defaults can override alignment.
- `Select` has an input-like trigger; `Dropdown` accepts an arbitrary trigger.
- Browsers without required popover/CSS-anchor support fall back to the shared `Modal`.

### Icons and accessibility

- Import `Icon` from `@repo/shared/native` and render canonical names, for example `<Icon.Eye />`.
- `ThemeModeProvider` supplies `theme.colors.text.default` to Lucide icons. Shared `Button` supplies the button text color to nested icons.
- Shared `Button` also supplies the button text color to nested `Text` components.
- Pass `color` explicitly for a deliberate override. Use `IconProvider` or `TextProvider` for custom parent/icon or parent/text groups that need a shared inherited color.
- Use `role`, `aria-*`, `accessibilityLabel`, and `accessibilityState`.
- Do not pass `accessible={false}` to SVG icons on web; `aria-hidden` is safe.
- Absolute-positioned content is centered more reliably with a relative container and flex alignment than `top` plus `translateY(-50%)`.

### Side drawers

Import `SideDrawer` from `@repo/shared/native`. Supply `open`, `panel`, and caller-controlled `onClose`; `children` are required only when using push mode. Set an expanded accessibility state on the trigger. Nested drawers keep independent state, and the panel unmounts after closing.
