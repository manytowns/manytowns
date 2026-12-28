/** What a game's own currency is called at its tables. */

let name = "local currency";

/** The page knows it once the server answers. A game without a currency has no use for it. */
export function nameMoney(word: string | null): void {
  name = word?.trim() || "local currency";
}

export const money = (much: number | string): string => `${much} ${name}`;

/** What a chip stands for. */
export const chipLine = (): string => `For ${name}, one a chip`;
