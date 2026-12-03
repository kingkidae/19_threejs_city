import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { FRAME, fromMerc, project, clipRing } from './geo.js'
import { buildingDims, buildingStyle, roadWidth, isOneway, laneWidth, ROAD_TOP } from './data.js'

const BAY = 3.2 // 창 한 칸 폭(m)

// 외벽 스타일: 한 칸(창 1개 × 1개 층) 텍스처. win = [x, y, w, h] 비율
const STYLES = {
  house: { wall: '#ddd3c4', glass: '#3b4652', win: [0.3, 0.3, 0.4, 0.38], rough: 0.9 },
  brick: { wall: '#9b5f4a', glass: '#3b4652', win: [0.3, 0.3, 0.4, 0.38], rough: 0.95, brick: true },
  apartment: { wall: '#eeebe4', glass: '#58697a', win: [0.06, 0.28, 0.88, 0.5], rail: true, rough: 0.8 },
  shop: { wall: '#cfc8bc', glass: '#45535f', win: [0.1, 0.25, 0.8, 0.55], rough: 0.8 },
  office: { wall: '#6e7a85', glass: '#7d96ad', win: [0.03, 0.05, 0.94, 0.9], rough: 0.2, metal: 0.5 },
}

function wallMaterial({ wall, glass, win: [x, y, w, h], rail, brick, rough, metal = 0 }, maxAniso) {
  const S = 128
  const c = document.createElement('canvas')
  c.width = c.height = S
  const ctx = c.getContext('2d')
  ctx.fillStyle = wall
  ctx.fillRect(0, 0, S, S)
  if (brick) { // 줄눈: 가로줄 + 엇갈린 세로줄
    ctx.fillStyle = 'rgba(230,220,205,.35)'
    for (let r = 0; r < S; r += 8) {
      ctx.fillRect(0, r, S, 1)
      for (let k = (r / 8) % 2 ? 8 : 0; k < S; k += 16) ctx.fillRect(k, r, 1, 8)
    }
  }
  // 위쪽이 밝은 유리: 하늘 반사 흉내
  const g = ctx.createLinearGradient(0, y * S, 0, (y + h) * S)
  g.addColorStop(0, '#c4d3e0')
  g.addColorStop(0.35, glass)
  g.addColorStop(1, '#1e252c')
  ctx.fillStyle = g
  ctx.fillRect(x * S, y * S, w * S, h * S)
  ctx.fillStyle = 'rgba(0,0,0,.25)' // 창틀 그림자
  ctx.fillRect(x * S, y * S, w * S, 3)
  if (rail) { // 아파트 발코니 난간
    ctx.fillStyle = '#f7f5f0'
    ctx.fillRect(0, (y + h) * S - 12, S, 12)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = maxAniso
  return new THREE.MeshStandardMaterial({ map: tex, vertexColors: true, roughness: rough, metalness: metal })
}

// 비인덱스 BufferGeometry 의 group 하나를 떼어낸다 (ExtrudeGeometry: 0=윗/아랫면, 1=옆면)
function part(g, { start, count }) {
  const out = new THREE.BufferGeometry()
  for (const [k, a] of Object.entries(g.attributes))
    out.setAttribute(k, new THREE.BufferAttribute(a.array.slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize))
  return out
}

const polygonsOf = ({ type, coordinates } = {}) => (type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' ? coordinates : [])
const toLocal = (ring) => ring.map(([x, y]) => project(...fromMerc(x, y)))

// 건물 외곽(로컬 좌표). i = features 인덱스. 나무 배치·클릭 판정에 쓴다
export const footprints = (features) =>
  features.flatMap((f, i) => polygonsOf(f.geometry).map(([outer]) => {
    const ring = toLocal(outer)
    const es = ring.map((p) => p[0]), ns = ring.map((p) => p[1])
    return { i, ring, box: [Math.min(...es), Math.min(...ns), Math.max(...es), Math.max(...ns)] }
  }))

// 건물 밑면 높이: 외곽 중 지형이 가장 낮은 곳
export const baseOf = (ring, heightAt) => Math.min(...ring.map(([e, n]) => heightAt(e, n)))

// GeoJSON(EPSG:3857) 건물 → 지붕(항공사진 UV) + 외벽(층·칸 단위 UV), 지형의 가장 낮은 곳에 세운다
function buildingParts(f, i, title, heightAt) {
  const [w0, s0, W, H] = FRAME
  const { h, floors } = buildingDims(f.properties, title)
  const style = buildingStyle(f.properties, floors, title)
  const floorH = h / floors
  // 건물마다 외벽 색을 조금씩 다르게
  const r = ((i * 2654435761) % 1000) / 1000
  const tint = style === 'house' ? new THREE.Color().setHSL(0.05 + r * 0.08, 0.15 + r * 0.25, 0.6 + r * 0.25) : new THREE.Color().setScalar(0.7 + r * 0.2)
  const UVGenerator = {
    generateTopUV: (_, v, a, b, c) => [a, b, c].map((k) => new THREE.Vector2((v[k * 3] - w0) / W, (v[k * 3 + 1] - s0) / H)),
    generateSideWallUV: (_, v, a, b, c, d) => {
      const bays = Math.max(1, Math.round(Math.hypot(v[b * 3] - v[a * 3], v[b * 3 + 1] - v[a * 3 + 1]) / BAY))
      return [[0, a], [bays, b], [bays, c], [0, d]].map(([u, k]) => new THREE.Vector2(u, v[k * 3 + 2] / floorH))
    },
  }
  const vec = (ring) => toLocal(ring).map((p) => new THREE.Vector2(...p))
  return polygonsOf(f.geometry).map(([outer, ...holes]) => {
    const pts = vec(outer)
    const shape = new THREE.Shape(pts)
    shape.holes = holes.map((ring) => new THREE.Path(vec(ring)))
    const base = Math.min(...pts.map((p) => heightAt(p.x, p.y)))
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, UVGenerator }).rotateX(-Math.PI / 2).translate(0, base, 0)
    const roof = part(g, g.groups[0])
    const wall = part(g, g.groups[1])
    g.dispose()
    const col = new Float32Array(wall.attributes.position.count * 3)
    for (let k = 0; k < col.length; k += 3) col.set([tint.r, tint.g, tint.b], k)
    wall.setAttribute('color', new THREE.BufferAttribute(col, 3))
    return { roof, wall, style }
  })
}

