import type { ReactNode } from 'react'

const SIZE = 28
const STROKE = 2.5
const GAP = 1.5

interface Arc {
  percent: number
  stroke: string
}

/**
 * A ring at the foot of the rail, filled to `percent`, with a mark in the middle and room
 * for a second ring inside it. Give the mark an even size, an odd one lands off centre.
 */
export function RailRing({ inner, children, ...outer }: Arc & { inner?: Arc; children?: ReactNode }) {
  return (
    <span className="relative grid flex-none place-items-center" style={{ width: SIZE, height: SIZE }}>
      <svg className="absolute inset-0 -rotate-90" width={SIZE} height={SIZE} viewBox={`0 0 ${String(SIZE)} ${String(SIZE)}`} aria-hidden="true">
        <Ring {...outer} radius={(SIZE - STROKE) / 2} />
        {inner === undefined ? null : <Ring {...inner} radius={(SIZE - STROKE) / 2 - STROKE - GAP} />}
      </svg>
      <span className="relative inline-flex">{children}</span>
    </span>
  )
}

function Ring({ percent, stroke, radius }: Arc & { radius: number }) {
  const circle = { cx: SIZE / 2, cy: SIZE / 2, r: radius, fill: 'none', strokeWidth: STROKE }
  const circumference = 2 * Math.PI * radius
  return (
    <>
      <circle className="stroke-line" {...circle} />
      {percent > 0 ? (
        <circle
          className={`${stroke} transition-[stroke-dasharray] duration-[400ms] ease-arrive motion-reduce:transition-none`}
          {...circle}
          strokeLinecap="round"
          strokeDasharray={`${String(circumference * (percent / 100))} ${String(circumference)}`}
        />
      ) : null}
    </>
  )
}
