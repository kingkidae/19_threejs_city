import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { CENTER } from './geo.js'
import { buildGraph, lightFor, stepVehicles, posOf, KINDS, signalOn, stopLine, nearestRoad } from './traffic.js'
import { makeColliders, collide } from './collide.js'
import { stepAvatar, WALK, RUN } from './avatar.js'

// 중심에서 동서·남북으로 400m 씩 뻗은 2차로 십자 교차로 (간선 4방향 → 신호)
const d = 0.004
const at = (dx, dy) => ({ lon: CENTER[0] + dx, lat: CENTER[1] + dy })
const cross = [
  { type: 'way', tags: { highway: 'secondary' }, nodes: [1, 0, 2], geometry: [at(-d, 0), at(0, 0), at(d, 0)] },
  { type: 'way', tags: { highway: 'secondary' }, nodes: [3, 0, 4], geometry: [at(0, -d), at(0, 0), at(0, d)] },
  { type: 'way', tags: { highway: 'residential', oneway: 'yes' }, nodes: [2, 5], geometry: [at(d, 0), at(d, d)] },
]
const rnd = () => 0.5

test('그래프: 양방향은 간선 2개, 일방통행은 1개, 간선 십자 교차로에 신호', () => {
  const g = buildGraph(cross)
  assert.equal(g.edges.length, 4 * 2 + 1)
  assert.deepEqual(g.signals.map((v) => v.id), [0])
})

test('신호: 직교하는 두 방향은 동시에 녹색이 아니고, 40초 주기로 돈다', () => {
  const g = buildGraph(cross)
  const v = g.signals[0]
  const ew = v.inn.find((e) => Math.abs(e.dir[0]) > 0.9), ns = v.inn.find((e) => Math.abs(e.dir[1]) > 0.9)
  for (let t = 0; t < 40; t += 0.5) assert.ok(!(lightFor(v, ew, t) === 'green' && lightFor(v, ns, t) === 'green'))
  assert.equal(lightFor(v, ew, 3), lightFor(v, ew, 43))
  const seen = new Set(Array.from({ length: 80 }, (_, i) => lightFor(v, ew, i / 2)))
  assert.deepEqual([...seen].sort(), ['green', 'red', 'yellow'])
})

test('적신호면 정지선 앞에 서고, 녹색이 되면 출발한다', () => {
  const g = buildGraph(cross)
  const v = g.signals[0]
  const e = v.inn.find((x) => x.from.id === 1)
  assert.ok(signalOn(e))
  // 이 방향이 적색인 시각 찾기
  const red = Array.from({ length: 80 }, (_, i) => i / 2).find((t) => lightFor(v, e, t) === 'red' && lightFor(v, e, t + 10) === 'red')
  const car = { kind: 'car', ...KINDS.car, edge: e, next: v.out[0], s: e.len - 120, v: 10, yaw: 0, id: 0 }
  for (let i = 0; i < 1500; i++) stepVehicles([car], g, 1 / 60, red + 0.01, [], rnd) // 시간 고정 = 계속 적색
  const toLine = e.len - stopLine(e) - car.s - car.len / 2
  assert.ok(car.v < 0.3 && toLine > -0.5 && toLine < 8, `정지 위치 ${toLine}, 속도 ${car.v}`)
  const green = Array.from({ length: 80 }, (_, i) => i / 2).find((t) => lightFor(v, e, t) === 'green')
  for (let i = 0; i < 300; i++) stepVehicles([car], g, 1 / 60, green + 0.01, [], rnd)
  assert.ok(car.v > 3 || car.edge !== e)
})

test('앞차와 부딪히지 않고 간격을 유지한다', () => {
  const g = buildGraph(cross)
  const e = g.edges.find((x) => x.from.id === 0 && x.to.id === 2)
  const lead = { kind: 'car', ...KINDS.car, edge: e, next: null, s: 60, v: 0, yaw: 0, id: 0 }
  lead.vmax = 0 // 서 있는 앞차
  const car = { kind: 'car', ...KINDS.car, edge: e, next: null, s: 5, v: 14, yaw: 0, id: 1 }
  let minGap = Infinity
  for (let i = 0; i < 600; i++) {
    stepVehicles([lead, car], g, 1 / 60, 0, [], rnd)
    minGap = Math.min(minGap, lead.s - car.s - car.len)
  }
  assert.ok(minGap > 0.5, `최소 간격 ${minGap}`)
})

