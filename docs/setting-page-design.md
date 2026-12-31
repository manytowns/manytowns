# Pages for people who run a group

The engine home page speaks to people who create a whole setting. An individual setting page speaks to
organizers choosing an existing game. A setting’s makers can supply a specific audience, implemented
workflows, actual screenshots and a demo or pilot request. Players keep a separate route to worlds.

These audience choices are design hypotheses, not conversion findings from interviews or experiments.

## Start with evidence

An explicit organizer profile opens with the setting’s identity, intended audience, concrete offer and one
actual product image. Its primary action opens an on-site inquiry form. An ordinary anchor leads to the
mechanics and staff workflows, with an image link beside every image. The images keep their natural
proportions; captions should identify sample data and distinguish demonstrated behavior from live connections.

A short sequence follows an event through play and staff work. Adoption facts explain what an organizer must
arrange. Questions cover the setting’s actual constraints, followed by a specific demo or pilot offer.
Organization-wide adoption has a separate, lower-priority form when the profile enables it. It is not a
prerequisite or an equal hero action for a local organizer.

Copy and images belong to the game’s repository. Keep private agreements, credentials, participant records
and unapproved claims out of public profiles. Technical implementation does not establish legal permission,
official recognition or a particular live deployment’s configuration. A sample-data demo is not a permission
exemption or a confirmed booking. Do not invent pricing, support or managed hosting arrangements.

## Explicit, validated content

`listed_settings.page` holds a version-1 profile checked by `readSettingPageProfile`. The directory’s staff
import it through the setting editor. Plain text, bounded arrays and explicit image addresses are allowed;
HTML, CSS and arbitrary keys are not. Image dimensions can be supplied as a pair to reserve space while loading.
An image’s `src` is its inline view. Supply an optional `fullSrc` for an uncropped screen or page capture;
both clicking the image and its “Full image” link open that address. Without `fullSrc`, both links open `src`
and say “View image”. Dimensions describe the inline view, which can remain a useful detail crop.

The API never discovers or fetches a remote profile. Both image addresses are HTTPS or local-root paths,
without credentials or fragments. Only inline image origins are added to the response’s image content security
policy; a full-view link is a navigation destination. A game should serve content-versioned images from
a public asset path before staff enable the profile. A gated demo’s private file path is not a public proof URL.

The profile is not part of the public `/settings.json` projection. Inquiry data and configuration are never
included in public directory records. Hidden and unknown settings return the same empty, uncached 404 for
pages, forms and protected files.

## Useful without a profile

Existing directory entries still work. Without a valid profile, the page uses the setting’s current name,
description, artwork, supplied website label, notices and font license. It explains local spaces, staff,
visitors, listing and hosting requirements, then gives actual player links. The organizer action leads to
an on-page checklist rather than an invented application or a broken demo.

A missing setting home means no world-list address has been published here. It does not establish that every
world or external demo is unavailable. Listing does not mean entry is open; hosts choose visitor access, and
the setting’s staff determine wider recognition. Character progress does not automatically follow visitors.

Layered card artwork, supplied phone images, full folded notices and font licenses remain available.
Generic engine examples are labeled as examples and do not prove a setting implements a feature.

## Private requests

Chapter forms require group, role, reply email, demo/pilot purpose and a short evaluation question. Optional
organization evaluation uses a different route and purpose. No public owner address or private demo bearer
link is needed. Both routes work without JavaScript.

Submissions are bounded, origin-checked and signed with a short-lived form capability. The signed random id
makes retries idempotent across replicas. A honeypot and bounded peer/process throttles reduce abuse; trusted
outer proxies need their own visitor limits. Do not infer client addresses from arbitrary forwarded headers.

Receipts say the request reached a private inbox. They do not echo submitted contact details or imply email
was sent. Only verified directory staff can list, read or change request status. The inbox retains the submitted
setting name if a catalog entry is removed. Runtime database grants permit submission and status updates;
they do not permit changing contact answers or deleting requests.

The form response permits only same-origin form actions. Its same-origin referrer policy preserves native
browser POST origin checks while suppressing external referrers. Other public pages retain no-referrer and
no form actions. There is no new client script or third-party form provider.

See [running.md](running.md) for inbox operations, notification limitations and proxy throttling.

## Review

Review cold as an organizer before inspecting implementation. Check what the demo demonstrates, what staff
actually do, which records can be read or written, who hosts the pilot, which permissions are unresolved and
what happens after submission. Compare screenshots with their game-owned source; never invent product UI.

Test desktop and phone layouts, 200 percent text, keyboard and script-free forms, long content, full notices,
image proportions and actual destinations. Measure text bounds as well as document width, since overflow
clipping can hide broken columns. Keep workflow image widths consistent when alternating their position.

Separate reviews cover audience/visual hierarchy, repetitive copy, license overclaims and public-form security.
Database tests cover migration chains, private inbox access, constrained grants and retained records. Browser
checks must submit the native form: manually supplying an Origin in an API test misses referrer-policy failures.
