import * as THREE from 'three'

// 포르토피노급 GT 의 대략적 성능: 0→100km/h 약 3.5초, 최고 320km/h. 부스터를 쓰면 380km/h 까지
const KMH = 1 / 3.6
export const TOP = 320 * KMH
export const BOOST_TOP = 380 * KMH
const ENGINE = 8.5 // m/s²
const BRAKE = 14
const REVERSE = 5, REVERSE_TOP = 30 * KMH
const WHEELBASE = 2.67
const GRIP = 22 // 옆미끄럼을 잡는 힘(1/s). 클수록 레일 위처럼 달린다
const DRIFT_GRIP = 1.2 // 핸드브레이크: 뒷바퀴 접지가 풀려 미끄러진다
const BOOST_DRAIN = 0.25, BOOST_FILL = 0.08 // 초당 게이지 소모/충전

// 한 프레임. input: throttle/brake 0~1, steer -1(좌)~1(우), handbrake/boost bool, sens 회전 감도 배율(기본 1). 앞 = 로컬 -z
// 방향 yaw 기준 [앞 속도, 오른쪽 속도] ↔ 월드 속도
const split = (v, yaw) => [-v.x * Math.sin(yaw) - v.z * Math.cos(yaw), v.x * Math.cos(yaw) - v.z * Math.sin(yaw)]
const join = (v, yaw, vF, vR) => v.set(-Math.sin(yaw) * vF + Math.cos(yaw) * vR, 0, -Math.cos(yaw) * vF - Math.sin(yaw) * vR)

export function stepCar(s, { throttle, brake, steer, handbrake, boost, sens = 1 }, dt, ground = 0) {
  let [vF, vR] = split(s.vel, s.yaw)

  // 부스터: 게이지가 있고 앞으로 가속 중일 때만
  s.boost ??= 1
  s.boosting = boost && s.boost > 0 && throttle > 0 && vF > -1
  s.boost = Math.min(1, Math.max(0, s.boost + (s.boosting ? -BOOST_DRAIN : BOOST_FILL) * dt))
  const top = s.boosting ? BOOST_TOP : TOP

  // 세로 방향: 엔진·공기저항(최고속도에서 엔진과 같아지게)·브레이크·후진
  const power = ENGINE * (s.boosting ? 1.9 : 1)
  let a = power * (throttle - Math.sign(vF) * (vF / top) ** 2) - Math.sign(vF) * 0.3
  if (brake) a = vF > 0.5 ? -BRAKE * brake : vF > -REVERSE_TOP ? -REVERSE * brake : 0
  if (handbrake) a -= Math.sign(vF) * 3
  vF += a * dt
  if (!throttle && !brake && Math.abs(vF) < 0.3) vF = 0

  // 조향: 빠를수록 덜 꺾인다. 앞바퀴 각도는 부드럽게 따라간다
  const maxSteer = Math.min(0.75, (0.6 * sens) / (1 + Math.abs(vF) / 18))
  s.steer = (s.steer ?? 0) + (steer * maxSteer - (s.steer ?? 0)) * (1 - Math.exp(-8 * dt))
  // 자전거 모델 요레이트. 드리프트 중엔 꼬리가 더 돈다(오버스티어)
  const yawRate = (-(vF / WHEELBASE) * Math.tan(s.steer)) * (handbrake ? 1.35 : 1)
  join(s.vel, s.yaw, vF, vR)
  s.yaw += yawRate * dt

  // 차체가 돌아도 속도(관성)는 그대로 → 새 방향 기준으로 옆미끄럼이 생긴다. 접지력이 그걸 줄인다.
  // 핸드브레이크면 접지가 풀려 차체가 돌면서 미끄러진다(드리프트)
  ;[vF, vR] = split(s.vel, s.yaw)
  vR *= Math.exp(-(handbrake ? DRIFT_GRIP : GRIP) * dt)
  join(s.vel, s.yaw, vF, vR)
  s.pos.addScaledVector(s.vel, dt)
  s.pos.y = ground
  s.slip = Math.abs(vR) // 옆미끄럼 속도 m/s
  s.drifting = s.slip > 3 && s.vel.length() > 5
  s.wheelSpin = (s.wheelSpin ?? 0) + (vF / 0.34) * dt
  return s
}

