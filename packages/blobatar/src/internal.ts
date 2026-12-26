/**
 * What an adapter needs and a consumer does not.
 *
 * Nothing here is needed to render a blobatar. If you are reaching for `_parts`
 * to build markup, `blobatar()` is the public answer.
 */

export { _layout, _parts } from "./blobatar";
export type { Animate, BlobatarOptions, Expression } from "./blobatar";
export type { Palette } from "./color";
export type { TraitOverrides, Traits } from "./traits";

