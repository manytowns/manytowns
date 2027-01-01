/** A directing session belongs to the staff page which opened it. */
export function figureDirectingPage<Owner>(controls: {
  start(ids: string[] | undefined, restore: () => void): Promise<boolean>;
  stop(): void;
  aside(owner: Owner): () => void;
  valid(owner: Owner): boolean;
}) {
  type Entry = { owner: Owner; restore(): void };
  let active: Entry | undefined;
  function end(owner?: Owner): void {
    if (!active || (owner !== undefined && active.owner !== owner)) return;
    const one = active;
    active = undefined;
    controls.stop();
    one.restore();
  }
  return {
    end,
    async start(owner: Owner, ids?: string[]): Promise<boolean> {
      if (!controls.valid(owner)) return false;
      end();
      const putBack = controls.aside(owner);
      let restored = false;
      const one: Entry = {
        owner,
        restore() {
          if (restored) return;
          restored = true;
          if (active === one) active = undefined;
          putBack();
        },
      };
      active = one;
      try {
        const entered = await controls.start(ids, one.restore);
        if (active !== one) return false;
        if (!entered || !controls.valid(owner)) {
          end(owner);
          return false;
        }
        return true;
      } catch (error) {
        if (active === one) end(owner);
        throw error;
      }
    },
  };
}
