/** Shapes of the ids a caller may put in a brokered call. They go into a vendor's URL, so they are checked first. */

/** A model's id, as Anthropic, OpenAI and Google write them. */
export const MODEL = /^[a-z0-9][a-z0-9.:@_-]{0,99}$/;
/** An OpenAI file. */
export const OPENAI_FILE_ID = /^file-[A-Za-z0-9_-]{4,120}$/;
/** A cursor of a vendor's list, given back to it for the next page. */
export const PAGE = /^[A-Za-z0-9_=-]{1,512}$/;
