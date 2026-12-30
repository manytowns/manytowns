/**
 * Sends something and waits for the answer for as long as it is told. `fetch` gives up when no
 * answer has begun after five minutes, whatever its signal says, and map storage only answers once
 * a whole release is on its disk.
 */
import { request as overHttp } from "node:http";
import { request as overHttps } from "node:https";
import { Readable } from "node:stream";

/** Takes what `fetch` does for a POST. It never follows a redirect: that comes back as the answer. */
export const patientPost: typeof fetch = async (input, init) => {
  const asked = new Request(input, init);
  const { protocol } = new URL(asked.url);
  const body = Buffer.from(await asked.arrayBuffer());
  const send = protocol === "https:" ? overHttps : overHttp;
  return new Promise<Response>((resolve, reject) => {
    const sending = send(
      asked.url,
      {
        method: asked.method,
        headers: { ...Object.fromEntries(asked.headers), "content-length": body.length },
        signal: asked.signal,
      },
      (answer) => {
        const status = answer.statusCode ?? 0;
        const isEmpty = status === 204 || status === 304;
        if (isEmpty) answer.resume();
        try {
          resolve(
            new Response(isEmpty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), {
              status,
            }),
          );
        } catch (error) {
          reject(error);
        }
      },
    );
    sending.on("error", reject);
    sending.end(body);
  });
};
