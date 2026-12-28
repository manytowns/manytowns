import { describe, expect, it } from "vitest";
import {
  type FetchLike,
  verifyServedEntityCollections,
} from "../tools/verify-served-entity-collections.ts";

const WAM_URL = "https://maps.example.test/maps/interiors/shelter.wam";
const PLAY_BASE_URL = "https://play.example.test";
const MAPS_BASE_URL = "https://maps.example.test";
const FURNITURE_URL = `${PLAY_BASE_URL}/collections/FurnitureCollection.json`;
const OFFICE_URL = `${PLAY_BASE_URL}/collections/OfficeCollection.json`;
const MT_URL = `${MAPS_BASE_URL}/maps/collections/props/PropCollection.json`;
const FURNITURE_IMAGE = `${PLAY_BASE_URL}/collections/Furniture/Chair/ChairGreyDown.png`;
const OFFICE_IMAGE = `${PLAY_BASE_URL}/collections/Office/Plant/Plant.png`;
const MT_IMAGE = `${MAPS_BASE_URL}/maps/collections/props/props/rocks/BONE_PILE.png`;
const CUSTOM_URL = `${PLAY_BASE_URL}/collections/StaffCustomPack.json`;
const CUSTOM_IMAGE = `${PLAY_BASE_URL}/collections/staff/custom.png`;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fixtureFetch(
  options: {
    descriptors?: { url: string; type: "file" }[];
    failingImage?: string;
    furnitureImagePath?: string;
  } = {},
): { fetchImpl: FetchLike; requested: string[]; redirects: RequestInit["redirect"][] } {
  const requested: string[] = [];
  const redirects: RequestInit["redirect"][] = [];
  const descriptors = options.descriptors ?? [
    { url: FURNITURE_URL, type: "file" },
    { url: OFFICE_URL, type: "file" },
    { url: MT_URL, type: "file" },
  ];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = input instanceof Request ? input.url : new URL(input).href;
    requested.push(url);
    redirects.push(init?.redirect);
    if (url === WAM_URL) return json({ entityCollections: descriptors });
    if (url === FURNITURE_URL) {
      return json({
        collection: [
          {
            name: "Chair",
            imagePath: options.furnitureImagePath ?? "Furniture/Chair/ChairGreyDown.png",
          },
        ],
      });
    }
    if (url === OFFICE_URL) {
      return json({ collection: [{ name: "Plant", imagePath: "Office/Plant/Plant.png" }] });
    }
    if (url === MT_URL) {
      return json({ collection: [{ name: "Bone Pile", imagePath: "props/rocks/BONE_PILE.png" }] });
    }
    if (url === CUSTOM_URL) {
      return json({ collection: [{ name: "Custom", imagePath: "staff/custom.png" }] });
    }
    if (url === options.failingImage) return new Response("missing", { status: 404 });
    if (
      url === FURNITURE_IMAGE ||
      url === OFFICE_IMAGE ||
      url === MT_IMAGE ||
      url === CUSTOM_IMAGE
    ) {
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { fetchImpl, requested, redirects };
}

describe("served entity collection verification", () => {
  it("checks the exact ordered triple and every relative entity image", async () => {
    const { fetchImpl, requested, redirects } = fixtureFetch();
    const report = await verifyServedEntityCollections({
      wamUrl: WAM_URL,
      playBaseUrl: PLAY_BASE_URL,
      mapsBaseUrl: MAPS_BASE_URL,
      fetchImpl,
      concurrency: 2,
    });

    expect(report.collections).toEqual([
      { url: FURNITURE_URL, entityCount: 1, imagesChecked: 1 },
      { url: OFFICE_URL, entityCount: 1, imagesChecked: 1 },
      { url: MT_URL, entityCount: 1, imagesChecked: 1 },
    ]);
    expect(report.totalImagesChecked).toBe(3);
    expect(requested).toEqual(
      expect.arrayContaining([
        WAM_URL,
        FURNITURE_URL,
        OFFICE_URL,
        MT_URL,
        FURNITURE_IMAGE,
        OFFICE_IMAGE,
        MT_IMAGE,
      ]),
    );
    expect(redirects.every((mode) => mode === "error")).toBe(true);
  });

  it("verifies a same-target staff collection after the canonical triple", async () => {
    const { fetchImpl } = fixtureFetch({
      descriptors: [
        { url: FURNITURE_URL, type: "file" },
        { url: OFFICE_URL, type: "file" },
        { url: MT_URL, type: "file" },
        { url: CUSTOM_URL, type: "file" },
      ],
    });
    await expect(
      verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
      }),
    ).resolves.toMatchObject({ totalImagesChecked: 4 });
  });

  it("reuses verified descriptor/image results across room checks", async () => {
    const { fetchImpl, requested } = fixtureFetch();
    const collectionCache = new Map<
      string,
      { url: string; entityCount: number; imagesChecked: number }
    >();
    for (let attempt = 0; attempt < 2; attempt++) {
      await verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
        collectionCache,
      });
    }
    expect(requested.filter((url) => url === WAM_URL)).toHaveLength(2);
    expect(requested.filter((url) => url === FURNITURE_URL)).toHaveLength(1);
    expect(requested.filter((url) => url === FURNITURE_IMAGE)).toHaveLength(1);
    expect(collectionCache.size).toBe(3);
  });

  it("rejects a swapped descriptor order before loading collections", async () => {
    const { fetchImpl, requested } = fixtureFetch({
      descriptors: [
        { url: OFFICE_URL, type: "file" },
        { url: FURNITURE_URL, type: "file" },
        { url: MT_URL, type: "file" },
      ],
    });
    await expect(
      verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
      }),
    ).rejects.toThrow(/exactly equal.*Furniture, Office, then prop/);
    expect(requested).toEqual([WAM_URL]);
  });

  it("rejects root-relative descriptor URLs", async () => {
    const { fetchImpl } = fixtureFetch({
      descriptors: [
        { url: "/collections/FurnitureCollection.json", type: "file" },
        { url: "/collections/OfficeCollection.json", type: "file" },
        { url: "/maps/collections/props/PropCollection.json", type: "file" },
      ],
    });
    await expect(
      verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
      }),
    ).rejects.toThrow(/Furniture, Office, then prop/);
  });

  it("rejects a backslash image path that would escape to another origin", async () => {
    const { fetchImpl, requested } = fixtureFetch({
      furnitureImagePath: "\\\\evil.example.test/x.png",
    });
    await expect(
      verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
      }),
    ).rejects.toThrow(/relative to its collection descriptor/);
    expect(requested).not.toContain("https://evil.example.test/x.png");
  });

  it("fails when any resolved image is not served", async () => {
    const { fetchImpl } = fixtureFetch({ failingImage: OFFICE_IMAGE });
    await expect(
      verifyServedEntityCollections({
        wamUrl: WAM_URL,
        playBaseUrl: PLAY_BASE_URL,
        mapsBaseUrl: MAPS_BASE_URL,
        fetchImpl,
      }),
    ).rejects.toThrow(/entity image returned HTTP 404.*Office\/Plant\/Plant\.png/);
  });
});
