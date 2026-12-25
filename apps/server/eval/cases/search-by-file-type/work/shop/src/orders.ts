import { formatPrice } from './price'

export function ordersLine(amount: number) {
  return formatPrice(amount)
}
