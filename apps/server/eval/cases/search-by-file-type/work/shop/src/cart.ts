import { formatPrice } from './price'

export function cartLine(amount: number) {
  return formatPrice(amount)
}
