import { inRing } from './geo.js'

const CELL = 50 // m, 건물 격자 칸
const key = (i, j) => `${i},${j}`

// 건물 충돌체 격자. items: [{ ring: [[e, n]...], base, top }] (로컬 m)
export function makeColliders(items) {
  const grid = new Map()
  for (const it of items) {
    const es = it.ring.map((p) => p[0]), ns = it.ring.map((p) => p[1])
    it.box = [Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns)]
    for (let i = Math.floor(it.box[0] / CELL); i <= Math.floor(it.box[2] / CELL); i++)
      for (let j = Math.floor(it.box[1] / CELL); j <= Math.floor(it.box[3] / CELL); j++) {
        const k = key(i, j)
        if (!grid.has(k)) grid.set(k, [])
        grid.get(k).push(it)
      }
  }
  return grid
}

// 세로 원기둥(중심 [e, n], 반지름 r, 바닥 y, 키 h)이 건물·차량과 겹치면 가장 깊은 것을 돌려준다.
// → { ne, nn: 밀어낼 방향(단위벡터, 로컬 동·북), depth: 겹친 깊이, ve, vn: 부딪힌 것의 속도 } | null
export function collide([e, n], r, y, h, grid, circles = []) {
  let best = null
  const take = (ne, nn, depth, ve = 0, vn = 0) => { if (depth > 0 && (!best || depth > best.depth)) best = { ne, nn, depth, ve, vn } }
  const seen = new Set()
  for (let i = Math.floor((e - r) / CELL); i <= Math.floor((e + r) / CELL); i++)
    for (let j = Math.floor((n - r) / CELL); j <= Math.floor((n + r) / CELL); j++)
      for (const b of grid.get(key(i, j)) ?? []) {
        if (seen.has(b)) continue
        seen.add(b)
        const [x0, y0, x1, y1] = b.box
        if (y > b.top || y + h < b.base || e < x0 - r || e > x1 + r || n < y0 - r || n > y1 + r) continue
        // 외곽선에서 가장 가까운 점
        let d = Infinity, qe = 0, qn = 0
        b.ring.forEach(([ae, an], k) => {
          const [be, bn] = b.ring[(k + 1) % b.ring.length]
          const le = be - ae, ln = bn - an, l2 = le * le + ln * ln || 1
          const t = Math.max(0, Math.min(1, ((e - ae) * le + (n - an) * ln) / l2))
          const pe = ae + le * t, pn = an + ln * t, dd = Math.hypot(e - pe, n - pn)
          if (dd < d) [d, qe, qn] = [dd, pe, pn]
        })
        if (inRing([e, n], b.ring)) take((qe - e) / (d || 1), (qn - n) / (d || 1), d + r) // 안에 들어왔으면 가까운 벽 밖으로
        else if (d < r) take((e - qe) / (d || 1), (n - qn) / (d || 1), r - d)
      }
  for (const c of circles) {
    if (y > c.top || y + h < c.base) continue
    const d = Math.hypot(e - c.e, n - c.n)
    if (d < r + c.r) take(d ? (e - c.e) / d : 1, d ? (n - c.n) / d : 0, r + c.r - d, c.ve, c.vn)
  }
  return best
}
