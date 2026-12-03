import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { project } from './geo.js'
import { roadWidth, isOneway, laneWidth, ROAD_TOP } from './data.js'

// ── 도로 그래프 (OSM way 의 node id 로 연결, 우측통행)
const DRIVE = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$/
const MAJOR = /^(motorway|trunk|primary|secondary|tertiary)/
const KMH = 1 / 3.6

export function buildGraph(elements) {
  const nodes = new Map()
  const edges = []
  const node = (id, g) => {
    if (!nodes.has(id)) nodes.set(id, { id, p: project(g.lon, g.lat), out: [], inn: [], signal: false })
    return nodes.get(id)
  }
  for (const w of elements) {
    if (w.type !== 'way' || !DRIVE.test(w.tags?.highway ?? '') || !w.nodes) continue
    const oneway = isOneway(w.tags)
    const width = roadWidth(w.tags.highway)
    const major = MAJOR.test(w.tags.highway)
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const g0 = w.geometry[i], g1 = w.geometry[i + 1]
      if (!g0 || !g1) continue // bbox 밖
      const a = node(w.nodes[i], g0), b = node(w.nodes[i + 1], g1)
      const add = (from, to) => {
        const de = to.p[0] - from.p[0], dn = to.p[1] - from.p[1], len = Math.hypot(de, dn)
        if (len < 0.5) return
        const e = { from, to, len, dir: [de / len, dn / len], width, major, oneway, limit: (major ? 50 : 30) * KMH }
        from.out.push(e)
        to.inn.push(e)
        edges.push(e)
      }
      if (w.tags.oneway === '-1') add(b, a)
      else {
        add(a, b)
        if (!oneway) add(b, a)
      }
    }
  }
  // 신호등: OSM traffic_signals + 간선도로끼리 만나는 교차로(간선 이웃 3개 이상)
  const osmSignals = new Set(elements.filter((e) => e.type === 'node' && e.tags?.highway === 'traffic_signals').map((e) => e.id))
  for (const v of nodes.values()) {
    const majorNb = new Set([...v.out.filter((e) => e.major).map((e) => e.to), ...v.inn.filter((e) => e.major).map((e) => e.from)])
    if ((osmSignals.has(v.id) || majorNb.size >= 3) && v.inn.length) {
      v.signal = true
      // 가까운 신호(복선 교차로의 노드 4개 등)는 같은 주기로 묶는다
      v.offset = (Math.abs(Math.floor(v.p[0] / 80) * 7919 + Math.floor(v.p[1] / 80) * 104729) % 40)
      v.axis = Math.atan2(v.inn[0].dir[1], v.inn[0].dir[0])
    }
  }
  return { nodes: [...nodes.values()], edges, signals: [...nodes.values()].filter((v) => v.signal) }
}

// 신호 주기 40초: A축 녹 17 → 황 3 → B축 녹 17 → 황 3. 진입 방향이 첫 진입로와 나란하면 A축
const CYCLE = 40
export function lightFor(node, edge, t) {
  const along = Math.abs(Math.cos(Math.atan2(edge.dir[1], edge.dir[0]) - node.axis)) > Math.SQRT1_2
  const k = (((t + node.offset) % CYCLE) + CYCLE) % CYCLE
  const phase = along ? k : (k + CYCLE / 2) % CYCLE
  return phase < 17 ? 'green' : phase < 20 ? 'yellow' : 'red'
}
// 20m 보다 짧은 진입로(교차로 안쪽 연결부)는 신호를 받지 않는다
export const signalOn = (edge) => edge.to.signal && edge.len >= 20
export const stopLine = (edge) => Math.min(edge.width / 2 + 2, edge.len / 2)

// ── 차량. type: car | bus | moto
export const KINDS = {
  car: { len: 4.4, vmax: 60 * KMH, acc: 2.5, r: 1.1, top: 1.6, lateral: 0 },
  bus: { len: 11, vmax: 45 * KMH, acc: 1.2, r: 1.4, top: 3.2, lateral: 0 },
  moto: { len: 2, vmax: 70 * KMH, acc: 4, r: 0.5, top: 1.6, lateral: 1.3 }, // 오토바이는 차선 오른쪽 가장자리
}

const pickNext = (edge, kind, rnd) => {
  let c = edge.to.out.filter((e) => e.to !== edge.from)
  if (kind === 'bus' && c.some((e) => e.major)) c = c.filter((e) => e.major) // 버스는 간선도로 위주
  if (!c.length) c = edge.to.out // 막다른 길은 유턴
  return c.length ? c[Math.floor(rnd() * c.length)] : null
}

