import { BBOX, mercTiles, splitTile, wmtsTiles, toGround } from './geo.js'

// ── 건물: 국토교통부 GIS건물통합정보 (data.go.kr 15123970 → vworld WFS getBldgisSpceWFS, 레이어 dt_d010)
async function fetchTile(tile, depth = 0) {
  const q = new URLSearchParams({
    typename: 'dt_d010',
    bbox: `${tile.join(',')},EPSG:3857`,
    srsName: 'EPSG:3857',
    maxFeatures: '1000',
    resultType: 'results',
    output: 'application/json',
  })
  const res = await fetch(`/vworld/ned/wfs/getBldgisSpceWFS?${q}`)
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { throw new Error(`vworld 응답 오류: ${text.slice(0, 300)}`) }
  if (!Array.isArray(json.features)) throw new Error(`vworld 응답 오류: ${text.slice(0, 300)}`)
  // 1000건이면 잘렸을 수 있으니 4분할해서 다시 받는다
  if (json.features.length >= 1000 && depth < 4) {
    return (await Promise.all(splitTile(tile).map((t) => fetchTile(t, depth + 1)))).flat()
  }
  return json.features
}

export async function fetchBuildings() {
  const all = (await Promise.all(mercTiles(1000).map((t) => fetchTile(t)))).flat()
  // 타일 경계에 걸친 건물은 중복으로 오므로 제거
  const seen = new Map()
  for (const f of all) seen.set(f.id ?? f.properties?.gis_idntfc_no ?? JSON.stringify(f.geometry.coordinates).slice(0, 80), f)
  const list = [...seen.values()]
  if (list[0]) console.info('[GIS건물통합정보] 속성 예시', list[0].properties)
  return list
}

const pick = (props, keys) => {
  const lower = Object.fromEntries(Object.entries(props ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  for (const k of keys) {
    const n = Number(lower[k])
    if (n > 0) return n
  }
  return 0
}

// 실제 높이(hg)·지상층수(ground_floor_co). GIS 에 없으면 건축물대장 표제부(heit, grndFlrCnt)로 채운다.
// 하나만 있으면 층고 3.3m 로 나머지를 추정한다. (A16=높이, A26=지상층수 는 SHP 기준 필드명)
export function buildingDims(props, title) {
  const hg = pick(props, ['hg', 'buld_hg', 'bld_hg', 'height', 'a16']) || Number(title?.heit) || 0
  const fl = pick(props, ['ground_floor_co', 'grnd_flr', 'grnd_flr_co', 'gro_flo_co', 'a26']) || Number(title?.grndFlrCnt) || 0
  const floors = fl || Math.max(1, Math.round(hg / 3.3))
  return { h: hg || floors * 3.3, floors }
}

// 건축물 주용도 코드 → 외벽 스타일 (01000 단독주택, 02000 공동주택, 14000 업무시설). 조적조(구조코드 1x) 저층은 벽돌
export function buildingStyle(props, floors, title) {
  const code = props?.buld_prpos_code || title?.mainPurpsCd
  const strct = props?.strct_code || title?.strctCd || ''
  if (code === '02000') return 'apartment'
  if (strct.startsWith('1') && floors < 6) return 'brick'
  if (code === '01000') return 'house'
  if (code === '14000' || floors >= 12) return 'office'
  return 'shop'
}

// ── 건축물대장 표제부: 국토교통부 건축HUB (data.go.kr, 키는 vite 프록시 /datago 에서 붙인다)
const TITLE_FIELDS = ['sigunguCd', 'platPlc', 'newPlatPlc', 'bldNm', 'dongNm', 'bjdongCd', 'platGbCd', 'bun', 'ji', 'mainAtchGbCdNm', 'mainPurpsCd', 'mainPurpsCdNm', 'etcPurps', 'strctCd', 'strctCdNm', 'roofCdNm', 'heit', 'grndFlrCnt', 'ugrndFlrCnt', 'archArea', 'totArea', 'hhldCnt', 'useAprDay']

async function titlePage(sigungu, bjdong, pageNo, tries = 0) {
  const q = new URLSearchParams({ sigunguCd: sigungu, bjdongCd: bjdong, numOfRows: '100', pageNo: String(pageNo), _type: 'json' })
  const res = await fetch(`/datago/1613000/BldRgstHubService/getBrTitleInfo?${q}`)
  const text = await res.text()
  // 초당 호출 제한: 429 로 오기도 하고, 다른 상태코드에 PER_SECOND 오류 본문으로 오기도 한다 → 잠깐 쉬었다가 다시
  if ((res.status === 429 || text.includes('PER_SECOND')) && tries < 5) {
    await new Promise((r) => setTimeout(r, 500 * 2 ** tries))
    return titlePage(sigungu, bjdong, pageNo, tries + 1)
  }
  let body
  try { body = JSON.parse(text).response.body } catch { throw new Error(`건축물대장 응답 오류: ${text.slice(0, 200)}`) }
  const items = [].concat(body.items?.item ?? []).map((it) => Object.fromEntries(TITLE_FIELDS.map((k) => [k, it[k]])))
  return { total: Number(body.totalCount) || 0, items }
}

// 동시에 n 개씩만 요청 (data.go.kr 은 몰아치면 끊는다)
async function pool(jobs, n) {
  const out = []
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const k = i++; out[k] = await jobs[k]() } }))
  return out
}

