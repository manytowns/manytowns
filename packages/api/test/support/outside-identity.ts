import type { OutsideIdentity } from "../../src/outside-identity.ts";

/** A made-up game with accounts of its own, for what never asks the database. */
export const guildIdentity: OutsideIdentity = {
  name: "Guild",
  fromHeaders: () => null,
  find: async () => ({}),
  of: () => null,
  subject: (id) => `guild:${id}`,
  link: () => ({}),
  unchanged: () => [],
  forAudit: () => ({}),
  auditLabels: {},
  ofCharacter: () => null,
  source: { slug: "guild-accounts", emailAttribute: "guild_email", credentials: "Guild Hall" },
  voters: "guild_member",
};
