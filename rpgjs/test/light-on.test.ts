import assert from "node:assert/strict";
import { test } from "node:test";
import { lightOn, type Pool, POOL_REACH, type Rgb, spotsIn } from "../src/shared/room-light.ts";

const NIGHT: Rgb = [84, 96, 152];
const LAMPLIGHT: Rgb = [255, 226, 166];
const LAMP: Pool = [100, 100, 80];
const at = (x: number, pools: readonly Pool[] = [LAMP], strength = 0.94) =>
  lightOn({ x, y: 100 }, NIGHT, pools, LAMPLIGHT, strength);

test("whoever stands by a lamp is lit by it, less the further away they are", () => {
  assert.deepEqual(at(100), [245, 218, 165]);
  assert.ok(at(140)[0] < at(110)[0] && at(140)[0] > NIGHT[0]);
  assert.deepEqual(at(100 + 80 * POOL_REACH), NIGHT);
});

test("a second lamp adds to it but never burns brighter than lamplight", () => {
  const [red] = at(140, [LAMP, [180, 100, 80]]);
  assert.ok(red > at(140)[0] && red <= LAMPLIGHT[0]);
});

test("a lamp by day lights nobody", () => {
  assert.deepEqual(at(100, [LAMP], 0), NIGHT);
});

test("only a list of spots is taken", () => {
  assert.deepEqual(spotsIn([]), []);
  assert.deepEqual(spotsIn([{ x: 1, y: 2.5 }]), [{ x: 1, y: 2.5 }]);
  const odd = [undefined, null, 7, "ab", { x: 1, y: 2 }, [null], [[1, 2]], [{ x: 1 }]];
  for (const one of [...odd, [{ x: "1", y: 2 }], [{ x: NaN, y: 2 }], [{ x: 1, y: 2 }, null]])
    assert.throws(() => spotsIn(one), /list of spots/);
});
