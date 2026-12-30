/** The two existing art workflows, with their different activation boundaries. */
export function renderArtIntakePage(): string {
  return `<style>
.art-intake{display:grid;gap:18px;max-width:960px}.art-paths{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.art-paths section{border:1px solid var(--do-line);padding:20px;display:flex;flex-direction:column;gap:12px;border-radius:6px}
.art-paths h2,.art-paths p{margin:0}.art-paths .btn{align-self:flex-start;margin-top:auto;min-height:44px}
.art-intake .note{padding:14px;border-left:3px solid var(--do-amber)}.art-intake li{margin-block:7px}
@media(max-width:620px){.art-paths{grid-template-columns:1fr}.art-paths section{padding:16px}}
</style>
<div class="art-intake"><p>Choose one picture to place, or prepare a sheet of related art.</p>
<div class="art-paths">
<section aria-labelledby="one-prop"><h2 id="one-prop">One prop</h2>
<p>Cut out a picture, check its size beside a character, and add its name and credit.</p>
<p>Your upload stays yours in Added art. Staff and GMs can place approved uploads; players can place their own approved art.</p>
<p>Staff and GM submissions are approved when sent. Player submissions wait for staff review. You can still hide approved art.</p>
<a class="btn" href="/manager/assets/add/prop">Add one prop</a></section>
<section aria-labelledby="one-pack"><h2 id="one-pack">A sheet or pack</h2>
<p>Open the pictures and their existing sheet definitions. Check boxes, names, groups, scale, collision and credits together.</p>
<p>Files stay on your computer. Export a review bundle for the people preparing the deployment.</p>
<a class="btn" href="/manager/assets/add/pack">Review a sheet or pack</a></section></div>
<section class="note"><h2>Review and inclusion are separate</h2>
<p>A reviewed pack is not active art. Its definitions still go through the existing dropped-art build and the deployment's inclusion and publication checks. These choices apply across this deployment's database.</p>
<p>Keep source files, stable IDs and credits. A new name keeps the same identity; replacing an ID can break existing maps.</p></section>
<p><a href="/manager/assets/props">Back to props</a></p></div>`;
}