// 법정동코드(10자리) 목록의 표제부 전체. 페이지당 최대 100건
export async function fetchTitles(ldCodes) {
  const firsts = await pool(ldCodes.map((c) => () => titlePage(c.slice(0, 5), c.slice(5), 1)), 4)
  const rest = ldCodes.flatMap((c, k) => Array.from({ length: Math.ceil(firsts[k].total / 100) - 1 }, (_, p) => () => titlePage(c.slice(0, 5), c.slice(5), p + 2)))
  const pages = await pool(rest, 4)
  return [...firsts, ...pages].flatMap((p) => p.items)
}

// GIS 건물 ↔ 표제부: 같은 필지(PNU)에서 동명 → 건축면적이 가장 가까운 것 순으로 고른다
export function matchTitles(features, titles) {
  const byLot = new Map()
  for (const t of titles) {
    const k = `${t.sigunguCd}${t.bjdongCd}${t.platGbCd}${t.bun}${t.ji}`
    byLot.set(k, [...(byLot.get(k) ?? []), t])
  }
  return features.map(({ properties: p }) => {
    const pnu = p?.pnu ?? ''
    if (pnu.length !== 19) return null
    const list = byLot.get(`${pnu.slice(0, 10)}${pnu[10] === '2' ? '1' : '0'}${pnu.slice(11, 15)}${pnu.slice(15)}`)
    if (!list) return null
    const dong = p.dong_nm?.trim()
    return (dong && list.find((t) => t.dongNm?.trim() === dong)) ||
      list.reduce((a, b) => (Math.abs(b.archArea - (p.ar || 0)) < Math.abs(a.archArea - (p.ar || 0)) ? b : a))
  })
}

// bbox 를 덮는 XYZ 타일을 캔버스 한 장으로 이어 붙인다 (캔버스 = bbox)
async function loadTiles(url, z, maxSize = Infinity) {
  const { width, height, tiles } = wmtsTiles(z)
  const k = Math.min(1, maxSize / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * k)
  canvas.height = Math.round(height * k)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const size = k === 1 ? 256 : 256 * k + 1 // 축소 시 +1: 이음매 틈 방지. 원본 크기면 재샘플링 없이(DEM 값 보존)
  let failed = 0
  await Promise.all(tiles.map(async (t) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = url(z, t.x, t.y)
    try {
      await img.decode()
      ctx.drawImage(img, Math.round(t.px * k), Math.round(t.py * k), size, size)
    } catch { failed++ }
  }))
  if (failed === tiles.length) throw new Error(`타일을 불러오지 못했습니다: ${url(z, 0, 0)}`)
  return canvas
}

// ── 항공사진: vworld WMTS Satellite (키는 vite 프록시 /aerial 에서 붙인다)
export const loadAerial = (maxSize) => loadTiles((z, x, y) => `/aerial/Satellite/${z}/${y}/${x}.jpeg`, 18, maxSize)