const shadowMesh = (geometry, material) => {
  const m = new THREE.Mesh(geometry, material)
  m.castShadow = m.receiveShadow = true
  return m
}

// 단순 모형 건물 전체: 지붕 1개 + 외벽 스타일별 1개씩으로 합친다. titles[i] = features[i] 의 표제부(없으면 null)
export function buildingMeshes(features, titles, heightAt, roofMaterial, maxAniso) {
  const parts = features.flatMap((f, i) => buildingParts(f, i, titles[i], heightAt))
  const group = new THREE.Group()
  if (parts.length) {
    group.add(shadowMesh(mergeGeometries(parts.map((p) => p.roof)), roofMaterial))
    for (const style of Object.keys(STYLES)) {
      const walls = parts.filter((p) => p.style === style).map((p) => p.wall)
      if (walls.length) group.add(shadowMesh(mergeGeometries(walls), wallMaterial(STYLES[style], maxAniso)))
    }
  }
  parts.forEach((p) => { p.roof.dispose(); p.wall.dispose() })
  return group
}

// 도로 면: 인도(실폭도로 전체) < 차도(아스팔트) < 노면표시 순으로 살짝씩 띄우고, polygonOffset 으로 지형과 겹쳐 깜빡이지 않게 한다
const surface = (pos, col, level, roughness = 0.9) => {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.computeVertexNormals()
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
    color: col ? '#fff' : SIDEWALK, vertexColors: !!col, roughness, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2 * level, polygonOffsetUnits: -2 * level,
  }))
  mesh.receiveShadow = true
  return mesh
}
const SIDEWALK = '#b4ab9c' // 보도블록
// 정점 색은 선형(linear) 값이다: sRGB 로 아스팔트 #3a3c40, 차선 흰색, 중앙선 노랑 #f2b705 정도
const ASPHALT = [0.04, 0.043, 0.048], WHITE = [0.85, 0.85, 0.82], YELLOW = [0.88, 0.46, 0.01]
const LIFT = { walk: ROAD_TOP - 0.05, road: ROAD_TOP, mark: ROAD_TOP + 0.03 }

