/**
 * Whether a dialog, Settings or a full-screen editor stands over the workspace. Its window
 * listeners still hear every key then, and none of them may act on what lies underneath.
 */
export const modalOpen = (): boolean => document.querySelector('[aria-modal="true"]') !== null