// ── 모양: 롱노즈 2+2 GT 쿠페(포르토피노 비율). 로고·엠블럼은 없음
export function createCarMesh() {
  const group = new THREE.Group()
  group.rotation.order = 'YXZ'
  const paint = new THREE.MeshPhysicalMaterial({ color: '#9e0b1f', roughness: 0.4, metalness: 0.15, clearcoat: 0.6, clearcoatRoughness: 0.1, envMapIntensity: 0.3 }) // 하늘 환경맵 반사가 강하면 빨강이 분홍으로 바랜다
  const glass = new THREE.MeshPhysicalMaterial({ color: '#0b0f14', roughness: 0.05, metalness: 0.9 })
  const black = new THREE.MeshStandardMaterial({ color: '#111', roughness: 0.6 })
  const chrome = new THREE.MeshStandardMaterial({ color: '#cfd3d6', roughness: 0.2, metalness: 1 })
  const lamp = new THREE.MeshBasicMaterial({ color: '#fff6e0' })
  const tail = new THREE.MeshBasicMaterial({ color: '#ff2a1a' })

  // 옆모습 단면(z: 앞이 -, y: 위)을 차폭만큼 뽑아내고 모서리를 둥글게
  const side = (pts, width, bevel) => {
    const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)))
    const g = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 8 })
    g.translate(0, 0, -(width - bevel * 2) / 2)
    g.rotateY(Math.PI / 2) // 단면의 x(=차 길이) → 월드 z
    return g
  }
  // 차체: 낮은 앞코, 긴 보닛, 높은 허리선, 짧은 꽁무니
  const body = side([[-2.29, 0.32], [-2.3, 0.55], [-2.15, 0.68], [-0.9, 0.84], [-0.35, 0.9], [1.6, 0.98], [2.2, 0.95], [2.29, 0.75], [2.27, 0.35], [1.8, 0.28], [-1.9, 0.28]], 1.94, 0.12)
  const cabin = side([[-0.55, 0.9], [0.05, 1.27], [0.75, 1.3], [1.55, 1.08], [1.95, 0.97], [-0.55, 0.9]], 1.52, 0.1)
  group.add(new THREE.Mesh(body, paint), new THREE.Mesh(cabin, glass))
  // 지붕(하드톱)은 차체색, 유리 위에 살짝
  const roof = new THREE.Mesh(side([[0.1, 1.27], [0.75, 1.31], [1.3, 1.17], [0.1, 1.27]], 1.3, 0.05), paint)
  roof.position.y = 0.01
  group.add(roof)
  // 앞 그릴, 헤드램프(가늘게 뒤로 쓸린 모양), 둥근 미등 4개, 머플러 4개
  const grille = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.16, 0.05), black)
  grille.position.set(0, 0.42, -2.32)
  group.add(grille)
  for (const x of [-0.72, 0.72]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.07, 0.3), lamp)
    hl.position.set(x, 0.66, -2.12)
    hl.rotation.set(-0.25, x > 0 ? -0.35 : 0.35, 0)
    group.add(hl)
    for (const dx of [-0.13, 0.13]) {
      const tl = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.04, 16).rotateX(Math.PI / 2), tail)
      tl.position.set(x + dx * Math.sign(x), 0.82, 2.3)
      group.add(tl)
    }
  }
  const exhausts = []
  for (const x of [-0.62, -0.46, 0.46, 0.62]) {
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.12, 12).rotateX(Math.PI / 2), chrome)
    ex.position.set(x, 0.33, 2.3)
    group.add(ex)
    exhausts.push(ex.position)
  }
  // 바퀴: 타이어 + 5스포크 느낌의 휠. 앞바퀴는 조향축(pivot)에 단다
  const wheels = []
  const tire = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 24).rotateZ(Math.PI / 2)
  const rim = new THREE.CylinderGeometry(0.24, 0.24, 0.27, 5).rotateZ(Math.PI / 2)
  for (const [x, z] of [[-0.84, -1.36], [0.84, -1.36], [-0.84, 1.31], [0.84, 1.31]]) {
    const pivot = new THREE.Group()
    pivot.position.set(x, 0.34, z)
    const spin = new THREE.Group()
    spin.add(new THREE.Mesh(tire, black), new THREE.Mesh(rim, chrome))
    pivot.add(spin)
    group.add(pivot)
    wheels.push({ pivot, spin, front: z < 0 })
  }
  // 부스터 불꽃
  const flameMat = new THREE.MeshBasicMaterial({ color: '#4fb3ff', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })
  const flames = exhausts.map((p) => {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.7, 10).rotateX(Math.PI / 2).translate(0, 0, 0.35), flameMat)
    f.position.copy(p).setZ(2.36)
    f.visible = false
    group.add(f)
    return f
  })
  group.traverse((o) => { if (o.isMesh && o.material !== flameMat) o.castShadow = true })

  // 드리프트 연기: 뒷바퀴에서 나오는 입자 풀
  const smokeMat = new THREE.MeshBasicMaterial({ color: '#d8d8d8', transparent: true, opacity: 0.35, depthWrite: false })
  const puffs = Array.from({ length: 60 }, () => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 8, 6), smokeMat.clone())
    m.visible = false
    m.userData.life = 0
    return m
  })
  const smoke = new THREE.Group()
  smoke.add(...puffs)
  let next = 0
  const tmp = new THREE.Vector3()

  return {
    group,
    smoke, // 월드 좌표에 남아야 하므로 장면에 따로 넣는다
    pose(s, dt) {
      for (const w of wheels) {
        w.spin.rotation.x = -(s.wheelSpin ?? 0)
        if (w.front) w.pivot.rotation.y = -(s.steer ?? 0)
      }
      for (const f of flames) {
        f.visible = !!s.boosting
        f.scale.set(1, 1, 0.7 + Math.random() * 0.6)
      }
      if (s.drifting) for (const x of [-0.84, 0.84]) {
        const p = puffs[next++ % puffs.length]
        p.position.copy(group.localToWorld(tmp.set(x, 0.3, 1.4)))
        p.userData.life = 1
        p.visible = true
      }
      for (const p of puffs) {
        if (!p.visible) continue
        p.userData.life -= dt * 0.9
        p.position.y += dt * 0.8
        p.scale.setScalar(1 + (1 - p.userData.life) * 2.5)
        p.material.opacity = 0.35 * Math.max(0, p.userData.life)
        if (p.userData.life <= 0) p.visible = false
      }
    },
  }
}
