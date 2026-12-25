import { formatPrice } from './price'

export function invoiceLine(amount: number) {
  return formatPrice(amount)
}
