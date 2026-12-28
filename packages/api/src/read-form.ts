import type { FastifyRequest } from "fastify";

/** A form with files in it, read from a body that was kept as bytes. Null when it isn't one. */
export async function readForm({ headers, body }: FastifyRequest): Promise<FormData | null> {
  const type = headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data") || !Buffer.isBuffer(body)) return null;
  try {
    return await new Response(new Uint8Array(body), {
      headers: { "content-type": type },
    }).formData();
  } catch {
    return null;
  }
}
