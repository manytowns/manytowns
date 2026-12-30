import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { patientPost } from "../src/patient-post.ts";
import { worldPublicationTimeoutMs } from "../src/upload.ts";

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

const listen = async (answer: Parameters<typeof createServer>[1]): Promise<string> => {
  server = createServer(answer);
  await new Promise<void>((ready) => server!.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("sending a release", () => {
  it("sends a form as fetch does, and hands back the answer", async () => {
    const at = await listen(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const type = String(request.headers["content-type"]);
      const form = await new Response(Buffer.concat(chunks), {
        headers: { "content-type": type },
      }).formData();
      const file = form.get("file") as File;
      response.writeHead(409);
      response.end(`${request.headers.authorization} ${file.name} ${await file.text()}`);
    });
    const body = new FormData();
    body.append("file", new Blob(["maps"]), "dist.zip");
    const headers = { Authorization: "Bearer me" };
    const answer = await patientPost(at, { method: "POST", headers, body });
    expect([answer.status, await answer.text()]).toEqual([409, "Bearer me dist.zip maps"]);
  });

  it("doesn't follow a redirect", async () => {
    let asked = 0;
    const at = await listen((_, response) => {
      asked += 1;
      response.writeHead(302, { location: "/elsewhere" }).end();
    });
    const answer = await patientPost(at, { method: "POST", body: "x", redirect: "error" });
    expect([answer.ok, answer.status, asked]).toEqual([false, 302, 1]);
  });

  it("gives up when its time is over", async () => {
    const at = await listen(() => {});
    const signal = AbortSignal.timeout(50);
    await expect(patientPost(at, { method: "POST", body: "x", signal })).rejects.toThrow();
  });

  it("waits a quarter of an hour, or as many minutes as it is told", () => {
    expect(worldPublicationTimeoutMs("")).toBe(900_000);
    expect(worldPublicationTimeoutMs("40")).toBe(2_400_000);
    for (const wrong of ["0", "121", "1.5", "soon"]) {
      expect(() => worldPublicationTimeoutMs(wrong)).toThrow(/WORLD_RELEASE_UPLOAD_MINUTES/u);
    }
  });
});
