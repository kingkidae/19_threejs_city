import * as THREE from 'three'

export const WALK = 1.6 // m/s
export const RUN = 6
const G = 9.8
const JUMP = 4.6 // m/s → 약 1.1m 높이

// 한 프레임. input: fwd/side/turn -1~1, run/jump bool. 앞 = 로컬 -z. 충돌 직후(stun)에는 조작이 안 먹고 튕겨나간다
export function stepAvatar(s, { fwd, side, turn, run, jump }, dt, ground = 0) {
  s.yaw += turn * 2.4 * dt
  const stunned = s.stun > 0
  if (stunned) s.stun -= dt
  const sp = stunned ? 0 : run ? RUN : WALK
  const len = Math.hypot(fwd, side) || 1 // 대각선이 더 빠르지 않게
  const sin = Math.sin(s.yaw), cos = Math.cos(s.yaw)
  const tx = ((-sin * fwd + cos * side) / len) * sp
  const tz = ((-cos * fwd - sin * side) / len) * sp
  // 땅에서는 금방 원하는 속도로, 공중·튕겨날 때는 관성이 크다
  const k = 1 - Math.exp(-(s.onGround && !stunned ? 10 : 1.5) * dt)
  s.vel.x += (tx - s.vel.x) * k
  s.vel.z += (tz - s.vel.z) * k
  if (jump && s.onGround && !stunned) s.vel.y = JUMP
  s.vel.y -= G * dt
  s.pos.addScaledVector(s.vel, dt)
  s.onGround = s.pos.y <= ground
  if (s.onGround) {
    s.pos.y = ground
    s.vel.y = Math.max(0, s.vel.y)
  }
  // 걷기 애니메이션 위상
  s.phase = (s.phase ?? 0) + Math.hypot(s.vel.x, s.vel.z) * dt * 3.2
  return s
}

// 사람 모양(키 약 1.75m). 다리·팔은 엉덩이·어깨 기준으로 흔든다
export function createAvatarMesh() {
  const group = new THREE.Group()
  const mat = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.8 })
  const shirt = mat('#2a6fdb'), pants = mat('#2d2f36'), skin = mat('#f0c8a0'), hair = mat('#1c1a18'), shoe = mat('#e8e8e8')
  const add = (geo, m, x, y, z, parent = group) => {
    const o = new THREE.Mesh(geo, m)
    o.position.set(x, y, z)
    parent.add(o)
    return o
  }
  add(new THREE.CapsuleGeometry(0.19, 0.42, 4, 10), shirt, 0, 1.18, 0)
  add(new THREE.SphereGeometry(0.13, 16, 12), skin, 0, 1.62, 0)
  add(new THREE.SphereGeometry(0.135, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), hair, 0, 1.64, 0.01)
  add(new THREE.BoxGeometry(0.08, 0.03, 0.03), hair, 0, 1.6, -0.125) // 코: 앞(-z) 표시
  const limb = (x, y, w, l, m, foot) => {
    const pivot = new THREE.Group()
    pivot.position.set(x, y, 0)
    group.add(pivot)
    add(new THREE.BoxGeometry(w, l, w), m, 0, -l / 2, 0, pivot)
    if (foot) add(new THREE.BoxGeometry(w + 0.02, 0.07, 0.26), shoe, 0, -l, -0.05, pivot)
    return pivot
  }
  const legs = [limb(-0.1, 0.85, 0.14, 0.8, pants, true), limb(0.1, 0.85, 0.14, 0.8, pants, true)]
  const arms = [limb(-0.26, 1.42, 0.09, 0.62, shirt), limb(0.26, 1.42, 0.09, 0.62, shirt)]
  group.traverse((o) => { o.castShadow = true })
  group.rotation.order = 'YXZ'
  return {
    group,
    pose(s) {
      const swing = Math.sin(s.phase) * Math.min(1, Math.hypot(s.vel.x, s.vel.z) / 2) * 0.7
      const air = s.onGround ? 0 : 0.5
      legs[0].rotation.x = swing + air
      legs[1].rotation.x = -swing - air * 0.3
      arms[0].rotation.x = -swing
      arms[1].rotation.x = swing
    },
  }
}
