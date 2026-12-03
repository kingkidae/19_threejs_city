import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Sky } from 'three/addons/objects/Sky.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { TilesRenderer, WGS84_ELLIPSOID } from '3d-tiles-renderer/three'
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins'
import { BBOX, CENTER, FRAME, START } from './geo.js'
import { stepDrone, createDroneMesh } from './drone.js'
import { stepAvatar, createAvatarMesh } from './avatar.js'
import { collide } from './collide.js'
import { stepCar, createCarMesh, TOP } from './car.js'
import { ROAD_TOP } from './data.js'

// vworld 3D 지도의 "3차원 입체모형(LoD3)" — 텍스처 입힌 실사 건물, 3D Tiles(b3dm, Draco + KTX2). 키 없이 CORS 허용
// LoD4(TG9ENA)가 더 정밀하지만 범어동은 35%만 있어서, 97%를 덮는 LoD3 를 쓴다
const TILESET = 'https://cdn.vworld.kr/TDServer/services/map4/TG9EMw.json'
const D = Math.PI / 180
const DRONE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space', 'ShiftLeft', 'ShiftRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']

// 3D 타일 중 범어동 bbox 와 겹치는 것만 받는다 (나머지는 지형·항공사진이 없어 허공에 뜬다).
// 플러그인 객체는 타일셋 하나에만 붙일 수 있어 월드마다 새로 만든다(개발 중 핫리로드로 월드가 다시 생긴다)
const bboxMask = () => ({
  calculateTileViewError(tile, target) {
    const r = tile.boundingVolume?.region
    if (!r || !(r[2] < BBOX.west * D || r[0] > BBOX.east * D || r[3] < BBOX.south * D || r[1] > BBOX.north * D)) return false
    target.inView = false
    return true
  },
})

const disposeTree = (obj, keep) => obj.traverse((o) => {
  o.geometry?.dispose()
  for (const m of [].concat(o.material ?? [])) {
    if (keep.has(m)) continue
    m.map?.dispose()
    m.dispose()
  }
})