export function spawnVehicles(graph, counts, rnd = Math.random) {
  const pool = graph.edges.filter((e) => e.len > 15)
  const busPool = pool.filter((e) => e.major)
  const out = []
  for (const [kind, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      const src = kind === 'bus' && busPool.length ? busPool : pool
      const edge = src[Math.floor(rnd() * src.length)]
      out.push({ kind, ...KINDS[kind], edge, next: pickNext(edge, kind, rnd), s: rnd() * edge.len, v: 0, yaw: 0, id: out.length })
    }
  }
  return out
}

// IDM(지능형 운전자 모델) 가속도. gap: 앞 장애물까지 거리, dv: 내 속도 - 앞차 속도
const idm = (v, v0, gap, dv, a) => {
  const s = 2 + v * 1.2 + (v * dv) / (2 * Math.sqrt(a * 3))
  return a * (1 - (v / v0) ** 4 - (Math.max(s, 0) / Math.max(gap, 0.1)) ** 2)
}

// 한 프레임. obstacles: 차량이 피해야 할 것들 [{ e, n }] (아바타·드론). 반환 없음, vehicles 를 갱신
export function stepVehicles(vehicles, graph, dt, t, obstacles = [], rnd = Math.random) {
  // 같은 간선 위 차들을 앞→뒤 순서로
  const onEdge = new Map()
  for (const c of vehicles) {
    if (!onEdge.has(c.edge)) onEdge.set(c.edge, [])
    onEdge.get(c.edge).push(c)
  }
  for (const list of onEdge.values()) list.sort((a, b) => b.s - a.s || a.id - b.id)
  for (const c of vehicles) {
    const list = onEdge.get(c.edge)
    const k = list.indexOf(c)
    let gap = Infinity, lv = 0
    if (k > 0) { // 같은 간선의 바로 앞차
      const l = list[k - 1]
      gap = l.s - c.s - (l.len + c.len) / 2
      lv = l.v
    } else if (c.next) { // 다음 간선의 맨 뒤 차
      const nl = onEdge.get(c.next)
      if (nl?.length) {
        const l = nl[nl.length - 1]
        gap = c.edge.len - c.s + l.s - (l.len + c.len) / 2
        lv = l.v
      }
    }
    // 신호: 정지선 앞에서 멈춘다. 황색인데 이미 못 멈출 거리면 통과
    if (signalOn(c.edge)) {
      const toStop = c.edge.len - stopLine(c.edge) - c.s - c.len / 2
      const light = lightFor(c.edge.to, c.edge, t)
      if (toStop > -1 && (light === 'red' || (light === 'yellow' && toStop > (c.v * c.v) / 6)) && toStop < gap) {
        gap = toStop
        lv = 0
      }
    }
    // 앞을 막은 사람·드론(차선 폭 안, 25m 이내)
    const [ex, en] = posOf(c)
    for (const o of obstacles) {
      const dx = o.e - ex, dn = o.n - en
      const ahead = dx * c.edge.dir[0] + dn * c.edge.dir[1]
      const side = Math.abs(dx * c.edge.dir[1] - dn * c.edge.dir[0])
      if (ahead > 0 && ahead < 25 && side < 1.8 && ahead - c.len / 2 - 1 < gap) {
        gap = ahead - c.len / 2 - 1
        lv = 0
      }
    }
    const v0 = Math.max(0.1, Math.min(c.vmax, c.edge.limit * (c.kind === 'moto' ? 1.15 : 1)))
    c.v = Math.max(0, c.v + idm(c.v, v0, gap, c.v - lv, c.acc) * dt)
    c.s += c.v * dt
    while (c.s > c.edge.len) {
      if (!c.next) { // 갈 곳이 없으면(경계 밖으로 나가는 일방통행) 다른 곳에서 다시 출발
        Object.assign(c, spawnVehicles(graph, { [c.kind]: 1 }, rnd)[0], { id: c.id })
        break
      }
      c.s -= c.edge.len
      c.edge = c.next
      c.next = pickNext(c.edge, c.kind, rnd)
    }
  }
}

// 차량 위치(로컬 동·북 m): 진행 방향 오른쪽으로 차로 중앙만큼 비켜선다
export function posOf(c) {
  const { from, dir, width, oneway } = c.edge
  const off = width / 2 - laneWidth(width, oneway) / 2 + c.lateral // 가장 오른쪽 차로 중앙(도로에 그린 차선과 맞춘다)
  return [from.p[0] + dir[0] * c.s + dir[1] * off, from.p[1] + dir[1] * c.s - dir[0] * off]
}

