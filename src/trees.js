import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'

const SPACING = 5 // m, 숲에서 나무 간격
const MAX_TREES = 60000

// 식생 판별: 초록 비율이 높고 너무 밝지 않은 픽셀(밝은 잔디·인조잔디 제외)
export const isTree = (r, g, b) => g > r && g > b && g / (r + g + b + 1) > 0.37 && r + g + b > 50 && r + g + b < 360

const CROWN = 3 // m, 차도에서 띄울 수관 여유

// 항공사진(aerial 캔버스 = bbox) 에서 나무 위치를 뽑는다. footprints: 로컬 좌표 링 배열(건물 위에는 심지 않음)
// roads: { rings: 실폭도로 링[], lines: [{ pts, width }] OSM 차도 } — 차도와 겹치는 나무도 심지 않는다
export function placeTrees(aerial, footprints, [w0, s0, W, H], heightAt, roads = { rings: [], lines: [] }) {
  const cw = Math.round(W / 2), ch = Math.round(H / 2) // 2m/px 로 축소해서 판별
  const c = document.createElement('canvas')
  c.width = cw
  c.height = ch
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(aerial, 0, 0, cw, ch)
  const img = ctx.getImageData(0, 0, cw, ch).data
  // 건물 마스크: 같은 캔버스에 건물 외곽(+여유 2px)을 칠한다
  ctx.fillStyle = ctx.strokeStyle = '#f00'
  ctx.clearRect(0, 0, cw, ch)
  ctx.lineWidth = 2
  ctx.beginPath()
  for (const ring of footprints) ring.forEach(([e, n], i) => ctx[i ? 'lineTo' : 'moveTo'](((e - w0) / W) * cw, (1 - (n - s0) / H) * ch))
  ctx.fill('evenodd')
  ctx.stroke()
  // 차도: 실폭 폴리곤은 채우고 테두리를 수관 여유만큼, OSM 중심선은 차로폭 + 양쪽 여유로 긋는다 (1px = 2m)
  const at = ([e, n]) => [((e - w0) / W) * cw, (1 - (n - s0) / H) * ch]
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.beginPath()
  for (const ring of roads.rings) ring.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...at(p)))
  ctx.fill('nonzero')
  ctx.lineWidth = CROWN
  ctx.stroke()
  for (const { pts, width } of roads.lines) {
    ctx.beginPath()
    pts.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...at(p)))
    ctx.lineWidth = (width + CROWN * 2) / 2
    ctx.stroke()
  }
  const mask = ctx.getImageData(0, 0, cw, ch).data

  const out = []
  let seed = 1
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let n = s0; n < s0 + H; n += SPACING) {
    for (let e = w0; e < w0 + W; e += SPACING) {
      const te = e + rnd() * SPACING, tn = n + rnd() * SPACING
      const px = Math.floor(((te - w0) / W) * cw), py = Math.floor((1 - (tn - s0) / H) * ch)
      if (px < 0 || py < 0 || px >= cw || py >= ch) continue
      const i = (py * cw + px) * 4
      const [r, g, b] = [img[i], img[i + 1], img[i + 2]]
      if (!isTree(r, g, b) || mask[i] > 0) continue
      const dark = 1 - (r + g + b) / 360 // 어두운 숲일수록 키 큰 침엽수가 많다
      out.push({ e: te, n: tn, y: heightAt(te, tn), h: 6 + rnd() * 6 + dark * 6, conifer: rnd() < 0.25 + dark * 0.4, color: [r, g, b] })
    }
  }
  // 상한을 넘으면 전체에서 고르게 솎는다 (앞에서부터 자르면 북쪽에 나무가 없어진다)
  const keep = MAX_TREES / out.length
  return keep >= 1 ? out : out.filter(() => rnd() < keep)
}

// uv 는 쓰지 않으니 지워서 속성 구성을 맞추고(merge 조건) 비인덱스로 만든다
const flat = (g) => {
  g.deleteAttribute('uv')
  return g.index ? g.toNonIndexed() : g
}

// 높이 1 기준 나무 한 그루. 줄기는 갈색, 잎은 밝기가 얼룩덜룩한 흰색(인스턴스 색 = 항공사진 색이 곱해짐)
function treeGeometry(conifer) {
  let seed = conifer ? 7 : 3
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const paint = (g, rgb, jitter = 0) => {
    const c = new Float32Array(g.attributes.position.count * 3)
    for (let i = 0; i < c.length; i += 3) {
      const k = 1 - jitter + rnd() * jitter * 1.4 // 잎 덩어리마다 밝기 차이 → 질감
      c.set(rgb.map((v) => v * k), i)
    }
    return g.setAttribute('color', new THREE.BufferAttribute(c, 3))
  }
  const trunk = paint(flat(new THREE.CylinderGeometry(0.025, 0.04, 0.4, 5).translate(0, 0.2, 0)), [0.35, 0.3, 0.25])
  let crown
  if (conifer) {
    crown = mergeGeometries([
      new THREE.ConeGeometry(0.22, 0.45, 8).translate(0, 0.45, 0),
      new THREE.ConeGeometry(0.17, 0.4, 8).translate(0, 0.65, 0),
      new THREE.ConeGeometry(0.11, 0.3, 8).translate(0, 0.85, 0),
    ].map(flat))
  } else {
    // 울퉁불퉁한 활엽수 수관. 꼭짓점을 합친 뒤 변형·노멀 계산 → 매끈한 음영
    crown = new THREE.IcosahedronGeometry(0.3, 1)
    crown.deleteAttribute('uv')
    crown.deleteAttribute('normal')
    crown = mergeVertices(crown)
    const p = crown.attributes.position
    for (let i = 0; i < p.count; i++) {
      const k = 1 + 0.18 * Math.sin(p.getX(i) * 23 + p.getY(i) * 17) * Math.cos(p.getZ(i) * 19)
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.85, p.getZ(i) * k)
    }
    crown.translate(0, 0.66, 0)
    crown.computeVertexNormals()
    crown = paint(crown, [1, 1, 1], 0.3).toNonIndexed()
  }
  if (conifer) crown = paint(crown, [1, 1, 1], 0.3)
  return mergeGeometries([trunk, crown])
}

export function createTrees(trees) {
  const meshes = []
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3()
  const col = new THREE.Color()
  for (const conifer of [false, true]) {
    const list = trees.filter((t) => t.conifer === conifer)
    if (!list.length) continue
    const mesh = new THREE.InstancedMesh(treeGeometry(conifer), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), list.length)
    list.forEach((t, i) => {
      const w = t.h * (conifer ? 0.75 : 0.9 + (i % 7) * 0.05)
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, i * 2.39996)
      m.compose(p.set(t.e, t.y - 0.3, -t.n), q, s.set(w, t.h, w))
      mesh.setMatrixAt(i, m)
      // 사진 속 수관 색: 그늘로 어둡고 항공사진 특유의 푸른 기가 있어 밝히고 녹색 쪽으로 보정
      const [r, g, b] = t.color
      mesh.setColorAt(i, col.setRGB(Math.min(1, (r / 255) * 1.2), Math.min(1, (g / 255) * 1.35), Math.min(1, (b / 255) * 0.8), THREE.SRGBColorSpace))
    })
    // 그림자 투사는 끈다: 항공사진에 나무 그림자가 이미 찍혀 있고, 6만 그루 그림자 패스는 FPS 를 절반으로 깎는다
    mesh.receiveShadow = true
    meshes.push(mesh)
  }
  return meshes
}