// 차도·차선: OSM 중심선 → 아스팔트 띠 + 노면표시(중앙선 노랑 겹실선, 차선 흰 점선 3m/5m, 가장자리 흰 실선)
export function osmRoadMesh(ways, heightAt) {
  const road = { pos: [], col: [] }, mark = { pos: [], col: [] }
  const put = (out, p, rgb) => { out.pos.push(...p); out.col.push(...rgb) }
  // 중심선 a→b 를 오른쪽으로 o 만큼 옮긴 폭 w 띠의 [t0, t1] 구간. 10m 마다 끊어 지형을 따라간다
  const band = (out, [ae, an], [be, bn], o, w, lift, rgb, t0 = 0, t1 = 1) => {
    const len = Math.hypot(be - ae, bn - an) || 1
    const re = (bn - an) / len, rn = -(be - ae) / len // 진행 방향 오른쪽 단위벡터
    const at = (t, side) => {
      const e = ae + (be - ae) * t + re * (o + side), n = an + (bn - an) * t + rn * (o + side)
      return [e, heightAt(e, n) + lift, -n]
    }
    const steps = Math.max(1, Math.ceil(((t1 - t0) * len) / 10))
    for (let k = 0; k < steps; k++) {
      const ta = t0 + ((t1 - t0) * k) / steps, tb = t0 + ((t1 - t0) * (k + 1)) / steps
      const q = [at(ta, -w / 2), at(ta, w / 2), at(tb, -w / 2), at(tb, w / 2)]
      for (const i of [0, 1, 2, 1, 3, 2]) put(out, q[i], rgb) // 위에서 봐서 반시계 → 법선이 위
    }
  }
  // 꺾이는 곳·교차로의 빈틈을 메우는 원판
  const disc = ([e, n], r) => {
    const p = (a) => [e + Math.cos(a) * r, heightAt(e + Math.cos(a) * r, n + Math.sin(a) * r) + LIFT.road, -(n + Math.sin(a) * r)]
    const c = [e, heightAt(e, n) + LIFT.road, -n]
    for (let k = 0; k < 12; k++) {
      put(road, c, ASPHALT); put(road, p((k / 12) * Math.PI * 2), ASPHALT); put(road, p(((k + 1) / 12) * Math.PI * 2), ASPHALT)
    }
  }
  for (const w of ways) {
    if (w.type !== 'way' || !w.geometry) continue
    const width = roadWidth(w.tags.highway), oneway = isOneway(w.tags), lw = laneWidth(width, oneway)
    // 차선 위치(중심선 기준 오른쪽 +): [오프셋, 폭, 색, 점선?]
    const lines = []
    if (width >= 6) { // 골목(서비스·미분류 좁은 길)에는 차선이 없다
      const edge = width / 2 - 0.3
      lines.push([edge, 0.15, WHITE, false], [-edge, 0.15, WHITE, false])
      if (oneway) for (let o = -width / 2 + lw; o < width / 2 - 0.5; o += lw) lines.push([o, 0.15, WHITE, true])
      else {
        lines.push([0.12, 0.12, YELLOW, false], [-0.12, 0.12, YELLOW, false])
        for (let o = lw; o < width / 2 - 0.5; o += lw) lines.push([o, 0.15, WHITE, true], [-o, 0.15, WHITE, true])
      }
    }
    // out geom(bbox) 는 bbox 밖 노드를 null 로 준다 → 끊긴 곳에서 나눈다
    const pts = w.geometry.map((p) => p && project(p.lon, p.lat))
    let dist = 0 // 점선 위상용 누적 거리
    pts.forEach((p, i) => { if (p) disc(p, width / 2) })
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      if (!a || !b) { dist = 0; continue }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (len < 0.01) continue
      band(road, a, b, 0, width, LIFT.road, ASPHALT)
      for (const [o, lwid, rgb, dashed] of lines) {
        if (!dashed) { band(mark, a, b, o, lwid, LIFT.mark, rgb); continue }
        for (let d = Math.floor(dist / 8) * 8; d < dist + len; d += 8) { // 3m 칠하고 5m 비운다
          const t0 = Math.max(0, (d - dist) / len), t1 = Math.min(1, (d + 3 - dist) / len)
          if (t1 > t0) band(mark, a, b, o, lwid, LIFT.mark, rgb, t0, t1)
        }
      }
      dist += len
    }
  }
  const group = new THREE.Group()
  group.add(surface(road.pos, road.col, 2), surface(mark.pos, mark.col, 3, 0.6))
  return group
}

