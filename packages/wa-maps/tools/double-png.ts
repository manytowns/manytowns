import { PNG } from "pngjs";

/** The same picture at twice the size, every pixel kept square. */
export function doublePng(bytes: Buffer): Buffer {
  const small = PNG.sync.read(bytes);
  const big = new PNG({ width: small.width * 2, height: small.height * 2 });
  for (let y = 0; y < big.height; y++) {
    for (let x = 0; x < big.width; x++) {
      const from = ((y >> 1) * small.width + (x >> 1)) * 4;
      small.data.copy(big.data, (y * big.width + x) * 4, from, from + 4);
    }
  }
  return PNG.sync.write(big);
}
