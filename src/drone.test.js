import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { stepDrone, MAX_SPEED, MIN_ALT } from './drone.js'

const drone = () => ({ pos: new Vector3(0, 100, 0), vel: new Vector3(), yaw: 0 })

test('최고 속도는 500km/h 를 넘지 않는다 (대각선 + 상승 동시 입력)', () => {
  const s = drone()
  for (let i = 0; i < 600; i++) stepDrone(s, { fwd: 1, side: 1, up: 1, turn: 0 }, 1 / 60)
  assert.ok(s.vel.length() <= MAX_SPEED + 1e-9)
  assert.ok(s.vel.length() * 3.6 > 499) // 10초 누르면 최고 속도 도달
})

test('yaw=0 에서 전진은 -z, 오른쪽은 +x, Q(turn+) 는 왼쪽 회전', () => {
  const s = drone()
  stepDrone(s, { fwd: 1, side: 0, up: 0, turn: 0 }, 0.1)
  assert.ok(s.vel.z < 0 && Math.abs(s.vel.x) < 1e-9)
  const r = drone()
  stepDrone(r, { fwd: 0, side: 1, up: 0, turn: 0 }, 0.1)
  assert.ok(r.vel.x > 0)
  const t = drone()
  stepDrone(t, { fwd: 0, side: 0, up: 0, turn: 1 }, 0.1)
  assert.ok(t.yaw > 0)
})

test('지면 아래로 내려가지 않고, 손을 떼면 감속한다', () => {
  const s = drone()
  for (let i = 0; i < 600; i++) stepDrone(s, { fwd: 0, side: 0, up: -1, turn: 0 }, 1 / 60)
  assert.equal(s.pos.y, MIN_ALT)
  for (let i = 0; i < 180; i++) stepDrone(s, { fwd: 1, side: 0, up: 0, turn: 0 }, 1 / 60)
  const v = s.vel.length()
  for (let i = 0; i < 120; i++) stepDrone(s, { fwd: 0, side: 0, up: 0, turn: 0 }, 1 / 60)
  assert.ok(s.vel.length() < v * 0.1)
})
