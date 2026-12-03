import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { stepCar, TOP, BOOST_TOP } from './car.js'

const car = () => ({ pos: new Vector3(), vel: new Vector3(), yaw: 0 })
const run = (s, input, sec) => { for (let i = 0; i < sec * 60; i++) stepCar(s, { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false, ...input }, 1 / 60) }

test('0→100km/h 약 3.5초, 최고속도 320km/h, 부스터는 380km/h 까지', () => {
  const s = car()
  let t = 0
  while (s.vel.length() < 100 / 3.6) { stepCar(s, { throttle: 1, brake: 0, steer: 0, handbrake: false, boost: false }, 1 / 60); t += 1 / 60 }
  assert.ok(t > 3 && t < 4.5, `0-100 ${t.toFixed(2)}초`)
  assert.ok(s.vel.z < 0) // 앞 = -z
  run(s, { throttle: 1 }, 120)
  assert.ok(s.vel.length() <= TOP + 0.5 && s.vel.length() > TOP * 0.95)
  s.boost = 1
  run(s, { throttle: 1, boost: true }, 3)
  assert.ok(s.vel.length() > TOP && s.vel.length() <= BOOST_TOP)
  assert.ok(s.boost < 0.5) // 게이지 소모
})

test('브레이크로 멈추고 후진한다', () => {
  const s = car()
  run(s, { throttle: 1 }, 3)
  run(s, { brake: 1 }, 3)
  assert.ok(s.vel.z > 0) // 멈춘 뒤 뒤로(+z)
})

test('일반 코너링은 미끄러지지 않고, 핸드브레이크를 당기면 드리프트한다', () => {
  const s = car()
  run(s, { throttle: 1 }, 3)
  run(s, { throttle: 0.5, steer: 1 }, 1)
  assert.ok(!s.drifting && s.slip < 2 && s.yaw < 0) // 오른쪽(D) = 시계방향(yaw 감소)
  run(s, { throttle: 0.5, steer: 1, handbrake: true }, 0.6)
  assert.ok(s.drifting, `옆미끄럼 ${s.slip}`)
})

test('회전 감도를 올리면 같은 조작에 더 많이 돈다', () => {
  const turn = (sens) => {
    const s = car()
    run(s, { throttle: 1 }, 2)
    for (let i = 0; i < 60; i++) stepCar(s, { throttle: 0.5, brake: 0, steer: 1, handbrake: false, boost: false, sens }, 1 / 60)
    return -s.yaw
  }
  assert.ok(turn(1.8) > turn(1) * 1.4 && turn(1) > turn(0.4) * 1.4)
})
