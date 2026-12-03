// 대구 수성구 범어동(법정동) 경계 bbox — OSM relation 8864372 (Nominatim boundingbox)
export const BBOX = { west: 128.6168077, south: 35.8462212, east: 128.6446624, north: 35.8679202 }
export const CENTER = [(BBOX.west + BBOX.east) / 2, (BBOX.south + BBOX.north) / 2]

const R = 6378137
const D = Math.PI / 180
export const toMerc = (lon, lat) => [lon * D * R, Math.log(Math.tan(Math.PI / 4 + (lat * D) / 2)) * R]
export const fromMerc = (x, y) => [x / R / D, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / D]

// shortcut: 등장방형 로컬 투영(중심 기준 m), 수 km 범위면 오차 무시 가능 — 시 단위로 넓히면 TM(EPSG:5186)으로 교체
// WGS84 곡률반경을 써야 3D 타일(ECEF→ENU)과 1m 이내로 맞는다
const E2 = 0.00669437999014
const S2 = Math.sin(CENTER[1] * D) ** 2
const KX = (R / Math.sqrt(1 - E2 * S2)) * Math.cos(CENTER[1] * D) * D
const KY = ((R * (1 - E2)) / (1 - E2 * S2) ** 1.5) * D
export const project = (lon, lat) => [(lon - CENTER[0]) * KX, (lat - CENTER[1]) * KY] // [동쪽 m, 북쪽 m]
// 시작·리스폰 지점: 범어네거리(달구벌대로 × 동대구로, OSM 교차 노드 4개의 중심)
export const START = project(128.62619, 35.85905)

// bbox 의 로컬 좌표 [서 m, 남 m, 폭, 높이]
const [W0, S0] = project(BBOX.west, BBOX.south)
const [E0, N0] = project(BBOX.east, BBOX.north)
export const FRAME = [W0, S0, E0 - W0, N0 - S0]

// 링을 FRAME 사각형으로 자른다 (Sutherland–Hodgman). 링은 [[e, n], ...]
export function clipRing(ring, [x0, y0, w, h] = FRAME) {
  const edges = [[0, x0, 1], [0, x0 + w, -1], [1, y0, 1], [1, y0 + h, -1]] // [축, 값, 안쪽 방향]
  let out = ring
  for (const [k, v, s] of edges) {
    const inside = (p) => (p[k] - v) * s >= 0
    const src = out
    out = []
    src.forEach((p, i) => {
      const q = src[(i + 1) % src.length]
      if (inside(p)) out.push(p)
      if (inside(p) !== inside(q)) {
        const t = (v - p[k]) / (q[k] - p[k])
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
      }
    })
    if (!out.length) break
  }
  return out
}

// 점이 링 안에 있는지 (짝홀 규칙)
export function inRing([x, y], ring) {
  let c = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

// bbox 를 EPSG:3857 기준 size(m) 격자 타일로 쪼갠다 (vworld WFS 는 요청당 최대 1000건)
export function mercTiles(size, b = BBOX) {
  const [x0, y0] = toMerc(b.west, b.south)
  const [x1, y1] = toMerc(b.east, b.north)
  const tiles = []
  for (let x = x0; x < x1; x += size)
    for (let y = y0; y < y1; y += size) tiles.push([x, y, Math.min(x + size, x1), Math.min(y + size, y1)])
  return tiles
}

export const splitTile = ([x0, y0, x1, y1]) => {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2
  return [[x0, y0, mx, my], [mx, y0, x1, my], [x0, my, mx, y1], [mx, my, x1, y1]]
}

// bbox 를 덮는 WMTS(구글/vworld 타일 체계) 타일과 캔버스 내 픽셀 위치. 캔버스는 bbox 와 정확히 일치한다.
const HALF = Math.PI * R
export function wmtsTiles(z, b = BBOX) {
  const T = (2 * HALF) / 2 ** z
  const [X0, Y0] = toMerc(b.west, b.south)
  const [X1, Y1] = toMerc(b.east, b.north)
  const scale = 256 / T
  const tiles = []
  for (let x = Math.floor((X0 + HALF) / T); x * T - HALF < X1; x++)
    for (let y = Math.floor((HALF - Y1) / T); HALF - y * T > Y0; y++)
      tiles.push({ x, y, px: (x * T - HALF - X0) * scale, py: (Y1 - (HALF - y * T)) * scale })
  return { width: (X1 - X0) * scale, height: (Y1 - Y0) * scale, tiles }
}

// DSM(건물·수관 높이가 섞인 표면) → 지면 근사. 형태학적 열림(최솟값 r → 최댓값 r)으로 폭 2r 보다 좁은 솟음(건물)을
// 깎고, 상자 블러 2번으로 매끈하게. 폭이 넓은 언덕은 남는다. data 는 Float32Array(w*h)
export function toGround(data, w, h, r, blur) {
  const pass = (src, horiz, k, fn) => {
    const out = new Float32Array(src.length)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let acc = fn === 'mean' ? 0 : src[y * w + x], cnt = 0
        for (let d = -k; d <= k; d++) {
          const xx = horiz ? Math.min(w - 1, Math.max(0, x + d)) : x
          const yy = horiz ? y : Math.min(h - 1, Math.max(0, y + d))
          const v = src[yy * w + xx]
          if (fn === 'min') acc = Math.min(acc, v)
          else if (fn === 'max') acc = Math.max(acc, v)
          else { acc += v; cnt++ }
        }
        out[y * w + x] = fn === 'mean' ? acc / cnt : acc
      }
    return out
  }
  let g = data
  for (const fn of ['min', 'max']) g = pass(pass(g, true, r, fn), false, r, fn)
  for (let i = 0; i < 2; i++) g = pass(pass(g, true, blur, 'mean'), false, blur, 'mean')
  return g
}

// bbox 에 맞춘 격자(grid: {data, w, h}, 0행=북쪽)를 로컬 좌표(동 m, 북 m)에서 이중선형 보간. 범위 밖은 가장자리 값.
export function makeSampler({ data, w, h }, [w0, s0, W, H]) {
  return (e, n) => {
    const x = Math.min(Math.max(((e - w0) / W) * (w - 1), 0), w - 1)
    const y = Math.min(Math.max((1 - (n - s0) / H) * (h - 1), 0), h - 1)
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1)
    const fx = x - x0, fy = y - y0
    const top = data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx
    const bot = data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx
    return top * (1 - fy) + bot * fy
  }
}