// ── 지형: AWS Terrain Tiles (terrarium 인코딩, 키 불필요, 한국은 SRTM 30m 급)
// 반환 높이는 bbox 내 최저점 기준(m). shortcut: 30m 급 DEM 이라 작은 언덕·절개지는 뭉개짐 — 국토지리정보원 5m DEM 으로 교체 가능
export async function loadTerrain() {
  const canvas = await loadTiles((z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`, 14)
  const { width: w, height: h } = canvas
  const px = canvas.getContext('2d').getImageData(0, 0, w, h).data
  const raw = new Float32Array(w * h)
  for (let i = 0; i < raw.length; i++) raw[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768
  // 한국 구간은 SRTM(표면모델)이라 고층 건물이 언덕처럼 솟는다(범어네거리). z14 한 칸 ≈ 7.7m → 반경 6칸(≈46m)으로 깎는다
  const data = toGround(raw, w, h, 6, 4)
  let min = Infinity, max = -Infinity
  for (let i = 0; i < data.length; i++) {
    min = Math.min(min, data[i])
    max = Math.max(max, data[i])
  }
  for (let i = 0; i < data.length; i++) data[i] -= min
  return { data, w, h, min, max }
}

// ── 도로: OpenStreetMap (Overpass API)
const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter']

export async function fetchRoads() {
  const { south, west, north, east } = BBOX
  // 도로 way + 신호등 노드. way 의 nodes(id) 로 교차로를 잇는다
  const b = `${south},${west},${north},${east}`
  const query = `[out:json][timeout:60];(way["highway"]["highway"!~"footway|path|steps|track|cycleway|bridleway|corridor|pedestrian"](${b});node["highway"="traffic_signals"](${b}););out geom(${b});`
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(30000) })
      if (res.ok) return (await res.json()).elements
    } catch { /* 다음 미러 시도 */ }
  }
  throw new Error('Overpass(OSM 도로) 서버가 모두 응답하지 않습니다.')
}

// ── 실폭도로: vworld 2D 데이터 API LT_C_UPISUQ151(도시계획시설-도로 결정 폴리곤). 미집행(아직 안 지은 계획도로)은 뺀다
// shortcut: 도로명주소 실폭도로(TL_SPRD_RW)는 API 가 없어 이 레이어로 대신함 — 주소정보누리집 shp 를 받으면 교체
export async function fetchRoadAreas() {
  const { south, west, north, east } = BBOX
  const out = []
  for (let page = 1, pages = 1; page <= pages; page++) {
    const q = new URLSearchParams({ service: 'data', request: 'GetFeature', data: 'LT_C_UPISUQ151', geomFilter: `BOX(${west},${south},${east},${north})`, size: '1000', page: String(page), format: 'json', crs: 'EPSG:4326' })
    const text = await (await fetch(`/vworld/req/data?${q}`)).text()
    let res
    try { res = JSON.parse(text).response } catch { throw new Error(`vworld 응답 오류: ${text.slice(0, 200)}`) }
    if (res.status === 'NOT_FOUND') break
    if (res.status !== 'OK') throw new Error(`vworld 실폭도로: ${res.error?.text ?? res.status}`)
    pages = Number(res.page.total)
    out.push(...res.result.featureCollection.features)
  }
  return out.filter((f) => f.properties.exc_nam !== '미집행')
}

// 차로폭 근사치(m)
const WIDTH = { motorway: 24, trunk: 22, primary: 20, secondary: 15, tertiary: 12, residential: 7, unclassified: 6, service: 4 }
export const roadWidth = (type) => WIDTH[type.replace('_link', '')] ?? 2.5
// 도로 면 높이(지형 위 m). 차량은 이 위에 올린다
export const ROAD_TOP = 0.14
export const isOneway = (tags) => ['yes', '1', '-1'].includes(tags.oneway) || tags.junction === 'roundabout'
// 차로 하나의 폭: 한 방향 폭(양방향은 절반)을 3.25m 안팎 차로로 나눈다
export const laneWidth = (width, oneway) => {
  const side = oneway ? width : width / 2
  return side / Math.max(1, Math.floor(side / 3.25))
}
