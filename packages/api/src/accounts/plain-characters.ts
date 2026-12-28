import type { FastifyInstance, FastifyReply } from "fastify";
import { and, asc, eq, inArray, ne, schema, type Db } from "@manytowns/db";
import {
  avatarAuthorityTier,
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
} from "../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import { loadSelectedCharacter, setSelectedCharacter } from "../character-selection.ts";
import type { ApiConfig } from "../config.ts";
import { findOrCreatePlayer } from "../identity.ts";
import { getCatalog } from "../lpc-catalog.ts";
import { aboutUrl } from "../routes/about.ts";
import { esc, layout, type LayoutOptions } from "../routes/_layout.ts";
import { loadOwnedCharacter, sendCharacterNotFound } from "../routes/viewer/character-access.ts";
import { enterWorldUrl } from "../routes/viewer/character-presentation.ts";
import { characterAvatarPreviewUrl } from "../woka.ts";

const NAME_LENGTH = 80;
const NOTES_LENGTH = 500;
/** Enough for anybody, and nobody can fill the database with them. */
const MOST_CHARACTERS = 20;

interface Values {
  name: string;
  notes: string;
}

/**
 * Characters in a game without sheets: a name, a look and notes. Goes on the site outside the
 * game, inside the login check and form parser of routes/viewer.ts. The look has its own page
 * (viewer/creator-routes.ts), which also makes a character the one they play.
 */
