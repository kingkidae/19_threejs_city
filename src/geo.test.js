import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BBOX, CENTER, toMerc, fromMerc, project, mercTiles, splitTile } from './geo.js'

test('merc 왕복 변환', () => {
  const [lon, lat] = fromMerc(...toMerc(128.63, 35.86))
  assert.ok(Math.abs(lon - 128.63) < 1e-9 && Math.abs(lat - 35.86) < 1e-9)
})

test('타일이 bbox 를 빈틈없이 덮는다', () => {
  const tiles = mercTiles(1000)
  const [x0, y0] = toMerc(BBOX.west, BBOX.south)
  const [x1, y1] = toMerc(BBOX.east, BBOX.north)
  const area = tiles.reduce((s, [a, b, c, d]) => s + (c - a) * (d - b), 0)
  assert.ok(Math.abs(area - (x1 - x0) * (y1 - y0)) < 1)
  assert.equal(splitTile(tiles[0]).length, 4)
})

test('로컬 투영: 중심은 원점, 북동쪽은 +', () => {
  assert.deepEqual(project(...CENTER), [0, 0])
  const [e, n] = project(BBOX.east, BBOX.north)
  assert.ok(e > 1000 && e < 1500 && n > 1000 && n < 1300)
})

test('로컬 투영 축척: WGS84 기준 위도 1도 ≈ 110.9km (35.86°N)', () => {
  const [, n] = project(CENTER[0], CENTER[1] + 1)
  assert.ok(Math.abs(n - 110930) < 30)
})

test('clipRing: 사각형으로 자르고, 밖은 비운다', async () => {
  const { clipRing } = await import('./geo.js')
  const sq = [[-5, -5], [5, -5], [5, 5], [-5, 5]]
  const c = clipRing(sq, [0, 0, 10, 10])
  const area = Math.abs(c.reduce((s, [x, y], i) => s + x * c[(i + 1) % c.length][1] - c[(i + 1) % c.length][0] * y, 0)) / 2
  assert.equal(area, 25)
  assert.equal(clipRing(sq, [100, 100, 10, 10]).length, 0)
})

test('toGround: 건물 크기 솟음은 깎고, 넓은 언덕은 남긴다', async () => {
  const { toGround } = await import('./geo.js')
  const w = 60, h = 60
  const d = new Float32Array(w * h).fill(50)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= 10 && x < 14 && y >= 10 && y < 14) d[y * w + x] = 80 // 30m 폭 건물 (+30m)
    d[y * w + x] += 40 * Math.exp(-((x - 40) ** 2 + (y - 40) ** 2) / 200) // 반경 ~100m 언덕 (+40m)
  }
  const g = toGround(d, w, h, 6, 4)
  assert.ok(Math.abs(g[12 * w + 12] - 50) < 1, `건물 자리 ${g[12 * w + 12]}`)
  assert.ok(g[40 * w + 40] - 50 > 25, `언덕 꼭대기 ${g[40 * w + 40]}`)
})

test('inRing: 안/밖 판정', async () => {
  const { inRing } = await import('./geo.js')
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]]
  assert.ok(inRing([5, 5], sq))
  assert.ok(!inRing([15, 5], sq))
})

test('WMTS 타일이 캔버스를 덮고 표준 타일 번호와 일치', async () => {
  const { wmtsTiles } = await import('./geo.js')
  const z = 17
  const { width, height, tiles } = wmtsTiles(z)
  assert.ok(Math.min(...tiles.map((t) => t.px)) <= 0 && Math.min(...tiles.map((t) => t.py)) <= 0)
  assert.ok(Math.max(...tiles.map((t) => t.px + 256)) >= width && Math.max(...tiles.map((t) => t.py + 256)) >= height)
  // 표준 slippy map 공식으로 중심 타일 번호 계산
  const [lon, lat] = CENTER
  const x = Math.floor(((lon + 180) / 360) * 2 ** z)
  const y = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z)
  const t = tiles.find((t) => t.x === x && t.y === y)
  assert.ok(t && t.px < width / 2 && t.px + 256 > width / 2 && t.py < height / 2 && t.py + 256 > height / 2)
})

test('지형 샘플러: 모서리·중앙 보간, 북쪽이 0행', async () => {
  const { makeSampler } = await import('./geo.js')
  // 2x2: 북서 0, 북동 10, 남서 20, 남동 30
  const at = makeSampler({ data: [0, 10, 20, 30], w: 2, h: 2 }, [0, 0, 100, 100])
  assert.equal(at(0, 100), 0)
  assert.equal(at(100, 100), 10)
  assert.equal(at(0, 0), 20)
  assert.equal(at(50, 50), 15)
  assert.equal(at(-999, 999), 0) // 범위 밖은 가장자리
})