test('차량은 진행 방향 오른쪽 차로로 달린다', () => {
  const g = buildGraph(cross)
  const east = g.edges.find((x) => x.from.id === 0 && x.to.id === 2) // 동쪽으로 가는 차 → 남쪽(-n)에 있어야
  const [, n] = posOf({ edge: east, s: 10, lateral: 0 })
  assert.ok(n < -1)
})

test('충돌: 건물 안으로 들어오면 가까운 벽 밖으로, 차량과 겹치면 밀어낸다', () => {
  const grid = makeColliders([{ ring: [[0, 0], [10, 0], [10, 10], [0, 10]], base: 0, top: 20 }])
  const h = collide([1, 5], 0.5, 0, 1.8, grid) // 서쪽 벽 1m 안쪽
  assert.ok(h && h.ne < -0.99 && Math.abs(h.depth - 1.5) < 1e-9)
  assert.equal(collide([1, 5], 0.5, 25, 1.8, grid), null) // 지붕보다 높이 날면 안 부딪힘
  assert.equal(collide([-3, 5], 0.5, 0, 1.8, grid), null)
  const c = collide([0, 0], 0.5, 0, 1.8, new Map(), [{ e: 1, n: 0, r: 1, base: 0, top: 1.6, ve: -10, vn: 0 }])
  assert.ok(c && c.ne === -1 && Math.abs(c.depth - 0.5) < 1e-9 && c.ve === -10)
})

test('아바타: 걷기·달리기 속도, 점프 후 착지, 충돌 직후엔 조작 무시', () => {
  const s = { pos: new Vector3(), vel: new Vector3(), yaw: 0, onGround: true, stun: 0 }
  for (let i = 0; i < 120; i++) stepAvatar(s, { fwd: 1, side: 0, turn: 0, run: false, jump: false }, 1 / 60)
  assert.ok(Math.abs(Math.hypot(s.vel.x, s.vel.z) - WALK) < 0.05 && s.vel.z < 0)
  for (let i = 0; i < 120; i++) stepAvatar(s, { fwd: 1, side: 1, turn: 0, run: true, jump: false }, 1 / 60)
  assert.ok(Math.abs(Math.hypot(s.vel.x, s.vel.z) - RUN) < 0.1)
  stepAvatar(s, { fwd: 0, side: 0, turn: 0, run: false, jump: true }, 1 / 60)
  let top = 0
  for (let i = 0; i < 120; i++) { stepAvatar(s, { fwd: 0, side: 0, turn: 0, run: false, jump: false }, 1 / 60); top = Math.max(top, s.pos.y) }
  assert.ok(top > 0.9 && top < 1.3 && s.onGround && s.pos.y === 0)
  s.vel.set(0, 0, 5) // 튕겨나는 중
  s.stun = 0.4
  stepAvatar(s, { fwd: 1, side: 0, turn: 0, run: true, jump: false }, 1 / 60)
  assert.ok(s.vel.z > 4) // 앞으로 가려 해도 뒤로 밀려난다
})

test('자동차 출발점: 가장 가까운 도로의 우측 차로, 그 차로 진행 방향', () => {
  const g = buildGraph(cross)
  const r = nearestRoad(g, 100, 6) // 동쪽 도로 북쪽 가장자리 근처 → 서쪽으로 가는 차로(우측통행)
  assert.ok(r.n > 0 && r.n < 7.5 && Math.abs(r.e - 100) < 1) // 15m 도로의 북쪽 절반(서행 방향 차로들) 안
  assert.ok(Math.abs(r.yaw - Math.PI / 2) < 1e-6) // 앞(-z)이 서쪽을 향한다
})
