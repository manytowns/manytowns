import type { SettingPageProfile } from "../../src/setting-page-profile.ts";

/** Neutral content for organizer-page and inquiry contract tests. */
export const settingPageProfileFixture = (): SettingPageProfile => ({
  format: 1,
  audience: "For chapter and troupe organizers",
  headline: "Bring your group into a shared world",
  lead: "Run a staff-led scene with the tools your setting provides.",
  hero: {
    src: "https://play.example.com/theme/chapter/scene.webp",
    alt: "A shared square with the staff scene panel open",
    caption: "A scene using made-up characters.",
  },
  proof: [
    { title: "Prepare a scene", text: "Staff choose the people and tools for their scene." },
    {
      title: "Review the results",
      text: "Review the event's record before using it elsewhere.",
      image: {
        src: "/theme/chapter/review.webp",
        alt: "A staff review form",
        caption: "A made-up event, ready for review.",
      },
    },
  ],
  facts: [
    { title: "A small first event", text: "Choose a scene and agree on what the pilot covers." },
  ],
  faq: [{ question: "Can we try it first?", answer: "Request a walkthrough with made-up data." }],
  inquiry: {
    title: "Plan a chapter walkthrough",
    text: "Tell us what your group needs to evaluate.",
    button: "Request a walkthrough",
    purposes: ["walkthrough", "pilot"],
  },
});