// three.js 장면 전체. React 는 데이터가 오면 set* / setLayer 로 넣기만 한다.
export function createWorld(el, { onHud, onPick, onTiles }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(devicePixelRatio)
  renderer.setSize(el.clientWidth, el.clientHeight)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.45
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  el.appendChild(renderer.domElement)
  const maxAniso = renderer.capabilities.getMaxAnisotropy()

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog('#c3cfdb', 3000, 14000)
  const camera = new THREE.PerspectiveCamera(45, el.clientWidth / el.clientHeight, 0.5, 30000)
  camera.position.set(START[0] + 450, 330, -START[1] + 550)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(START[0], 0, -START[1]) // 처음엔 범어네거리를 본다
  controls.maxPolarAngle = Math.PI / 2.05
  controls.enableDamping = true
  controls.minDistance = 15

  // 하늘 + 같은 하늘로 만든 환경맵(유리 반사)
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(55), THREE.MathUtils.degToRad(150))
  const sky = new Sky()
  sky.scale.setScalar(20000)
  Object.assign(sky.material.uniforms, { turbidity: { value: 4 }, rayleigh: { value: 2.5 }, mieCoefficient: { value: 0.005 }, mieDirectionalG: { value: 0.8 } })
  sky.material.uniforms.sunPosition.value.copy(sunDir)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envScene = new THREE.Scene()
  envScene.add(sky.clone())
  const env = pmrem.fromScene(envScene).texture
  scene.environment = env
  scene.add(sky)

  scene.add(new THREE.HemisphereLight('#dbe6f5', '#6b6455', 0.5))
  const sun = new THREE.DirectionalLight('#fff3e0', 2.6)
  sun.position.copy(sunDir).multiplyScalar(3000)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  Object.assign(sun.shadow.camera, { left: -1700, right: 1700, top: 1700, bottom: -1700, near: 100, far: 7000 })
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.6
  scene.add(sun)

  // 지형·지붕이 같이 쓰는 항공사진 재질 (지붕 UV = 항공사진 좌표)
  const aerialMat = new THREE.MeshStandardMaterial({ color: '#8a8f86', roughness: 0.95 })
  const outside = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#5f6658', roughness: 1 }))
  outside.position.y = -0.5
  scene.add(outside)

  // 이름 붙은 레이어: 같은 이름으로 다시 넣으면 이전 것을 치운다
  const layers = new Map()
  let mode = 'real3d'
  const applyMode = () => {
    tiles.group.visible = mode === 'real3d'
    if (layers.has('buildings')) layers.get('buildings').visible = mode === 'model'
  }
  const setLayer = (name, obj) => {
    const old = layers.get(name)
    if (old) {
      scene.remove(old)
      disposeTree(old, new Set([aerialMat]))
    }
    if (obj) {
      scene.add(obj)
      layers.set(name, obj)
    } else layers.delete(name)
    applyMode()
  }

  // ── 실사 3D 건물 (3D Tiles). ECEF → 로컬(동 x, 위 y, 남 z) 변환을 그룹 행렬로 건다
  const tiles = new TilesRenderer(TILESET)
  const ktx = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer)
  const draco = new DRACOLoader().setDecoderPath('/draco/')
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, ktxLoader: ktx }))
  tiles.registerPlugin(bboxMask())
  tiles.setCamera(camera)
  tiles.setResolutionFromRenderer(camera, renderer)
  let loaded = 0
  tiles.addEventListener('load-model', ({ scene: s }) => {
    // 사진에 이미 빛·그림자가 구워져 있는 unlit 재질: 톤매핑을 빼야 원래 밝기
    s.traverse((o) => { if (o.material) o.material.toneMapped = false })
    onTiles({ loaded: ++loaded })
  })
  tiles.addEventListener('load-error', ({ error, url }) => onTiles({ error: `${error?.message ?? error} (${url})` }))
  tiles.group.matrixAutoUpdate = false
  // ground: 로컬 y=0 의 해발고도(m). vworld 타일 높이는 지형(해발)과 같은 기준이라 그대로 빼되,
  // 지형(SRTM)이 도시에서 실제보다 높게 잡혀 건물 바닥이 땅에 묻힌다: bbox 9구역 실측 바닥-지형 중앙값 -2.3~-4.6m.
  // 떠 보이는 것보다 살짝 묻히는 게 덜 어색해 중앙값보다 조금 적게 올린다
  // shortcut: 전역 상수 보정이라 구역별 ±1.5m 차이는 남는다, 실제 DEM(지표면 고도)을 쓰게 되면 0 으로
  const TILE_LIFT = 3
  const placeTiles = (ground) => {
    const enu = WGS84_ELLIPSOID.getEastNorthUpFrame(CENTER[1] * D, CENTER[0] * D, ground - TILE_LIFT, new THREE.Matrix4())
    tiles.group.matrix.makeRotationX(-Math.PI / 2).multiply(enu.invert())
    tiles.group.matrixWorldNeedsUpdate = true
  }
  placeTiles(41) // 지형을 못 받아도 범어동 최저 해발 근처에 둔다
  scene.add(tiles.group)

  let heightAt = () => 0

  // ── 조종: 드론 · 아바타 · 자동차 (pilot = null | 'drone' | 'avatar' | 'car')
  const UP = THREE.Object3D.DEFAULT_UP
  const drone = createDroneMesh()
  const avatar = createAvatarMesh()
  const car = createCarMesh()
  drone.group.visible = avatar.group.visible = car.group.visible = false
  scene.add(drone.group, avatar.group, car.group, car.smoke)
  const state = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, onGround: true, stun: 0 }
  // r·h: 충돌 원기둥, probes: 앞뒤로 몇 m 에서 충돌을 볼지(긴 차체), bounce: 반발계수, cam: 3인칭 카메라 위치
  const BODY = {
    drone: { r: 0.8, h: 0.5, probes: [0], bounce: 0.5, cam: [0, 2.2, 6.5], look: 0.8 },
    avatar: { r: 0.35, h: 1.8, probes: [0], bounce: 0.5, cam: [0, 2.4, 5.5], look: 1.5 },
    car: { r: 1.0, h: 1.3, probes: [-1.3, 1.3], bounce: 0.35, cam: [0, 2.0, 6.6], look: 1.0 },
  }
  let camYaw = 0, steerSens = 1
  const prev = new THREE.Vector3()
  // 실사 3D 모드의 벽: GIS 건물 외곽은 실사 타일과 어긋나는 곳이 있어(철거·신축·누락) '안 보이는 벽'이 생긴다.
  // 그래서 이 모드에선 보이는 타일 메시에 이번 프레임 이동 방향으로 광선을 쏴서 부딪힌다. GIS 외곽은 모형 모드에서만 쓴다
  const NONE = new Map()
  const wallRay = new THREE.Raycaster()
  wallRay.firstHitOnly = true
  const nm = new THREE.Matrix3(), wn = new THREE.Vector3(), wd = new THREE.Vector3(), wo = new THREE.Vector3()
  const wallHit = (reach, y) => {
    const step = Math.hypot(state.pos.x - prev.x, state.pos.z - prev.z)
    if (step < 1e-4) return null
    let best = null
    for (const a of [0, 0.45, -0.45]) { // 정면 + 양쪽 모서리
      wd.set(state.pos.x - prev.x, 0, state.pos.z - prev.z).divideScalar(step).applyAxisAngle(UP, a)
      wallRay.set(wo.set(prev.x, y, prev.z), wd)
      wallRay.far = reach + step // 이전 위치에서 쏴서 빠른 속도로 벽을 뚫고 지나가지 않게
      const h = wallRay.intersectObject(tiles.group, true)[0]
      if (!h?.face) continue
      wn.copy(h.face.normal).applyMatrix3(nm.getNormalMatrix(h.object.matrixWorld)).normalize()
      if (Math.abs(wn.y) > 0.6) continue // 지붕·바닥처럼 누운 면은 벽이 아니다
      wn.setY(0).normalize()
      const cos = wn.dot(wd)
      if (cos > 0) wn.negate()
      const depth = (reach + step - h.distance) * Math.abs(cos) * Math.cos(a)
      if (depth > 0 && (!best || depth > best.depth)) best = { ne: wn.x, nn: -wn.z, depth, ve: 0, vn: 0 }
    }
    return best
  }
  const keys = new Set()
  let pilot = null
  let colliders = new Map()
  let traffic = null
  let shake = 0, hits = 0
  const setPilot = (kind) => {
    if (kind === pilot) return
    if (pilot) controls.target.copy(state.pos) // 지도 보기로 돌아가면 있던 곳을 본다
    pilot = kind
    keys.clear()
    drone.group.visible = kind === 'drone'
    avatar.group.visible = kind === 'avatar'
    car.group.visible = kind === 'car'
    controls.enabled = !kind
    camera.fov = 45
    camera.updateProjectionMatrix()
    if (kind) spawn(kind)
  }
  // 범어네거리에서 (다시) 시작한다: 선택할 때와 리스폰(R) 때
  const spawn = (kind) => {
    const g = heightAt(START[0], START[1])
    state.pos.set(START[0], kind === 'drone' ? g + 120 : g, -START[1])
    state.yaw = 0 // 북쪽(동대구로 방향)
    state.vel.set(0, 0, 0)
    state.stun = 0
    state.onGround = true
    Object.assign(state, { steer: 0, boost: 1, boosting: false, drifting: false, slip: 0 })
    // 자동차는 가장 가까운 도로 위, 도로 방향으로 세운다
    const road = kind === 'car' && traffic?.nearestRoad(state.pos.x, -state.pos.z)
    if (road) {
      state.pos.set(road.e, heightAt(road.e, road.n), -road.n)
      state.yaw = road.yaw
    }
    camYaw = state.yaw
    // 아바타가 건물 안에서 시작하면 가장 가까운 벽 밖으로 꺼낸다
    if (kind === 'avatar' || (kind === 'car' && !road)) for (let i = 0; i < 10; i++) {
      const c = collide([state.pos.x, -state.pos.z], BODY.avatar.r, state.pos.y, BODY.avatar.h, colliders)
      if (!c) break
      state.pos.x += c.ne * (c.depth + 0.2)
      state.pos.z -= c.nn * (c.depth + 0.2)
    }
    camera.position.copy(state.pos).add(new THREE.Vector3(...BODY[kind].cam).applyAxisAngle(UP, state.yaw))
  }
  const onKey = (down) => (ev) => {
    if (pilot && down && ev.code === 'KeyR' && !ev.repeat) return spawn(pilot)
    if (!pilot || !DRONE_KEYS.includes(ev.code)) return
    ev.preventDefault()
    if (down) keys.add(ev.code)
    else keys.delete(ev.code)
  }
  const onDown = onKey(true), onUp = onKey(false), onBlur = () => keys.clear()
  addEventListener('keydown', onDown)
  addEventListener('keyup', onUp)
  addEventListener('blur', onBlur)

  // ── 클릭한 지점(로컬 동·북 m)을 알린다. 드래그(회전)는 무시
  const ray = new THREE.Raycaster()
  let downAt = null
  const onPointerDown = (ev) => { downAt = [ev.clientX, ev.clientY] }
  const onPointerUp = (ev) => {
    if (pilot || !downAt || Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return
    const r = renderer.domElement.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera)
    const targets = [tiles.group, layers.get('buildings'), layers.get('ground')].filter((o) => o?.visible)
    const hit = ray.intersectObjects(targets, true)[0]
    onPick(hit ? [hit.point.x, -hit.point.z] : null)
  }
  renderer.domElement.addEventListener('pointerdown', onPointerDown)
  renderer.domElement.addEventListener('pointerup', onPointerUp)

  const onResize = () => {
    camera.aspect = el.clientWidth / el.clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(el.clientWidth, el.clientHeight)
    tiles.setResolutionFromRenderer(camera, renderer)
  }
  addEventListener('resize', onResize)

  const chase = new THREE.Vector3(), look = new THREE.Vector3()
  const k = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0)
  const tilt = (v) => -0.35 * THREE.MathUtils.clamp(v / 40, -1, 1)
  const jit = () => (Math.random() - 0.5) * shake
  let last = performance.now(), hudAt = 0
  renderer.setAnimationLoop((t) => {
    const dt = Math.min((t - last) / 1000, 0.05)
    last = t
    if (pilot) {
      const ground = heightAt(state.pos.x, -state.pos.z)
      const input = { fwd: k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown'), side: k('KeyD') - k('KeyA'), turn: k('KeyQ', 'ArrowLeft') - k('KeyE', 'ArrowRight') }
      const shift = !!k('ShiftLeft', 'ShiftRight'), space = !!k('Space')
      prev.copy(state.pos)
      if (pilot === 'drone') stepDrone(state, { ...input, up: space - shift }, dt, ground)
      else if (pilot === 'avatar') stepAvatar(state, { ...input, run: shift, jump: space }, dt, ground)
      else stepCar(state, { throttle: k('KeyW', 'ArrowUp'), brake: k('KeyS', 'ArrowDown'), steer: k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft'), handbrake: space, boost: shift, sens: steerSens }, dt, ground)
      // 충돌: 겹친 만큼 밀어내고, 다가가던 속도를 반대로 튕겨낸다(상대속도 기준이라 달려오는 차에 치여도 튕긴다)
      const body = BODY[pilot]
      const others = traffic?.circles() ?? []
      const real = mode === 'real3d'
      let hit = real ? wallHit(body.r + Math.max(...body.probes.map(Math.abs)), state.pos.y + Math.min(body.h * 0.6, 1)) : null
      for (const o of body.probes) {
        const pe = state.pos.x - Math.sin(state.yaw) * o, pn = -(state.pos.z - Math.cos(state.yaw) * o)
        const h = collide([pe, pn], body.r, state.pos.y, body.h, real ? NONE : colliders, others)
        if (h && (!hit || h.depth > hit.depth)) hit = h
      }
      if (hit) {
        const nx = hit.ne, nz = -hit.nn // 로컬 북 → 월드 -z
        state.pos.x += nx * hit.depth
        state.pos.z += nz * hit.depth
        const rel = (state.vel.x - hit.ve) * nx + (state.vel.z + hit.vn) * nz // < 0 이면 서로 다가가는 중
        if (rel < 0) {
          const out = -rel * (1 + body.bounce) + 2.5 // 반발 + 최소 튕김
          state.vel.x += nx * out
          state.vel.z += nz * out
          if (pilot === 'avatar') {
            state.vel.y = Math.max(state.vel.y, 2.2)
            state.onGround = false
            state.stun = 0.45
          }
          shake = Math.min(1, 0.4 - rel / 10)
          hits++
        }
      }
      shake *= Math.exp(-4 * dt)
      const sin = Math.sin(state.yaw), cos = Math.cos(state.yaw)
      if (pilot === 'drone') {
        // 진행 방향으로 기체를 기울이고, 부딪히면 흔들린다
        drone.group.position.copy(state.pos)
        drone.group.rotation.set(tilt(-(state.vel.x * sin + state.vel.z * cos)) + jit(), state.yaw, tilt(state.vel.x * cos - state.vel.z * sin) + jit())
        drone.rotors.forEach((r, i) => (r.rotation.y += (i % 2 ? 1 : -1) * 70 * dt))
      } else if (pilot === 'avatar') {
        avatar.group.position.copy(state.pos)
        avatar.group.rotation.set(jit() * 0.8, state.yaw, jit() * 0.8)
        avatar.pose(state)
      } else {
        // 차체: 옆미끄럼 쪽으로 살짝 기울고(롤), 부딪히면 흔들린다
        const roll = THREE.MathUtils.clamp((state.vel.x * cos - state.vel.z * sin) * 0.012, -0.08, 0.08)
        car.group.position.copy(state.pos).setY(state.pos.y + ROAD_TOP) // 도로 면 위
        car.group.rotation.set(jit() * 0.3, state.yaw, roll + jit() * 0.3)
        car.pose(state, dt)
        // 속도·부스터에 따라 시야각을 넓혀 속도감을 준다
        const fov = 45 + Math.min(1, state.vel.length() / TOP) * 14 + (state.boosting ? 8 : 0)
        camera.fov += (fov - camera.fov) * (1 - Math.exp(-4 * dt))
        camera.updateProjectionMatrix()
      }
      // 뒤에서 따라가는 3인칭 카메라 + 충돌 흔들림. 자동차는 카메라가 차 방향을 늦게 따라가 드리프트하는 옆모습이 보인다
      let dy = state.yaw - camYaw
      dy = Math.atan2(Math.sin(dy), Math.cos(dy))
      camYaw = pilot === 'car' ? camYaw + dy * (1 - Math.exp(-3.5 * dt)) : state.yaw
      chase.set(...body.cam).applyAxisAngle(UP, camYaw).add(state.pos)
      camera.position.lerp(chase, 1 - Math.exp(-10 * dt))
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, -camera.position.z) + 1.5)
      camera.lookAt(look.copy(state.pos).setY(state.pos.y + body.look))
      camera.position.add(look.set(jit(), jit(), jit()).multiplyScalar(0.6))
      if (t - hudAt > 100) { // 상태 갱신은 초당 10번이면 충분 (React 리렌더 비용)
        hudAt = t
        const speed = (pilot === 'drone' ? state.vel.length() : Math.hypot(state.vel.x, state.vel.z)) * 3.6
        onHud({ speed, alt: state.pos.y - ground, hits, bump: shake > 0.15, boost: state.boost, boosting: state.boosting, drift: state.drifting })
      }
    } else {
      // 회전 중심은 지면 위, 카메라는 지면 아래로 못 들어가게
      controls.target.y = heightAt(controls.target.x, -controls.target.z)
      controls.update()
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, -camera.position.z) + 2)
    }
    // 차량은 길 위의 아바타(또는 낮게 뜬 드론) 앞에서 멈춘다
    const low = pilot === 'avatar' || pilot === 'car' || (pilot === 'drone' && state.pos.y - heightAt(state.pos.x, -state.pos.z) < 3)
    traffic?.update(dt, t / 1000, low ? [{ e: state.pos.x, n: -state.pos.z }] : [])
    if (tiles.group.visible) {
      camera.updateMatrixWorld()
      tiles.update()
    }
    renderer.render(scene, camera)
  })

  return {
    aerialMat,
    maxAniso,
    setLayer,
    setPilot,
    setTraffic(t) {
      setLayer('traffic', t?.group ?? null)
      traffic = t
    },
    setColliders: (grid) => { colliders = grid },
    setSteerSens: (v) => { steerSens = v },
    respawn: () => { if (pilot) spawn(pilot) },
    setMode: (m) => { mode = m; applyMode() },
    setAerial(canvas) {
      const tex = new THREE.CanvasTexture(canvas)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = maxAniso
      aerialMat.map?.dispose()
      aerialMat.map = tex
      aerialMat.color.set('#ffffff')
      aerialMat.needsUpdate = true
    },
    // terrain: loadTerrain() 결과 또는 null(실패 → 평지). sampler: 로컬 좌표 → 높이
    setTerrain(terrain, sampler) {
      heightAt = sampler
      if (terrain) placeTiles(terrain.min)
      const [w0, s0, W, H] = FRAME
      const g = new THREE.PlaneGeometry(W, H, Math.round(W / 10), Math.round(H / 10)).rotateX(-Math.PI / 2).translate(w0 + W / 2, 0, -(s0 + H / 2))
      const p = g.attributes.position
      for (let i = 0; i < p.count; i++) p.setY(i, heightAt(p.getX(i), -p.getZ(i)))
      g.computeVertexNormals()
      const ground = new THREE.Mesh(g, aerialMat)
      ground.receiveShadow = true
      setLayer('ground', ground)
    },
    dispose() {
      removeEventListener('resize', onResize)
      removeEventListener('keydown', onDown)
      removeEventListener('keyup', onUp)
      removeEventListener('blur', onBlur)
      renderer.domElement.removeEventListener('pointerdown', onPointerDown)
      renderer.domElement.removeEventListener('pointerup', onPointerUp)
      renderer.setAnimationLoop(null)
      controls.dispose()
      tiles.dispose()
      draco.dispose()
      ktx.dispose()
      disposeTree(scene, new Set())
      env.dispose()
      pmrem.dispose()
      renderer.dispose()
      el.removeChild(renderer.domElement)
    },
  }
}
