import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { FRAME, fromMerc, project, clipRing } from './geo.js'
import { buildingDims, buildingStyle, roadWidth } from './data.js'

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

// 항공사진 위에 반투명으로 얹어 차선이 비치게 한다
const roadMaterial = () => new THREE.MeshBasicMaterial({ color: '#30343a', transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide })
const roadMesh = (pos) => new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)), roadMaterial())

// OSM way 들을 지형 위 띠로 만든다. 긴 구간은 20m 단위로 잘라 지형을 따라가게 한다
export function osmRoadMesh(ways, heightAt) {
  const pos = []
  const at = (e, n, o) => [e, heightAt(e, n) + o, -n]
  for (const w of ways) {
    if (!w.geometry) continue
    const half = roadWidth(w.tags.highway) / 2
    // out geom(bbox) 는 bbox 밖 노드를 null 로 준다
    const pts = w.geometry.map((p) => p && project(p.lon, p.lat))
    for (let i = 0; i < pts.length - 1; i++) {
      if (!pts[i] || !pts[i + 1]) continue
      const [x0, n0] = pts[i], [x1, n1] = pts[i + 1]
      const len = Math.hypot(x1 - x0, n1 - n0) || 1
      const ox = (-(n1 - n0) / len) * half, on = ((x1 - x0) / len) * half
      const steps = Math.ceil(len / 20)
      for (let s = 0; s < steps; s++) {
        const [ea, na] = [x0 + ((x1 - x0) * s) / steps, n0 + ((n1 - n0) * s) / steps]
        const [eb, nb] = [x0 + ((x1 - x0) * (s + 1)) / steps, n0 + ((n1 - n0) * (s + 1)) / steps]
        const a = at(ea + ox, na + on, 0.3), b = at(ea - ox, na - on, 0.3)
        const c = at(eb + ox, nb + on, 0.3), d = at(eb - ox, nb - on, 0.3)
        pos.push(...a, ...b, ...c, ...b, ...d, ...c)
      }
    }
  }
  return roadMesh(pos)
}

// 실폭도로 폴리곤(EPSG:4326) → bbox 로 자르고 삼각분할 → 긴 변을 15m 이하로 쪼개 지형에 얹는다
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
    for (const p of [a, b, c]) pos.push(p.x, heightAt(p.x, p.y) + 0.25, -p.y)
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
  return roadMesh(pos)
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
