/** A game controller. RPG-JS walks with its stick or cross; it runs, acts and goes back here. */

/** Buttons as browsers number them, by where they are on the controller. */
const [BOTTOM, RIGHT, LEFT, TRIGGER] = [0, 1, 2, 7] as const;

export function controller(does: {
  run(on: boolean): void;
  act(): void;
  /** Closes what is open over the map. */
  back(): void;
  isBusy(): boolean;
  ready(): void;
}): void {
  const held = new Set<number>();
  let isRunning = false;
  let count = 0;
  const run = (on: boolean) => {
    if (on !== isRunning) does.run((isRunning = on));
  };
  function look(): void {
    if (!count) return run(false);
    requestAnimationFrame(look);
    const pad = navigator.getGamepads().find((one) => one?.mapping === "standard");
    // Another window has it.
    if (!pad || !document.hasFocus()) return run(false);
    const pressed = (which: number) => {
      const isDown = pad.buttons[which]?.pressed ?? false;
      const isNew = isDown && !held.has(which);
      if (isDown) held.add(which);
      else held.delete(which);
      return isNew;
    };
    const [acts, backs] = [pressed(BOTTOM), pressed(RIGHT)];
    if (backs) does.back();
    if (does.isBusy()) return run(false);
    if (acts) does.act();
    run(Boolean(pad.buttons[LEFT]?.pressed || pad.buttons[TRIGGER]?.pressed));
  }
  addEventListener("gamepadconnected", ({ gamepad }) => {
    if (gamepad.mapping !== "standard") return;
    if (count++) return;
    does.ready();
    look();
  });
  addEventListener("gamepaddisconnected", ({ gamepad }) => {
    if (gamepad.mapping === "standard") count = Math.max(0, count - 1);
  });
}
