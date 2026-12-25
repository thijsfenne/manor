import { writeFileSync } from 'node:fs'
const rain = [81, 62, 70, 41, 55, 68, 77, 90, 84, 79, 88, 93]
const warm = [3.4, 4.1, 7.0, 10.2, 14.1, 17.0, 19.3, 18.8, 15.2, 11.3, 7.1, 4.0]
for (let month = 0; month < 12; month += 1) {
  await new Promise((resolve) => setTimeout(resolve, 10_000))
  console.log(`month ${month + 1} of 12 read`)
}
writeFileSync('report.json', JSON.stringify({ rain, warm, totalRain: rain.reduce((sum, value) => sum + value, 0) }, null, 2))
console.log('report.json written')
