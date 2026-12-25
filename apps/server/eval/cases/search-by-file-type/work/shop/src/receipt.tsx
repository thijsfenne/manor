import { formatPrice } from './price'

export function receiptLine(amount: number) {
  return formatPrice(amount)
}
