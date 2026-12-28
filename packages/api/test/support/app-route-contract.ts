import type { FastifyInstance, HTTPMethods } from "fastify";
import { expect } from "vitest";

type RouteContract = Readonly<{ method: HTTPMethods; url: string }>;

export const viewerRouteOwners = {
  "viewer.shell": [
    { method: "GET", url: "/assets/theme/*" },
    { method: "GET", url: "/" },
  ],
  "viewer.character-roster": [{ method: "GET", url: "/characters" }],
  "viewer.local-characters": [
    { method: "GET", url: "/characters/new" },
    { method: "POST", url: "/characters/new" },
  ],
  "viewer.character-sheet": [
    { method: "GET", url: "/characters/:id" },
    { method: "GET", url: "/characters/:id/record" },
    { method: "POST", url: "/characters/:id/select" },
  ],
  "viewer.creator-routes": [
    { method: "GET", url: "/characters/:id/appearance" },
    { method: "POST", url: "/characters/:id/appearance" },
    { method: "POST", url: "/characters/:id/preview" },
    { method: "GET", url: "/characters/:id/appearance.json" },
    { method: "GET", url: "/creator/catalog.json" },
    { method: "GET", url: "/creator/item-preview" },
  ],
  "viewer.account-link": [
    { method: "GET", url: "/account-link" },
    { method: "POST", url: "/account-link" },
    { method: "POST", url: "/account-desync" },
  ],
} as const satisfies Readonly<Record<string, readonly RouteContract[]>>;

export function expectOwnedRoutes(
  app: FastifyInstance,
  owners: Readonly<Record<string, readonly RouteContract[]>>,
) {
  for (const [owner, routes] of Object.entries(owners)) {
    for (const route of routes) {
      expect(app.hasRoute(route), `${owner}: ${route.method} ${route.url}`).toBe(true);
    }
  }
}
