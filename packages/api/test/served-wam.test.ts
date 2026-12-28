import { describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import {
  boundedResponseBytes,
  fetchBoundedMapStorageBytes,
  fetchServedWam,
} from "../src/served-wam.ts";

const config = {
  internalMapStorageUrl: "http://map-storage.test:3000",
  mapStorageAuthenticationToken: "served-wam-test-token",
} satisfies Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">;

function response(url: string, body: BodyInit | null, headers?: HeadersInit): Response {
  const result = new Response(body, { status: 200, headers });
  Object.defineProperty(result, "url", { value: url });
  return result;
}

describe("shared served-WAM reader", () => {
  it("rejects declared and streamed bodies beyond the configured bound", async () => {
    await expect(
      boundedResponseBytes(
        new Response("small", { headers: { "content-length": "100" } }),
        "declared fixture",
        5,
      ),
    ).rejects.toThrow(/byte limit/u);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    await expect(boundedResponseBytes(new Response(stream), "streamed fixture", 5)).rejects.toThrow(
      /byte limit/u,
    );
  });

  it("rejects missing bodies and invalid UTF-8 JSON", async () => {
    await expect(boundedResponseBytes(new Response(null), "empty fixture", 5)).rejects.toThrow(
      /no body/u,
    );

    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      response(String(input), new Uint8Array([0xc3, 0x28])),
    );
    await expect(
      fetchServedWam(config, "maps/interiors/invalid-utf8.wam", fetchImpl),
    ).rejects.toThrow(/UTF-8 JSON/u);
  });

  it("rejects a response URL mismatch even when fetch does not flag a redirect", async () => {
    const expected = new URL("maps/interiors/home.wam", config.internalMapStorageUrl);
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      response(`${expected.href}/login`, JSON.stringify({ areas: [] })),
    );

    await expect(
      fetchBoundedMapStorageBytes(fetchImpl, expected, "token", "URL mismatch fixture"),
    ).rejects.toThrow(/redirected/u);
  });
});
