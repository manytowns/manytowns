import { Refusal } from "./game/town.ts";

/** Something a paper can't do. The message is written for whoever pressed. */
export class PaperError extends Refusal {}
