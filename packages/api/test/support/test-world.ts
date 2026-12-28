import { schema, type Db } from "@manytowns/db";

type Room = typeof schema.rooms.$inferInsert;

/** Hubs by slug, each with its rooms, in the order they are listed. */
const HUBS: {
  slug: string;
  name: string;
  description: string;
  visibility: "public" | "staff";
  rooms: Pick<
    Room,
    "path" | "name" | "description" | "sortOrder" | "overlayPolicy" | "isEntry" | "isListed"
  >[];
}[] = [
  {
    slug: "oldtown",
    name: "Oldtown",
    description: "The Oldtown hub and primary social space.",
    visibility: "public",
    rooms: [
      {
        path: "maps/demo/mainstreet.wam",
        name: "Main Street",
        description: "Oldtown's main drag and primary entry.",
        sortOrder: 10,
        overlayPolicy: "merge",
        isEntry: true,
      },
      {
        path: "maps/interiors/tenement-48.wam",
        name: "Tenement Hall",
        description: "Four private homes opening onto a shared tenement hall.",
        sortOrder: 16,
        overlayPolicy: "merge",
        isListed: false,
      },
      {
        path: "maps/interiors/shelter.wam",
        name: "Shelter",
        description: "A small walled interior.",
        sortOrder: 20,
        overlayPolicy: "merge",
      },
      {
        path: "maps/demo/crossroads.wam",
        name: "Crossroads",
        description: "A crossing at the edge of town.",
        sortOrder: 30,
        overlayPolicy: "merge",
      },
      {
        path: "maps/interiors/old-gatehouse.wam",
        name: "Old Gatehouse",
        description: "A compact furnished interior for the gatehouse.",
        sortOrder: 31,
        overlayPolicy: "merge",
        isListed: false,
      },
    ],
  },
  {
    slug: "module-staging",
    name: "Module Staging",
    description: "A lobby for module doors and shakedown staging.",
    visibility: "public",
    rooms: [
      {
        path: "maps/lobby/module-lobby.wam",
        name: "Module Lobby",
        description: "Staging for modules and generated antechambers.",
        sortOrder: 100,
        overlayPolicy: "regenerate",
        isEntry: true,
      },
    ],
  },
  {
    slug: "audio-yard",
    name: "Audio Test Yard",
    description: "A small public space for checking proximity audio behavior.",
    visibility: "public",
    rooms: [
      {
        path: "maps/demo/spatial-audio.wam",
        name: "Spatial Audio Demo",
        description: "A test yard for point and zone audio sources.",
        sortOrder: 200,
        overlayPolicy: "regenerate",
        isEntry: true,
      },
    ],
  },
  {
    slug: "builder-gallery",
    name: "Builder Gallery",
    description: "Staff-only composition and asset review rooms.",
    visibility: "staff",
    rooms: [
      {
        path: "maps/zoo/lobby.wam",
        name: "The Zoo",
        description: "Staff entry to the generated composition gallery.",
        sortOrder: 900,
        overlayPolicy: "regenerate",
        isEntry: true,
      },
      {
        path: "maps/zoo/buildings.wam",
        name: "Zoo: Buildings",
        description: "Staff-only buildings composition gallery.",
        sortOrder: 910,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/composition.wam",
        name: "Zoo: Composition",
        description: "Staff-only composition composition gallery.",
        sortOrder: 911,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/depth.wam",
        name: "Zoo: Depth",
        description: "Staff-only depth composition gallery.",
        sortOrder: 912,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/elevation.wam",
        name: "Zoo: Elevation",
        description: "Staff-only elevation composition gallery.",
        sortOrder: 913,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/fences.wam",
        name: "Zoo: Fences",
        description: "Staff-only fences composition gallery.",
        sortOrder: 914,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/props.wam",
        name: "Zoo: Props",
        description: "Staff-only props composition gallery.",
        sortOrder: 915,
        overlayPolicy: "regenerate",
      },
      {
        path: "maps/zoo/terrain.wam",
        name: "Zoo: Terrain",
        description: "Staff-only terrain composition gallery.",
        sortOrder: 916,
        overlayPolicy: "regenerate",
      },
    ],
  },
  {
    slug: "pipeline-lab",
    name: "Pipeline Lab",
    description: "Staff-only generator and validation test rooms.",
    visibility: "staff",
    rooms: [
      {
        path: "maps/sandbox/build-sandbox.wam",
        name: "Build Sandbox",
        description: "Staff surface for testing claimable building plots and overlays.",
        sortOrder: 800,
        overlayPolicy: "merge",
      },
      {
        path: "maps/test/generator-test.wam",
        name: "Generator Test Room",
        description: "Synthetic generator smoke-test room.",
        sortOrder: 1000,
        overlayPolicy: "regenerate",
      },
    ],
  },
];

/** The world, hubs and rooms that the room and travel tests start from, in an engine database. */
export async function fillTestWorld(db: Db): Promise<void> {
  const [world] = await db
    .insert(schema.worlds)
    .values({ slug: "test-dev", name: "Test / Dev", isDefault: true })
    .returning();
  for (const [sortOrder, { rooms, ...hub }] of HUBS.entries()) {
    const [added] = await db
      .insert(schema.hubs)
      .values({ ...hub, sortOrder, worldId: world!.id })
      .returning();
    await db.insert(schema.rooms).values(
      rooms.map((room) => ({
        ...room,
        worldId: world!.id,
        hubId: added!.id,
        visibility: hub.visibility,
        source: "compiler" as const,
      })),
    );
  }
}
