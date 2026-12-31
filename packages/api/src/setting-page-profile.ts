/** Public organizer-page content, supplied explicitly by the setting's makers. */
export interface SettingPageImage {
  src: string;
  fullSrc?: string;
  alt: string;
  caption: string;
  width?: number;
  height?: number;
}

export interface SettingPageProfile {
  format: 1;
  audience: string;
  headline: string;
  lead: string;
  hero: SettingPageImage;
  proof: { title: string; text: string; image?: SettingPageImage }[];
  facts: { title: string; text: string }[];
  faq: { question: string; answer: string }[];
  inquiry: {
    title: string;
    text: string;
    button: string;
    note?: string;
    purposes: ("walkthrough" | "pilot")[];
  };
  network?: { title: string; text: string; button: string };
}

export const MOST_SETTING_PAGE_BYTES = 32_768;

type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
const hasOnly = (value: RecordValue, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

const words = (value: unknown, most: number): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replaceAll("\r\n", "\n").trim();
  // These are words, never a template or markup. The renderer still escapes them.
  return text && text.length <= most && !/[<>\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)
    ? text
    : null;
};

/** A browser image address; it is never fetched by the API or used as a CSS value. */
const imageAddress = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 1500 || /[\s\\"'<>`]|%0[ad]|%5c/iu.test(value)) {
    return null;
  }
  try {
    if (value.startsWith("/") && !value.startsWith("//")) {
      const address = new URL(value, "https://page.example.com");
      return address.origin === "https://page.example.com" && !address.hash ? value : null;
    }
    const address = new URL(value);
    return address.protocol === "https:" && !address.username && !address.password && !address.hash
      ? address.href
      : null;
  } catch {
    return null;
  }
};

const image = (value: unknown): SettingPageImage | null => {
  const one = object(value);
  if (!one || !hasOnly(one, ["src", "fullSrc", "alt", "caption", "width", "height"])) return null;
  const src = imageAddress(one.src);
  const fullSrc = one.fullSrc === undefined ? undefined : imageAddress(one.fullSrc);
  if (fullSrc === null) return null;
  const alt = words(one.alt, 400);
  const caption = words(one.caption, 500);
  let dimensions: { width: number; height: number } | undefined;
  if (one.width !== undefined || one.height !== undefined) {
    if (
      typeof one.width !== "number" ||
      !Number.isInteger(one.width) ||
      one.width < 1 ||
      one.width > 10_000 ||
      typeof one.height !== "number" ||
      !Number.isInteger(one.height) ||
      one.height < 1 ||
      one.height > 10_000
    )
      return null;
    dimensions = { width: one.width, height: one.height };
  }
  return src && alt && caption
    ? { src, ...(fullSrc ? { fullSrc } : {}), alt, caption, ...dimensions }
    : null;
};

const statement = (value: unknown): { title: string; text: string } | null => {
  const one = object(value);
  if (!one || !hasOnly(one, ["title", "text"])) return null;
  const title = words(one.title, 140);
  const text = words(one.text, 1600);
  return title && text ? { title, text } : null;
};

const list = <T>(
  value: unknown,
  least: number,
  most: number,
  read: (one: unknown) => T | null,
): T[] | null => {
  if (!Array.isArray(value) || value.length < least || value.length > most) return null;
  const result: T[] = [];
  for (const one of value) {
    const found = read(one);
    if (!found) return null;
    result.push(found);
  }
  return result;
};

/** Invalid or older content falls back to the setting's ordinary public page. */
export function readSettingPageProfile(value: unknown): SettingPageProfile | null {
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || Buffer.byteLength(serialized, "utf8") > MOST_SETTING_PAGE_BYTES) return null;
    const one = object(value);
    if (
      !one ||
      !hasOnly(one, [
        "format",
        "audience",
        "headline",
        "lead",
        "hero",
        "proof",
        "facts",
        "faq",
        "inquiry",
        "network",
      ]) ||
      one.format !== 1
    ) {
      return null;
    }
    const audience = words(one.audience, 180);
    const headline = words(one.headline, 140);
    const lead = words(one.lead, 1600);
    const hero = image(one.hero);
    const proof = list(one.proof, 2, 6, (value) => {
      const step = object(value);
      if (!step || !hasOnly(step, ["title", "text", "image"])) return null;
      const title = words(step.title, 140);
      const text = words(step.text, 1600);
      const picture = step.image === undefined ? undefined : image(step.image);
      return title && text && picture !== null
        ? { title, text, ...(picture ? { image: picture } : {}) }
        : null;
    });
    const facts = list(one.facts, 1, 6, statement);
    const faq = list(one.faq, 0, 8, (value) => {
      const answer = object(value);
      if (!answer || !hasOnly(answer, ["question", "answer"])) return null;
      const question = words(answer.question, 180);
      const text = words(answer.answer, 2000);
      return question && text ? { question, answer: text } : null;
    });
    const asks = object(one.inquiry);
    const inquiryTitle = asks && words(asks.title, 140);
    const inquiryText = asks && words(asks.text, 1600);
    const inquiryButton = asks && words(asks.button, 80);
    const inquiryNote = asks?.note === undefined ? undefined : words(asks.note, 180);
    const purposes =
      asks &&
      list(asks.purposes, 1, 2, (purpose) =>
        purpose === "walkthrough" || purpose === "pilot" ? purpose : null,
      );
    if (
      !audience ||
      !headline ||
      !lead ||
      !hero ||
      !proof ||
      !facts ||
      !faq ||
      !asks ||
      !hasOnly(asks, ["title", "text", "button", "note", "purposes"]) ||
      !inquiryTitle ||
      !inquiryText ||
      !inquiryButton ||
      inquiryNote === null ||
      !purposes ||
      new Set(purposes).size !== purposes.length
    ) {
      return null;
    }
    let network: SettingPageProfile["network"];
    if (one.network !== undefined) {
      const source = object(one.network);
      if (!source || !hasOnly(source, ["title", "text", "button"])) return null;
      const title = words(source.title, 140);
      const text = words(source.text, 1600);
      const button = words(source.button, 80);
      if (!title || !text || !button) return null;
      network = { title, text, button };
    }
    return {
      format: 1,
      audience,
      headline,
      lead,
      hero,
      proof,
      facts,
      faq,
      inquiry: {
        title: inquiryTitle,
        text: inquiryText,
        button: inquiryButton,
        ...(inquiryNote ? { note: inquiryNote } : {}),
        purposes,
      },
      ...(network ? { network } : {}),
    };
  } catch {
    return null;
  }
}
