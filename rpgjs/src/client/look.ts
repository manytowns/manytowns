let values: CSSStyleDeclaration | undefined;

/** A color or font of the game's look, for what is drawn without CSS: `look("panel")`. */
export function look(name: string): string {
  values ??= getComputedStyle(document.documentElement);
  return values.getPropertyValue(`--${name}`).trim();
}
