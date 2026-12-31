# Live campfire card verification

PR #147 is merged. Manytowns 0.3.1 is published and deployed at exact tag commit
`ed1552492d67686b005bdb523c8e77c1322aee89`.

The prepared four-file card update is applied. Other directory metadata is preserved; the original
environment credit remains unchanged, and Campfire people credits appears exactly once. Backgrounds
and people remain separate files, with transparent margins and revision filenames. The complete
people credits return 200 and match every supplied byte.

Chrome verified the live https://play.manytowns.com/settings card at 1280px and 390px, plus 677px and 678px
(card containers 639px and 640px). The pairs align, people remain fully visible, text is readable,
links and keyboard focus work, and there is no horizontal overflow. All card images load and there
are no settings-page console errors, page errors or failed requests.

The linked external plain-text credits page still has its pre-existing missing favicon; its text
loads successfully. This is recorded separately in browser-results.json.

Formatting, lint, all 2,571 API tests and 257 RPGJS tests passed. The complete GitHub PR and publication
checks passed. Deployment preserved account/character/NPC counts and neighboring-site health.
The server retains both a complete restore backup and a private pre-upload card snapshot.

These are rendered screenshots and verification results; no private artwork sources or website
credentials are included on this review-only branch.