export function registerPlainCharacterRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
): void {
  const avatars = {
    avatarPublicUrl: config.avatarPublicUrl,
    avatarCacheSigningKey: config.avatarInternalToken,
  };
  const send = (reply: FastifyReply, title: string, body: string, options: LayoutOptions) =>
    reply
      .header("Cache-Control", "private, no-store")
      .type("text/html")
      .send(layout(config, title, body, options));
  const tools = (player: { isStaff: boolean; isGm: boolean }): LayoutOptions => ({
    showStaffTools: player.isStaff || player.isGm,
  });

  app.get("/characters", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const [characters, last, registry] = await Promise.all([
      db.query.characters.findMany({
        where: eq(schema.characters.playerId, player.id),
        orderBy: asc(schema.characters.name),
      }),
      loadSelectedCharacter(db, player.id),
      loadAvatarRegistryRecords(db),
    ]);
    if (characters.length === 0) return reply.redirect("/characters/new");
    const looks = await db
      .select({
        id: schema.characterAppearance.characterId,
        updatedAt: schema.characterAppearance.updatedAt,
      })
      .from(schema.characterAppearance)
      .where(
        inArray(
          schema.characterAppearance.characterId,
          characters.map(({ id }) => id),
        ),
      );
    const lookOf = new Map(looks.map(({ id, updatedAt }) => [id, updatedAt]));
    const policy = avatarPolicyCacheComponent(getCatalog(), registry);
    const tier = avatarAuthorityTier(player);

    const card = ({ id, name }: (typeof characters)[number]): string => {
      const look = lookOf.get(id);
      const picture = look
        ? `<img class="avatar-card" src="${esc(characterAvatarPreviewUrl(id, avatars, avatarEffectiveCacheComponent(look, policy, tier)))}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : "";
      const play = look
        ? `<form method="post" action="/characters/${id}/select" target="_top"><button class="btn btn-primary" type="submit" aria-label="Play as ${esc(name)}">Play</button></form>`
        : `<a class="btn" href="/characters/${id}/appearance">Choose a look</a>`;
      return `<article class="card${id === last?.id ? " selected-card" : ""}">
  <a class="card-main" href="/characters/${id}">
    <span class="avatar-box">${picture}</span>
    <span class="card-copy"><span class="name">${esc(name)}</span><span class="dim">Edit</span></span>
  </a>
  ${play}
</article>`;
    };
    // The one they played last comes first: most people have come back for that one.
    const inOrder = [
      ...characters.filter(({ id }) => id === last?.id),
      ...characters.filter(({ id }) => id !== last?.id),
    ];
    const more =
      characters.length < MOST_CHARACTERS
        ? `<div class="roster-footer"><a class="btn" href="/characters/new">New character</a></div>`
        : "";
    return send(
      reply,
      "Your characters",
      `<div class="cards">${inOrder.map(card).join("")}</div>${more}`,
      tools(player),
    );
  });

  app.get("/characters/new", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const steps = config.hasAboutPage
      ? `<p style="margin-bottom:1rem"><a href="${esc(aboutUrl(config))}#steps">New here? See the first steps</a></p>`
      : "";
    return send(reply, "New character", steps + newForm(), tools(player));
  });

  app.post<{ Body: Record<string, unknown> }>("/characters/new", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const values = valuesOf(request.body);
    const refuse = (code: number, problem: string) =>
      send(reply.code(code), "New character", newForm(values, problem), tools(player));
    const problem = problemWith(values);
    if (problem) return refuse(400, problem);

    const made = await db.transaction(async (tx) => {
      // One at a time for each person, or two tabs could both come in under the limit.
      await tx
        .select({ id: schema.players.id })
        .from(schema.players)
        .where(eq(schema.players.id, player.id))
        .for("update");
      const count = await tx.$count(schema.characters, eq(schema.characters.playerId, player.id));
      if (count >= MOST_CHARACTERS) return "full" as const;
      const [character] = await tx
        .insert(schema.characters)
        .values({ playerId: player.id, name: values.name, notes: values.notes || null })
        .onConflictDoNothing({ target: [schema.characters.playerId, schema.characters.name] })
        .returning({ id: schema.characters.id });
      return character ?? ("taken" as const);
    });
    if (made === "full") return refuse(409, `You have ${MOST_CHARACTERS} characters already.`);
    if (made === "taken") return refuse(409, NAME_TAKEN);
    return reply.redirect(`/characters/${made.id}/appearance`);
  });

  app.get<{ Params: { id: string }; Querystring: { saved?: string } }>(
    "/characters/:id",
    async (request, reply) => {
      const player = await findOrCreatePlayer(db, request.identity!, config);
      const character = await loadCharacter(player.id, request.params.id);
      if (!character) return sendCharacterNotFound(reply, config, tools(player).showStaffTools!);
      const saved = request.query.saved ? `<p class="ok-note" role="status">Saved.</p>` : "";
      return send(
        reply,
        character.name,
        saved + editForm(character.id, { name: character.name, notes: character.notes ?? "" }),
        tools(player),
      );
    },
  );

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/characters/:id",
    async (request, reply) => {
      const player = await findOrCreatePlayer(db, request.identity!, config);
      const character = await loadCharacter(player.id, request.params.id);
      if (!character) return sendCharacterNotFound(reply, config, tools(player).showStaffTools!);
      const values = valuesOf(request.body);
      const refuse = (code: number, problem: string) =>
        send(
          reply.code(code),
          character.name,
          editForm(character.id, values, problem),
          tools(player),
        );
      const problem = problemWith(values);
      if (problem) return refuse(400, problem);
      const taken = await db.query.characters.findFirst({
        columns: { id: true },
        where: and(
          eq(schema.characters.playerId, player.id),
          eq(schema.characters.name, values.name),
          ne(schema.characters.id, character.id),
        ),
      });
      if (taken) return refuse(409, NAME_TAKEN);
      await db
        .update(schema.characters)
        .set({ name: values.name, notes: values.notes || null, updatedAt: new Date() })
        .where(eq(schema.characters.id, character.id));
      return reply.redirect(`/characters/${character.id}?saved=1`);
    },
  );

  app.post<{ Params: { id: string } }>("/characters/:id/select", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const character = await loadCharacter(player.id, request.params.id);
    if (!character) return sendCharacterNotFound(reply, config, tools(player).showStaffTools!);
    const look = await db.query.characterAppearance.findFirst({
      columns: { characterId: true },
      where: eq(schema.characterAppearance.characterId, character.id),
    });
    if (!look) return reply.redirect(`/characters/${character.id}/appearance`);
    await setSelectedCharacter(db, player.id, character.id);
    return reply.redirect(enterWorldUrl(config));
  });

  /** Null for somebody else's, and for an address that never was one. */
  async function loadCharacter(playerId: string, id: string) {
    return UUID.test(id) ? loadOwnedCharacter(db, playerId, id) : undefined;
  }
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const NAME_TAKEN = "You already have a character with that name.";

function valuesOf(body: Record<string, unknown> | undefined): Values {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    // Without signs nobody sees: they can turn the text round them, or make two names look alike.
    name: text(body?.name)
      .replace(/\p{Cf}/gu, "")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim(),
    notes: text(body?.notes).replace(/\r\n?/gu, "\n").replaceAll("\0", "").trim(),
  };
}

function problemWith({ name, notes }: Values): string | null {
  if (!name) return "Give your character a name.";
  if (name.length > NAME_LENGTH) return `The name can have ${NAME_LENGTH} letters at most.`;
  if (notes.length > NOTES_LENGTH) return `The notes can have ${NOTES_LENGTH} letters at most.`;
  return null;
}

const fields = (values: Values, problem: string): string => `
  ${problem ? `<p class="err-note" role="alert">${esc(problem)}</p>` : ""}
  <label class="field"><span class="flabel">Name</span>
    <input name="name" value="${esc(values.name)}" maxlength="${NAME_LENGTH}" autocomplete="off" required></label>
  <label class="field field-stacked"><span class="flabel">Notes to yourself (optional)</span>
    <textarea name="notes" maxlength="${NOTES_LENGTH}" rows="5">${esc(values.notes)}</textarea></label>`;

const newForm = (values: Values = { name: "", notes: "" }, problem = ""): string => `
<form method="post" action="/characters/new" class="fields">${fields(values, problem)}
  <div class="actions"><button class="btn btn-primary" type="submit">Next: their look</button></div>
</form>`;

const editForm = (id: string, values: Values, problem = ""): string => `
<form method="post" action="/characters/${id}" class="fields">${fields(values, problem)}
  <div class="actions"><button class="btn btn-primary" type="submit">Save</button><a class="btn" href="/characters/${id}/appearance">Change their look</a></div>
</form>`;
