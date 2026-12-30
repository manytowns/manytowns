import type { FastifyInstance } from "fastify";
import { asc, eq, schema, type Db } from "@manytowns/db";
import {
  readShape,
  SHAPE_NAME_LENGTH,
  type SavedShape,
} from "@manytowns/wa-maps/src/plan/building-shapes.ts";
import { isUniqueViolation } from "./write-errors.ts";

/** More than anybody looks through, and few enough to send along with each map. */
export const MOST_SHAPES = 100;
const MAX_SHAPE_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

/** The buildings staff kept in the map maker. */
export async function loadShapes(db: Db): Promise<SavedShape[]> {
  const { buildingShapes: kept } = schema;
  const rows = await db
    .select({ id: kept.id, name: kept.name, shape: kept.shape })
    .from(kept)
    .orderBy(asc(kept.name));
  return rows.map(({ id, name, shape }) => ({ ...(shape as unknown as SavedShape), id, name }));
}

/** Register inside the manager's authenticated, origin-checked scope. */
export function registerBuildingShapesRoutes(app: FastifyInstance, db: Db): void {
  const { buildingShapes: kept } = schema;

  app.post<{ Body: { name?: unknown; building?: unknown; pieces?: unknown } | null }>(
    "/maps/shapes",
    { bodyLimit: MAX_SHAPE_BYTES },
    async (request, reply) => {
      const { name: said, building, pieces } = request.body ?? {};
      const name = typeof said === "string" ? said.trim() : "";
      if (!name || name.length > SHAPE_NAME_LENGTH) {
        return reply.code(400).send({ error: "Give it a name." });
      }
      const shape = readShape(building, pieces);
      if ("error" in shape) return reply.code(400).send({ error: shape.error });
      if ((await db.$count(kept)) >= MOST_SHAPES) {
        return reply
          .code(409)
          .send({ error: `There are ${MOST_SHAPES} saved shapes already. Remove one first.` });
      }
      try {
        const [row] = await db
          .insert(kept)
          .values({ name, shape: { ...shape }, createdBy: request.staffPlayer?.id ?? null })
          .returning({ id: kept.id });
        return await reply.send({ id: row!.id, name, ...shape });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return reply.code(409).send({ error: "There is a saved shape with that name already." });
      }
    },
  );

  /** Gone is gone, whoever took it away first. */
  app.post<{ Params: { id: string } }>("/maps/shapes/:id/remove", async (request, reply) => {
    const { id } = request.params;
    if (UUID.test(id)) await db.delete(kept).where(eq(kept.id, id));
    return reply.send({});
  });
}
