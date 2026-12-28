import type { ApiConfig } from "../config.ts";
import { esc, layout, loginLogo } from "../routes/_layout.ts";

/** What somebody without a sign-in gets. The button leads to the log-in page, which has sign-up. */
export function signedOutPage(config: ApiConfig): string {
  const signInUrl = config.appExternalUrl.replace(/\/+$/u, "");
  return layout(
    config,
    "Log in",
    `<section class="login-shell" aria-labelledby="login-heading">
  <div class="login-panel">
    ${loginLogo(config)}
    <h1 id="login-heading">Log in to play</h1>
    <a class="btn btn-primary login-cta" href="${esc(signInUrl)}">Log in or sign up</a>
    <p class="login-help"><a href="/privacy">Privacy</a></p>
  </div>
  <div class="login-art" aria-hidden="true"></div>
</section>`,
    { width: "login", showHeader: false, showTitle: false },
  );
}