// 인도: 실폭도로 폴리곤(EPSG:4326, 보도 포함 도로 구역 전체) → bbox 로 자르고 삼각분할 → 긴 변을 15m 이하로 쪼개 지형에 얹는다
export function roadAreaMesh(features, heightAt) {
  const pos = []
  const split = (a, b, c) => {
    const ab = a.distanceTo(b), bc = b.distanceTo(c), ca = c.distanceTo(a), m = Math.max(ab, bc, ca)
    if (m > 15) {
      if (m === ab) { const d = a.clone().lerp(b, 0.5); split(a, d, c); split(d, b, c) }
      else if (m === bc) { const d = b.clone().lerp(c, 0.5); split(a, b, d); split(a, d, c) }
      else { const d = c.clone().lerp(a, 0.5); split(a, b, d); split(d, b, c) }
      return
    }
    for (const p of [a, b, c]) pos.push(p.x, heightAt(p.x, p.y) + LIFT.walk, -p.y)
  }
  // 로컬 좌표로 바꿔 자르고, 닫는 점·연속 중복점을 뺀다
  const local = (ring) => clipRing(ring.map(([lon, lat]) => project(lon, lat)))
    .map(([x, y]) => new THREE.Vector2(x, y))
    .filter((p, i, a) => !p.equals(a[(i + a.length - 1) % a.length]))
  for (const f of features) {
    for (const [outer, ...holes] of polygonsOf(f.geometry)) {
      const contour = local(outer)
      if (contour.length < 3) continue
      const hs = holes.map(local).filter((h) => h.length >= 3)
      const all = [...contour, ...hs.flat()]
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, hs)) split(all[a], all[b], all[c])
    }
  }
  return surface(pos, null, 1)
}

// 나무를 피할 차도 모양(로컬 좌표): 실폭도로 링 + OSM 차도 중심선(끊긴 곳에서 나눔)
export function roadShapes(areas = [], elements = []) {
  const rings = areas.flatMap((f) => polygonsOf(f.geometry).flatMap(([outer]) => [outer.map(([lon, lat]) => project(lon, lat))]))
  const lines = []
  for (const w of elements) {
    if (w.type !== 'way' || !w.geometry) continue
    let pts = []
    for (const g of [...w.geometry, null]) {
      if (g) pts.push(project(g.lon, g.lat))
      else {
        if (pts.length > 1) lines.push({ pts, width: roadWidth(w.tags.highway) })
        pts = []
      }
    }
  }
  return { rings, lines }
}

// 선택한 건물 외곽선(바닥·지붕 테두리 + 모서리 기둥). 3D 타일에 가려지지 않게 깊이 테스트를 끈다
export function outlineMesh(ring, base, h) {
  const pos = []
  ring.forEach(([e, n], k) => {
    const [e2, n2] = ring[(k + 1) % ring.length]
    pos.push(e, base, -n, e2, base, -n2, e, base + h, -n, e2, base + h, -n2, e, base, -n, e, base + h, -n)
  })
  const line = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)), new THREE.LineBasicMaterial({ color: '#ffd60a', depthTest: false, transparent: true }))
  line.renderOrder = 10
  return line
}
