/**
 * Keeps client styles on the design tokens in client/src/styles/base.css.
 *
 * - font-size: use a --fs-* token. `em` and `%` stay allowed, because they size text relative to
 *   its context (a glyph inside a label) rather than picking a new step on the scale.
 * - z-index: 0–9 orders siblings inside one component. Anything that has to stack against other
 *   components uses a layer token (--z-raised, --z-sticky, --z-dropdown, --z-modal, --z-toast) or a
 *   named custom property, such as the Sound Manager's --sm-z-* stack.
 *
 * A deliberate exception takes a CSS disable comment that says why, for example
 *   stylelint-disable-next-line declaration-property-value-disallowed-list -- sized to a fixed graphic
 */
/** @type {import("stylelint").Config} */
export default {
  ignoreFiles: ["**/dist/**", "**/coverage/**", "**/node_modules/**"],
  rules: {
    "declaration-property-value-disallowed-list": [
      { "font-size": ["/\\d(px|rem)\\b/"] },
      { message: (_property, value) => `Use a --fs-* token instead of the literal font size "${value}"` },
    ],
    "declaration-property-value-allowed-list": [
      { "z-index": ["auto", "inherit", "initial", "unset", "/^-?\\d$/", "/var\\(--/"] },
      {
        message: (_property, value) =>
          `z-index "${value}" stacks across components: use a --z-* layer token (0–9 is for stacking inside one component)`,
      },
    ],
  },
};
