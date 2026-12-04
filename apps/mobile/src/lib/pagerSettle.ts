/** Release speed, in points per second, past which a swipe goes the way it was flung. */
export const PAGER_FLING = 500

/**
 * Which page a swipe lands on when the finger lifts. `progress` is 0 on the first page
 * and 1 on the second; a negative velocity heads for the second. A swipe the system
 * cancelled lands where it was heading before it began, so a cancel never turns a page.
 * Otherwise a fling wins, and a slow release lands on the second page past `threshold`,
 * by default the nearer page.
 */
export function pagerSettle(progress: number, velocity: number, cancelled: boolean, heading: 0 | 1, threshold = 0.5): 0 | 1 {
  'worklet'
  if (cancelled) return heading
  if (Math.abs(velocity) > PAGER_FLING) return velocity < 0 ? 1 : 0
  return progress > threshold ? 1 : 0
}
