import { vi } from "vitest";

/** The parts of the game's scripting API that the scripts use, and what they did with it. */
export function world() {
  const heard = new Map<string, (what?: unknown) => void>();
  const listen = (kind: string) => (name: string) => ({
    subscribe: (run: (what?: unknown) => void) => heard.set(`${kind} ${name}`, run),
  });
  const state: Record<string, unknown> = {};
  const prompts: Array<{ message: string; callback: () => void; removed: boolean }> = [];
  const buttons = new Map<string, { label?: string; callback: () => void }>();
  const marks = new Map<string, Record<string, unknown>>();
  const signs: Array<{ name?: string; url: string; position: Record<string, number> }> = [];
  let walk: (at: { x: number; y: number }) => void = () => undefined;
  const WA = {
    onInit: async () => undefined,
    player: {
      userRoomToken: "token",
      onPlayerMove: (run: (at: { x: number; y: number }) => void) => {
        walk = run;
      },
      getPosition: async () => ({ x: 0, y: 0 }),
      teleport: vi.fn(async () => undefined),
      state: Object.assign(state, {
        onVariableChange: listen("mine"),
        saveVariable: vi.fn(async (key: string, value: unknown) => {
          state[key] = value;
        }),
      }),
    },
    event: { on: listen("event"), broadcast: vi.fn(async () => undefined) },
    nav: { goToRoom: vi.fn() },
    controls: { disablePlayerControls: vi.fn(), restorePlayerControls: vi.fn() },
    room: {
      hideLayer: vi.fn(),
      showLayer: vi.fn(),
      area: { onEnter: listen("enter"), onLeave: listen("leave") },
      mark: {
        put: vi.fn((mark: { id: string }) => marks.set(mark.id, mark)),
        lift: vi.fn((id: string) => marks.delete(id)),
        choose: vi.fn(async (): Promise<{ x: number; y: number } | null> => ({ x: 40, y: 50 })),
      },
      website: {
        create: vi.fn((site: (typeof signs)[number]) => {
          signs.push(site);
          return site;
        }),
        delete: vi.fn((name: string) => {
          signs.splice(
            signs.findIndex((site) => site.name === name),
            1,
          );
        }),
      },
    },
    mapEditor: { area: { onEnter: listen("drawn enter"), onLeave: listen("drawn leave") } },
    ui: {
      onRemotePlayerClicked: listen("person")("clicked"),
      actionBar: {
        addButton: vi.fn((button: { id: string; callback: () => void }) =>
          buttons.set(button.id, button),
        ),
        removeButton: vi.fn((id: string) => buttons.delete(id)),
      },
      banner: { openBanner: vi.fn(), closeBanner: vi.fn() },
      modal: { openModal: vi.fn(), closeModal: vi.fn() },
      displayActionMessage: (prompt: { message: string; callback: () => void }) => {
        // Pressed, it goes away by itself.
        const callback = () => {
          shown.removed = true;
          prompt.callback();
        };
        const shown = { ...prompt, callback, removed: false };
        prompts.push(shown);
        return { remove: () => (shown.removed = true) };
      },
    },
  };
  return {
    WA,
    buttons,
    marks,
    signs,
    hear: (what: string, told?: unknown) => heard.get(what)!(told),
    walkTo: (x: number, y: number) => walk({ x, y }),
    prompt: () => prompts.findLast(({ removed }) => !removed),
  };
}
