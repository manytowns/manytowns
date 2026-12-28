import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseEntityCollections } from "../src/world-release.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ServedCollectionVerification {
  wamUrl: string;
  playBaseUrl: string;
  collections: {
    url: string;
    entityCount: number;
    imagesChecked: number;
  }[];
  totalImagesChecked: number;
}

export interface VerifyServedEntityCollectionsOptions {
  wamUrl: string;
  playBaseUrl: string;
  mapsBaseUrl: string;
  fetchImpl?: FetchLike;
  concurrency?: number;
  /** Shared within one deploy verification so repeated canonical/custom packs are fetched once. */
  collectionCache?: Map<string, ServedCollectionVerification["collections"][number]>;
}

function record(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${context} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

async function fetchJson(fetchImpl: FetchLike, url: string, context: string): Promise<unknown> {
  const response = await fetchImpl(url, { redirect: "error" });
  if (response.redirected || (response.url !== "" && response.url !== url)) {
    throw new Error(`${context} redirected while fetching ${url}`);
  }
  if (!response.ok) {
    throw new Error(`${context} returned HTTP ${response.status} for ${url}`);
  }
  try {
    return await response.json();
  } catch (error) {
    throw new Error(`${context} did not return valid JSON for ${url}`, { cause: error });
  }
}

function relativeImageUrl(imagePath: unknown, descriptorUrl: string, context: string): string {
  if (typeof imagePath !== "string" || imagePath.length === 0) {
    throw new Error(`${context}.imagePath must be a non-empty string`);
  }
  if (
    URL.canParse(imagePath) ||
    imagePath.startsWith("//") ||
    imagePath.startsWith("/") ||
    imagePath.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(imagePath)
  ) {
    throw new Error(`${context}.imagePath must be relative to its collection descriptor`);
  }
  const descriptor = new URL(descriptorUrl);
  const resolved = new URL(imagePath, descriptor);
  if (resolved.origin !== descriptor.origin) {
    throw new Error(`${context}.imagePath must stay on its collection descriptor origin`);
  }
  return resolved.href;
}

async function checkImages(
  fetchImpl: FetchLike,
  imageUrls: readonly string[],
  concurrency: number,
): Promise<void> {
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < imageUrls.length) {
      const index = cursor;
      cursor += 1;
      const imageUrl = imageUrls[index]!;
      const response = await fetchImpl(imageUrl, { redirect: "error" });
      if (response.redirected || (response.url !== "" && response.url !== imageUrl)) {
        throw new Error(`entity image redirected while fetching ${imageUrl}`);
      }
      if (!response.ok) {
        throw new Error(`entity image returned HTTP ${response.status} for ${imageUrl}`);
      }
      await response.arrayBuffer();
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, imageUrls.length) }, () => worker()),
  );
}

export async function verifyServedEntityCollections(
  options: VerifyServedEntityCollectionsOptions,
): Promise<ServedCollectionVerification> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const concurrency = options.concurrency ?? 8;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error("concurrency must be a safe integer in the range 1..32");
  }

  const wamUrl = new URL(options.wamUrl).href;
  const wam = record(await fetchJson(fetchImpl, wamUrl, "WAM"), "WAM");
  const servedCollections = releaseEntityCollections(
    wam.entityCollections,
    options.playBaseUrl,
    options.mapsBaseUrl,
    "served WAM",
  );

  const collections: ServedCollectionVerification["collections"] = [];
  for (const [collectionIndex, descriptor] of servedCollections.entries()) {
    const cached = options.collectionCache?.get(descriptor.url);
    if (cached) {
      collections.push(cached);
      continue;
    }
    const payload = record(
      await fetchJson(fetchImpl, descriptor.url, `entity collection ${collectionIndex}`),
      `entity collection ${collectionIndex}`,
    );
    if (!Array.isArray(payload.collection) || payload.collection.length === 0) {
      throw new Error(`entity collection ${collectionIndex}.collection must be a non-empty array`);
    }
    const imageUrls = payload.collection.map((value, entityIndex) =>
      relativeImageUrl(
        record(value, `entity collection ${collectionIndex}.collection[${entityIndex}]`).imagePath,
        descriptor.url,
        `entity collection ${collectionIndex}.collection[${entityIndex}]`,
      ),
    );
    await checkImages(fetchImpl, imageUrls, concurrency);
    const verified = {
      url: descriptor.url,
      entityCount: payload.collection.length,
      imagesChecked: imageUrls.length,
    };
    options.collectionCache?.set(descriptor.url, verified);
    collections.push(verified);
  }

  return {
    wamUrl,
    playBaseUrl: new URL(options.playBaseUrl).href.replace(/\/+$/u, ""),
    collections,
    totalImagesChecked: collections.reduce((sum, collection) => sum + collection.imagesChecked, 0),
  };
}

async function main(args = process.argv.slice(2)): Promise<void> {
  if (args.length !== 3) {
    throw new Error(
      "usage: verify-served-entity-collections.ts <wam-url> <play-base-url> <maps-base-url>",
    );
  }
  const result = await verifyServedEntityCollections({
    wamUrl: args[0]!,
    playBaseUrl: args[1]!,
    mapsBaseUrl: args[2]!,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