// 점(e, n)에서 가장 가까운 차도 위 한 점과 그 방향(yaw). 우측 차로 중앙에 세운다
export function nearestRoad(graph, e, n) {
  let best = null, bd = Infinity
  for (const edge of graph.edges) {
    if (edge.len < 10) continue
    const [fe, fn] = edge.from.p
    const s = Math.max(2, Math.min(edge.len - 2, (e - fe) * edge.dir[0] + (n - fn) * edge.dir[1]))
    const c = { edge, s, lateral: 0 }
    const [pe, pn] = posOf(c)
    const d = Math.hypot(pe - e, pn - n)
    if (d < bd) { bd = d; best = { e: pe, n: pn, yaw: Math.atan2(-edge.dir[0], edge.dir[1]) } }
  }
  return best
}

// ── 메시
const paint = (g, rgb) => {
  const c = new Float32Array(g.attributes.position.count * 3)
  for (let i = 0; i < c.length; i += 3) c.set(rgb, i)
  g.deleteAttribute('uv')
  return g.setAttribute('color', new THREE.BufferAttribute(c, 3))
}
const box = (w, h, l, x, y, z, rgb) => paint(new THREE.BoxGeometry(w, h, l).translate(x, y, z), rgb)
const wheel = (r, w, x, y, z) => paint(new THREE.CylinderGeometry(r, r, w, 12).rotateZ(Math.PI / 2).translate(x, y, z), [0.06, 0.06, 0.06])
const W = [1, 1, 1], GLASS = [0.12, 0.14, 0.17], LIGHT = [1, 0.95, 0.8], TAIL = [0.8, 0.05, 0.05]
const axles = (x, r, zs) => zs.flatMap((z) => [wheel(r, 0.25, -x, r, z), wheel(r, 0.25, x, r, z)])

// 앞 = -z. 흰색 부분에 인스턴스 색(차체 색)이 곱해진다
const GEOMS = {
  car: () => mergeGeometries([
    box(1.8, 0.7, 4.4, 0, 0.65, 0, W), box(1.6, 0.6, 2.3, 0, 1.25, 0.25, GLASS), box(1.62, 0.05, 2.0, 0, 1.57, 0.3, W),
    box(1.5, 0.15, 0.05, 0, 0.75, -2.21, LIGHT), box(1.5, 0.15, 0.05, 0, 0.8, 2.21, TAIL), ...axles(0.8, 0.33, [-1.4, 1.4]),
  ]),
  bus: () => mergeGeometries([
    box(2.5, 2.7, 11, 0, 1.85, 0, W), box(2.52, 1.0, 10.2, 0, 2.3, 0.2, GLASS), box(2.3, 1.4, 0.05, 0, 2.0, -5.51, GLASS),
    box(2.0, 0.2, 0.05, 0, 0.8, -5.51, LIGHT), ...axles(1.05, 0.5, [-3.6, 3.4]),
  ]),
  moto: () => mergeGeometries([
    box(0.3, 0.45, 1.5, 0, 0.7, 0, W), box(0.5, 0.65, 0.35, 0, 1.3, 0.15, [0.15, 0.15, 0.18]), paint(new THREE.SphereGeometry(0.17, 10, 8).translate(0, 1.78, 0.05), W),
    box(0.6, 0.05, 0.05, 0, 1.15, -0.55, [0.2, 0.2, 0.2]), wheel(0.3, 0.12, 0, 0.3, -0.7), wheel(0.3, 0.12, 0, 0.3, 0.7),
  ]),
}
const COLORS = {
  car: ['#f2f2f2', '#1b1c1e', '#9aa0a6', '#2a3e66', '#7b1f24', '#c9c4b8', '#4a5a4a', '#f2f2f2', '#1b1c1e'],
  bus: ['#1e6fd9', '#3cb043', '#e0393e'], // 대구 간선·지선·급행
  moto: ['#d62828', '#1b1c1e', '#f2f2f2', '#2a6fdb', '#f4a300'],
}

