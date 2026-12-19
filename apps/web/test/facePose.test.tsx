// @vitest-environment jsdom
import { happy } from '@manor/blobatar/expression'
import { Blobatar } from '@manor/blobatar/react'
import { posedEye } from '@manor/client-runtime/busy-face'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { useFacePose } from '../src/components/faceMotion'

function Posed({ host, held }: { host: HTMLElement; held: boolean }) {
  useFacePose({ current: host }, held ? happy : undefined, 'face')
  return null
}

it('reshapes both eyes for a pose, the right one by its own share, and leaves no trace after it', () => {
  const host = document.createElement('span')
  host.innerHTML = renderToStaticMarkup(<Blobatar name="Wren" size={80} animate="always" />)
  const [left, right] = [...host.querySelectorAll<SVGPathElement>('.mo-eye path')]
  const [from, to] = [left!.getAttribute('d')!, right!.getAttribute('d')!]
  // jsdom keeps no `d` property, so the test reads what the hook writes.
  const wrote: Array<[string, string]> = []
  for (const path of [left!, right!]) path.style.setProperty = (name, value) => { wrote.push([name, value ?? '']); path.setAttribute('style', '') }

  let page!: ReactTestRenderer
  act(() => { page = create(<Posed host={host} held />) })
  const { esx, esy, esx2, esy2 } = happy.p
  expect(wrote).toEqual([['d', `path("${posedEye(from, esx, esy)}")`], ['d', `path("${posedEye(to, esx + esx2, esy + esy2)}")`]])
  act(() => page.update(<Posed host={host} held={false} />))
  // The loop and the gaze find the eye under its finish by its having no style.
  expect([left, right].map((path) => path!.hasAttribute('style'))).toEqual([false, false])
})
