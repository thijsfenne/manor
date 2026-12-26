/**
 * The reading measure. Shared by the Knowledge tab's header, prose and editor so switching
 * modes never moves the left edge or the wrap point, and by the docked Knowledge panel and
 * every other surface that renders a document (the repo files panel).
 *
 * A flat width rather than a `ch` count: `ch` is the width of a zero, so the measure
 * would drift with the face (Geist's zero is a third wider than its average character,
 * which made `72ch` render as 91 characters), and the sans stack now resolves
 * differently per device. This is wider than the 70-75 a typographer would pick, on
 * a call made after seeing it: the column sits in a lot of empty space and a narrow
 * one read cramped.
 */
export const COLUMN = 'max-w-[46rem]'
/** The same measure for the editor's own style sheets, which take a value rather than a class. */
export const COLUMN_WIDTH = '46rem'