// 차량 + 신호등 전체. update(dt, t, obstacles, heightAt) 를 매 프레임 부른다
export function createTraffic(graph, heightAt, counts = { car: 100, bus: 20, moto: 100 }) {
  const group = new THREE.Group()
  const vehicles = spawnVehicles(graph, counts)
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.3 })
  const meshes = {}
  for (const kind of Object.keys(counts)) {
    const list = vehicles.filter((v) => v.kind === kind)
    const m = new THREE.InstancedMesh(GEOMS[kind](), mat, list.length)
    m.castShadow = true
    m.frustumCulled = false // 인스턴스가 맵 전체에 흩어져 있다
    list.forEach((v, i) => m.setColorAt(i, new THREE.Color(COLORS[kind][v.id % COLORS[kind].length])))
    meshes[kind] = { mesh: m, list }
    group.add(m)
  }

  // 신호등: 진입로마다 오른쪽 길가에 기둥 + 3색 등. 등 색은 상태가 바뀔 때만 다시 칠한다
  const heads = []
  for (const v of graph.signals) for (const e of v.inn) if (signalOn(e)) heads.push(e)
  const pole = new THREE.InstancedMesh(mergeGeometries([
    paint(new THREE.CylinderGeometry(0.09, 0.11, 5, 8).translate(0, 2.5, 0), [0.3, 0.32, 0.3]),
    box(0.4, 1.15, 0.3, 0, 5.2, 0, [0.12, 0.12, 0.12]),
  ]), mat, heads.length)
  const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.15, 10, 8), new THREE.MeshBasicMaterial({ toneMapped: false }), heads.length * 3)
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = THREE.Object3D.DEFAULT_UP
  heads.forEach((e, i) => {
    const back = stopLine(e)
    const side = e.width / 2 + 1 // 길가
    const pe = e.to.p[0] - e.dir[0] * back + e.dir[1] * side, pn = e.to.p[1] - e.dir[1] * back - e.dir[0] * side
    q.setFromAxisAngle(up, Math.atan2(-e.dir[0], e.dir[1]) + Math.PI) // 다가오는 차를 마주 본다
    const y = heightAt(pe, pn)
    pole.setMatrixAt(i, m4.compose(new THREE.Vector3(pe, y, -pn), q, one))
    for (let k = 0; k < 3; k++) {
      const local = new THREE.Vector3(0, 5.55 - k * 0.36, -0.17).applyQuaternion(q)
      lamps.setMatrixAt(i * 3 + k, m4.compose(local.add(new THREE.Vector3(pe, y, -pn)), q, one))
    }
  })
  pole.castShadow = true
  group.add(pole, lamps)
  const LAMP = { red: [0, '#ff2a1a'], yellow: [1, '#ffb800'], green: [2, '#1aff6a'] }
  const dim = new THREE.Color('#202020'), col = new THREE.Color()
  const shown = []

  const dummy = new THREE.Object3D()
  return {
    group,
    vehicles,
    update(dt, t, obstacles) {
      stepVehicles(vehicles, graph, dt, t, obstacles)
      for (const { mesh, list } of Object.values(meshes)) {
        list.forEach((c, i) => {
          const [e, n] = posOf(c)
          const target = Math.atan2(-c.edge.dir[0], c.edge.dir[1])
          let d = target - c.yaw
          d = Math.atan2(Math.sin(d), Math.cos(d))
          c.yaw += d * Math.min(1, dt * 8) // 꺾을 때 부드럽게
          dummy.position.set(e, heightAt(e, n) + ROAD_TOP, -n)
          dummy.rotation.set(0, c.yaw, 0)
          dummy.updateMatrix()
          mesh.setMatrixAt(i, dummy.matrix)
        })
        mesh.instanceMatrix.needsUpdate = true
      }
      let changed = false
      heads.forEach((e, i) => {
        const light = lightFor(e.to, e, t)
        if (shown[i] === light) return
        shown[i] = light
        changed = true
        for (let k = 0; k < 3; k++) lamps.setColorAt(i * 3 + k, k === LAMP[light][0] ? col.set(LAMP[light][1]) : dim)
      })
      if (changed) lamps.instanceColor.needsUpdate = true
    },
    // 충돌용 원: [{ e, n, r, base, top }] (긴 차는 원 여러 개, 높이는 해발 기준)
    circles() {
      return vehicles.flatMap((c) => {
        const [e, n] = posOf(c)
        const base = heightAt(e, n)
        const k = Math.max(1, Math.round(c.len / (c.r * 2)))
        return Array.from({ length: k }, (_, j) => {
          const o = (j - (k - 1) / 2) * (c.len / k)
          return { e: e + c.edge.dir[0] * o, n: n + c.edge.dir[1] * o, r: c.r, base, top: base + c.top, ve: c.edge.dir[0] * c.v, vn: c.edge.dir[1] * c.v }
        })
      })
    },
    nearestRoad: (e, n) => nearestRoad(graph, e, n),
    stats: () => ({ car: counts.car, bus: counts.bus, moto: counts.moto, signals: graph.signals.length, heads: heads.length }),
  }
}
