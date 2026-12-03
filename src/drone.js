import * as THREE from 'three'

export const MAX_SPEED = 500 / 3.6 // 500 km/h → m/s
const ACC = 60 // m/s², 약 3초면 최고 속도
const DRAG = 0.3 // 조작 중 공기저항
const BRAKE = 1.5 // 손을 떼면 감속
const YAW_RATE = 1.6 // rad/s
export const MIN_ALT = 3
const MAX_ALT = 3000

// 한 프레임 진행. input: fwd/side/up/turn 각각 -1~1. 앞쪽 = 로컬 -z (three 기본). ground: 발밑 지면 높이
export function stepDrone(s, { fwd, side, up, turn }, dt, ground = 0) {
  s.yaw += turn * YAW_RATE * dt
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw)
  const ax = (-sin * fwd + cos * side) * ACC
  const az = (-cos * fwd - sin * side) * ACC
  const k = Math.exp(-(fwd || side || up ? DRAG : BRAKE) * dt)
  s.vel.set((s.vel.x + ax * dt) * k, (s.vel.y + up * ACC * dt) * k, (s.vel.z + az * dt) * k)
  if (s.vel.length() > MAX_SPEED) s.vel.setLength(MAX_SPEED)
  s.pos.addScaledVector(s.vel, dt)
  if (s.pos.y < ground + MIN_ALT || s.pos.y > MAX_ALT) {
    s.pos.y = THREE.MathUtils.clamp(s.pos.y, ground + MIN_ALT, MAX_ALT)
    s.vel.y = 0
  }
  return s
}

// 쿼드콥터 모델(약 1.3m). rotors 는 매 프레임 돌린다.
export function createDroneMesh() {
  const group = new THREE.Group()
  group.rotation.order = 'YXZ'
  const dark = new THREE.MeshStandardMaterial({ color: '#2b2e33', roughness: 0.45, metalness: 0.4 })
  const blade = new THREE.MeshStandardMaterial({ color: '#d9dee3', roughness: 0.6 })
  group.add(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.16, 0.65), dark))
  const cam = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.1, metalness: 0.8 }))
  cam.position.set(0, -0.1, -0.3)
  group.add(cam)
  const rotors = []
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.05, 0.75), dark)
    arm.position.set(x * 0.25, 0.02, z * 0.25)
    arm.rotation.y = Math.atan2(x, z)
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.1, 12), dark)
    motor.position.set(x * 0.5, 0.06, z * 0.5)
    const rotor = new THREE.Group()
    rotor.position.set(x * 0.5, 0.12, z * 0.5)
    rotor.add(new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.01, 0.05), blade))
    rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.005, 24), new THREE.MeshBasicMaterial({ color: '#cfd6dd', transparent: true, opacity: 0.15, depthWrite: false })))
    group.add(arm, motor, rotor)
    rotors.push(rotor)
  }
  // 앞(빨강)/뒤(초록) 표시등
  for (const [z, color] of [[-0.33, '#ff3b30'], [0.33, '#34c759']]) {
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), new THREE.MeshBasicMaterial({ color }))
    led.position.set(0, 0, z)
    group.add(led)
  }
  group.traverse((o) => { o.castShadow = true })
  return { group, rotors }
}
