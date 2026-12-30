/**
 * What stops this, in its own words, or nothing. Other test files put games in the same folder and
 * take them out at the same moment. A run that this disturbed says nothing about ours, so it goes
 * again.
 */
export function whatStops(run: () => void): string {
  let said = "";
  for (let tries = 0; tries < 20; tries++) {
    try {
      run();
      return "";
    } catch (error) {
      said = String(error);
      if (!said.includes('snapshot directory "games" changed while')) return said;
    }
  }
  return said;
}
