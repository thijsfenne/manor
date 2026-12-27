import { createElement, isValidElement, useLayoutEffect, useRef, type ReactNode } from 'react'

type Props = Record<string, unknown> & { children?: ReactNode | ((state: { pressed: boolean }) => ReactNode); style?: unknown }

/** The words of every text drawn since the last `takeDrawn`, one entry per render. */
let drawn: string[] = []

export function takeDrawn(): string[] {
  const taken = drawn
  drawn = []
  return taken
}

const flatten = (style: unknown): object => Array.isArray(style)
  ? Object.assign({}, ...style.map(flatten)) as object
  : typeof style === 'object' && style !== null ? style : {}

/**
 * Stands in for a native view: an element that carries the view's own props and style as
 * text, so two trees compare whole. A press on it reaches the handlers of its last render.
 */
export function nativeView(name: string) {
  return function NativeView({ children, style, onPress, onSwipeableWillOpen, ...props }: Props) {
    const node = useRef<HTMLElement>(null)
    useLayoutEffect(() => {
      if (name === 'text') drawn.push(node.current?.textContent ?? '')
    })
    const told = JSON.stringify({ ...props, style: flatten(typeof style === 'function' ? style({ pressed: false }) : style) }, (_key, value: unknown) =>
      typeof value === 'function' ? 'function' : isValidElement(value) ? 'element' : value)
    return createElement(`native-${name}`, {
      ref: node,
      'data-props': told,
      'data-pressable': onPress === undefined ? undefined : true,
      onClick: onPress,
      onDoubleClick: onSwipeableWillOpen,
    }, typeof children === 'function' ? children({ pressed: false }) : children)
  }
}

export const View = nativeView('view')
export const Text = nativeView('text')
export const Pressable = nativeView('pressable')
export const ScrollView = nativeView('scroll')
export const Platform = { OS: 'ios', select: (options: { ios?: unknown; default?: unknown }) => options.ios ?? options.default }
export const StyleSheet = { create: <T,>(styles: T) => styles, flatten, hairlineWidth: 0.5, absoluteFill: {} }
export const DynamicColorIOS = ({ dark }: { dark: string }) => dark
export const useColorScheme = () => 'dark'
export const useWindowDimensions = () => ({ width: 390, height: 844, fontScale: 1 })
export const Linking = {}
export const Alert = {}
export const ActionSheetIOS = {}
