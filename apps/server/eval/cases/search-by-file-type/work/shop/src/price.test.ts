import { formatPrice } from './price'

if (formatPrice(2) !== '€ 2.00') throw new Error('price')
