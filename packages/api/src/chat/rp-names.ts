/** A name as it is compared: two spellings that look the same are the same NPC. */
export const plain = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
