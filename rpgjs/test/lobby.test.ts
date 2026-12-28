import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, provideServerModules } from "@rpgjs/server";
import { keepLobbyQuiet, leaveLobby } from "../src/server/lobby.ts";

// RPG-JS looks after five minutes who is gone for good. The test doesn't wait for that.
const { setTimeout: later } = globalThis;
globalThis.setTimeout = ((run: () => void, ms = 0) =>
  ms > 1000 ? later(run, ms).unref() : later(run, ms)) as typeof setTimeout;

/** RPG-JS's own lobby, with ours set up over it, and lines that write down what they are told. */
async function lobby() {
  const lines: any[] = [];
  const storage = new Map<string, unknown>();
  const room: any = {
    ...{ id: "lobby-1", env: {}, getConnections: () => lines },
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => void storage.set(key, value),
      delete: async (key: string) => storage.delete(key),
      list: async () => storage,
    },
  };
  const engine = {
    onStart: ({ roomRegistry }: any) => keepLobbyQuiet(roomRegistry.roomClasses),
    auth: (_server: unknown, socket: any) => ({ id: socket.conn.id, data: {} }),
  };
  const modules = [{ engine, player: { onLeaveRoom: leaveLobby } } as any];
  const server = new (createServer({ providers: [provideServerModules(modules)] }) as any)(room);
  await server.onStart();
  return {
    players: async () => Object.keys((await server.getSubRoom()).players()),
    async come(id: string) {
      const told: string[] = [];
      const line = {
        ...{ id, sessionId: id, state: {} as object, told, close() {} },
        setState: (state: object) => (line.state = state),
        send: (words: string) => void told.push(String(words)),
      };
      lines.push(line);
      await server.onConnectClient(line, { request: new Request(`http://x/lobby-1?id=${id}`) });
      return line;
    },
    async go(line: any) {
      lines.splice(lines.indexOf(line), 1);
      await server.onClose(line);
    },
  };
}
const settled = () => new Promise((go) => setTimeout(go, 50));

test("nobody in the lobby hears of anybody else, and it lets go of whoever is through", async () => {
  const { players, come, go } = await lobby();
  const first = await come("first");
  const second = await come("second");
  await settled();
  const [one, two] = [first, second].map(({ state }: any) => state.publicId as string);
  assert.equal((await players()).length, 2);
  assert.ok(first.told.join().includes(one!), "they hear of themselves");
  assert.ok(second.told.join().includes(two!), "they hear of themselves");
  assert.ok(!first.told.join().includes(two!));
  assert.ok(!second.told.join().includes(one!));

  await go(first);
  await settled();
  assert.deepEqual(await players(), [two]);
  assert.ok(!second.told.join().includes(one!));
});
