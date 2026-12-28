/**
 * Stands in, on the map page, for the server modules (files, hashes, pictures)
 * the compiler imports but never calls while it draws a map in the browser.
 */
const none = (): never => {
  throw new Error("This only works on the server.");
};

export const mkdirSync = none;
export const readFileSync = none;
export const writeFileSync = none;
export const existsSync = (): boolean => false;
export class PNG {}

/** Area ids are hashes of their names. The page never shows or keeps them. */
export const createHash = () => {
  const hash = {
    update: () => hash,
    digest: (encoding?: string) =>
      encoding
        ? "0".repeat(64)
        : Object.assign(new Uint8Array(32), { toString: () => "0".repeat(64) }),
  };
  return hash;
};
export default {};
