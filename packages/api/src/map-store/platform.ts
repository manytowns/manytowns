import { randomUUID } from "node:crypto";
import type { PublishedWamDigestManifest } from "../routes/plot-claim-reconciliation.ts";

export interface PlotClaimSummary {
  observed: number;
  inserted: number;
  released: number;
  violationCount: number;
}

/** An update is being put in, so no map may change right now. */
export class Frozen extends Error {}

/** Our own server turned the rooms down, so nothing may be written. */
export class RoomsRefused extends Error {}

export interface PlatformOptions {
  url: string;
  registryToken: string;
  mutationToken: string;
  holderEpoch: string;
}

/** What the map store asks of our own server around a change. */
export class Platform {
  constructor(
    private readonly options: PlatformOptions,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Do this while no update is being put in, and have updates know about it. */
  async whileOpen<T>(work: () => Promise<T>): Promise<T> {
    const requestId = randomUUID();
    const begun = await this.lease("begin", requestId);
    if (begun.status === 409) throw new Frozen("An update is being put in");
    if (!begun.ok) throw new Error(`starting a change answered HTTP ${begun.status}`);
    try {
      return await work();
    } finally {
      // The other side keeps nothing open for this, so a lost goodbye does no harm.
      await this.lease("end", requestId).catch((error) => console.error("closing a change", error));
    }
  }

  /** Make these the rooms people can be let into. */
  async activate(rooms: readonly string[]): Promise<void> {
    const answer = await this.post("internal/registry/activate", this.options.registryToken, {
      schemaVersion: "room-manifest@1",
      rooms: rooms.map((path) => ({ path })),
    });
    const said = await answer.text();
    if (answer.ok) return;
    const why = `the room list answered HTTP ${answer.status}: ${said.slice(0, 500)}`;
    throw answer.status < 500 ? new RoomsRefused(why) : new Error(why);
  }

  /** Have the homes and shops people hold follow the maps as they are now. */
  async reconcile(manifest: PublishedWamDigestManifest): Promise<PlotClaimSummary> {
    const answer = await this.post(
      "internal/plot-claims/reconcile",
      this.options.registryToken,
      manifest,
    );
    if (!answer.ok) throw new Error(`plot claims answered HTTP ${answer.status}`);
    const { observed, inserted, released, violationCount } =
      (await answer.json()) as PlotClaimSummary;
    return { observed, inserted, released, violationCount };
  }

  private lease(action: "begin" | "end", requestId: string): Promise<Response> {
    return this.post(`internal/mutations/${action}`, this.options.mutationToken, {
      schemaVersion: "release-staff-mutation-command@2",
      environment: "preview",
      scope: "world-state",
      holder: "map-storage",
      holderEpoch: this.options.holderEpoch,
      requestId,
    });
  }

  private post(path: string, token: string, body: unknown): Promise<Response> {
    return this.fetchImpl(new URL(path, this.options.url), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(35_000),
    });
  }
}
