import { useEffect, useMemo, useRef, useState } from 'react'
import { Group } from 'three'
import { BBOX, FRAME, inRing, makeSampler } from './geo.js'
import { buildingDims, matchTitles } from './data.js'
import { buildingMeshes, footprints, baseOf, osmRoadMesh, roadAreaMesh, outlineMesh, roadShapes } from './meshes.js'
import { placeTrees, createTrees } from './trees.js'
import { createWorld } from './world.js'
import { buildGraph, createTraffic } from './traffic.js'
import { makeColliders } from './collide.js'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from './store.js'
import { useAerial, useTerrain, useBuildings, useRoads, useRoadAreas, useTitles, describe } from './queries.js'

const n = (v) => Number(v || 0).toLocaleString()
const date = (d) => (d?.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : '-')

export default function App() {
  const mount = useRef()
  const [world, setWorld] = useState(null)
  // hud 는 구독하지 않는다 (아래 Hud 컴포넌트만)
  const { pilot, setPilot, mode, setMode, pick, tiles, panelOpen, togglePanel, steerSens } = useStore(useShallow(({ hud, setHud, ...rest }) => rest))

  useEffect(() => {
    const { setHud, setPick, setTiles } = useStore.getState()
    const w = createWorld(mount.current, { onHud: setHud, onPick: setPick, onTiles: setTiles })
    setWorld(w)
    return () => w.dispose()
  }, [])

  const aerial = useAerial()
  const terrain = useTerrain()
  const buildings = useBuildings()
  const titles = useTitles(buildings.data)
  const roads = useRoads()
  const roadAreas = useRoadAreas()

  // 지형이 오거나 실패하면(평지) 높이 함수가 정해진다. 그 전에는 아무것도 세우지 않는다
  const heightAt = useMemo(() => (terrain.data ? makeSampler(terrain.data, FRAME) : terrain.isError ? () => 0 : null), [terrain.data, terrain.isError])
  const titleOf = useMemo(() => (buildings.data && titles.data ? matchTitles(buildings.data, titles.data) : null), [buildings.data, titles.data])
  const lots = useMemo(() => buildings.data && footprints(buildings.data), [buildings.data])

  useEffect(() => { if (world && aerial.data) world.setAerial(aerial.data) }, [world, aerial.data])
  useEffect(() => { if (world && heightAt) world.setTerrain(terrain.data ?? null, heightAt) }, [world, heightAt, terrain.data])
  useEffect(() => world?.setMode(mode), [world, mode])
  useEffect(() => world?.setPilot(pilot), [world, pilot])

  // 도로: 실폭도로 폴리곤(보도 포함 도로 구역) = 인도 색, 그 위에 OSM 중심선 + 추정 폭 = 아스팔트 차도 + 차선
  useEffect(() => {
    if (world && heightAt && roadAreas.data) world.setLayer('sidewalks', roadAreaMesh(roadAreas.data, heightAt))
  }, [world, heightAt, roadAreas.data])
  useEffect(() => {
    if (world && heightAt && roads.data) world.setLayer('roads', osmRoadMesh(roads.data, heightAt))
  }, [world, heightAt, roads.data])
  useEffect(() => world?.setSteerSens(steerSens), [world, steerSens])

  // 모형 건물: 표제부까지 기다렸다가(실패해도 진행) 높이·용도·구조를 반영해 세운다
  const titlesSettled = titles.isSuccess || titles.isError
  useEffect(() => {
    if (!world || !heightAt || !buildings.data || !titlesSettled) return
    world.setLayer('buildings', buildingMeshes(buildings.data, titleOf ?? [], heightAt, world.aerialMat, world.maxAniso))
  }, [world, heightAt, buildings.data, titleOf, titlesSettled])

  // 나무: 항공사진 식생에서, 건물 외곽과 차도(실폭도로 + OSM 차도)는 피한다. 각 데이터는 실패해도 진행
  const settled = (q) => q.isSuccess || q.isError
  const trees = useMemo(
    () => (aerial.data && heightAt && settled(buildings) && settled(roads) && settled(roadAreas)
      ? placeTrees(aerial.data, (lots ?? []).map((l) => l.ring), FRAME, heightAt, roadShapes(roadAreas.data, roads.data))
      : null),
    [aerial.data, heightAt, lots, buildings.status, roads.data, roads.status, roadAreas.data, roadAreas.status], // eslint-disable-line react-hooks/exhaustive-deps
  )
  useEffect(() => { if (world && trees) world.setLayer('trees', new Group().add(...createTrees(trees))) }, [world, trees])

  // 교통: OSM 도로망 위 승용차 100 · 버스 20 · 오토바이 100, 신호등
  const graph = useMemo(() => roads.data && buildGraph(roads.data), [roads.data])
  const [traffic, setTraffic] = useState(null)
  useEffect(() => {
    if (!world || !heightAt || !graph?.edges.length) return
    const t = createTraffic(graph, heightAt)
    world.setTraffic(t)
    setTraffic(t.stats())
  }, [world, heightAt, graph])

  // 충돌용 건물: 외곽 + 높이(표제부 반영)
  useEffect(() => {
    if (!world || !heightAt || !lots) return
    world.setColliders(makeColliders(lots.map(({ i, ring }) => {
      const base = baseOf(ring, heightAt)
      return { ring, base, top: base + buildingDims(buildings.data[i].properties, titleOf?.[i]).h }
    })))
  }, [world, heightAt, lots, buildings.data, titleOf])

  // 클릭한 곳의 건물 + 표제부
  const selected = useMemo(() => {
    if (!pick || !lots) return null
    const hit = lots.find(({ box: [a, b, c, d], ring }) => pick[0] >= a && pick[0] <= c && pick[1] >= b && pick[1] <= d && inRing(pick, ring))
    if (!hit) return null
    const props = buildings.data[hit.i].properties
    const title = titleOf?.[hit.i] ?? null
    return { ring: hit.ring, props, title, ...buildingDims(props, title) }
  }, [pick, lots, buildings.data, titleOf])
  useEffect(() => {
    if (world && heightAt) world.setLayer('highlight', selected && outlineMesh(selected.ring, baseOf(selected.ring, heightAt), selected.h))
  }, [world, heightAt, selected])

  const titleStatus = describe(titles, (list) => {
    if (!titleOf) return `${n(list.length)}건`
    const matched = titleOf.filter(Boolean).length
    const filled = buildings.data.filter((f, i) => !(f.properties.hg > 0) && titleOf[i]?.heit > 0).length
    return `${n(list.length)}건 · GIS 건물 ${n(matched)}/${n(buildings.data.length)}동 매칭 · 높이 보충 ${n(filled)}동`
  })

  const panel = { position: 'fixed', padding: '10px 14px', background: 'rgba(0,0,0,.6)', color: '#e6edf3', font: '13px/1.6 system-ui, sans-serif', borderRadius: 8 }
  const btn = (on) => ({ marginTop: 8, marginRight: 6, padding: '6px 12px', font: 'inherit', fontWeight: 700, borderRadius: 6, border: 0, cursor: 'pointer', background: on ? '#0a84ff' : '#3a3f45', color: '#fff' })
  const noFocus = (fn) => (e) => { e.currentTarget.blur(); fn() } // 포커스가 남으면 Space 가 버튼을 다시 누른다
  return (
    <>
      <div ref={mount} style={{ position: 'fixed', inset: 0 }} />
      <div style={{ ...panel, top: 12, left: 12, maxWidth: 460 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <b>대구광역시 수성구 범어동</b>
          <button onClick={noFocus(togglePanel)} title={panelOpen ? '정보창 최소화' : '정보창 펼치기'} aria-label={panelOpen ? '정보창 최소화' : '정보창 펼치기'}
            style={{ width: 26, height: 22, lineHeight: '18px', padding: 0, font: '700 16px system-ui', border: 0, borderRadius: 4, cursor: 'pointer', background: '#3a3f45', color: '#fff' }}>
            {panelOpen ? '−' : '+'}
          </button>
        </div>
        {panelOpen && <>
        <div>bbox: {BBOX.west}, {BBOX.south} ~ {BBOX.east}, {BBOX.north}</div>
        <div>지형: {describe(terrain, (t) => `해발 ${t.min.toFixed(0)}~${t.max.toFixed(0)} m (AWS Terrain Tiles)`)}</div>
        <div>실사 3D: {tiles.error ? tiles.error : `타일 ${n(tiles.loaded)}개 (vworld LoD3)`}</div>
        <div>건물: {describe(buildings, (d) => `${n(d.length)}동 (GIS건물통합정보)`)}</div>
        <div>건축물대장: {titleStatus}</div>
        <div>나무: {trees ? `${n(trees.length)}그루 (항공사진 식생 판별)` : '불러오는 중…'}</div>
        <div>실폭도로: {describe(roadAreas, (d) => `${n(d.length)}개 (도시계획도로 LT_C_UPISUQ151)`)}</div>
        <div>OSM 도로: {describe(roads, (d) => `${n(d.filter((e) => e.type === 'way').length)}개`)}</div>
        <div>교통: {traffic ? `승용차 ${traffic.car} · 버스 ${traffic.bus} · 오토바이 ${traffic.moto}대 · 신호 교차로 ${traffic.signals}곳(신호등 ${traffic.heads}개)` : '불러오는 중…'}</div>
        <div>항공사진: {describe(aerial, (c) => `${c.width}×${c.height}px (vworld 위성영상)`)}</div>
        <div style={{ opacity: 0.7, fontSize: 11 }}>항공사진·3D 건물·실폭도로 © 공간정보 오픈플랫폼(vworld) · 건축물대장 © 국토교통부 · 도로 © OpenStreetMap · 지형 © Mapzen/AWS Terrain Tiles</div>
        </>}
        <div>
          <button onClick={noFocus(() => setMode('real3d'))} style={btn(mode === 'real3d')}>실사 3D 건물</button>
          <button onClick={noFocus(() => setMode('model'))} style={btn(mode === 'model')}>모형 건물</button>
        </div>
        <div>
          <button onClick={noFocus(() => setPilot(null))} style={btn(!pilot)}>지도 보기</button>
          <button onClick={noFocus(() => setPilot('drone'))} style={btn(pilot === 'drone')}>드론</button>
          <button onClick={noFocus(() => setPilot('avatar'))} style={btn(pilot === 'avatar')}>아바타</button>
          <button onClick={noFocus(() => setPilot('car'))} style={btn(pilot === 'car')}>자동차</button>
        </div>
        {!pilot && <div style={{ opacity: 0.7, fontSize: 12 }}>건물을 클릭하면 건축물대장 정보를 봅니다 · 드론·아바타·자동차는 범어네거리에서 시작 · R 키나 리스폰 버튼으로 되돌아옴</div>}
      </div>
      {selected && !pilot && <BuildingInfo {...selected} panel={panel} />}
      {pilot && <Hud panel={panel} pilot={pilot} onRespawn={() => world?.respawn()} />}
    </>
  )
}

function BuildingInfo({ props, title: t, h, floors, panel }) {
  return (
    <div style={{ ...panel, top: 12, right: 12, width: 300 }}>
      <b>{t?.bldNm?.trim() || props.buld_nm || '(건물명 없음)'} {t?.dongNm?.trim() || props.dong_nm || ''}</b>
      {t ? (
        <>
          <div>{t.newPlatPlc?.trim() || t.platPlc}</div>
          <div>용도: {t.mainPurpsCdNm}{t.etcPurps && t.etcPurps !== t.mainPurpsCdNm ? ` (${t.etcPurps})` : ''}</div>
          <div>구조: {t.strctCdNm} · 지붕: {t.roofCdNm?.trim() || '-'}</div>
          <div>규모: 지상 {t.grndFlrCnt}층 / 지하 {t.ugrndFlrCnt}층 · 높이 {t.heit || '-'} m</div>
          <div>건축면적 {n(t.archArea)}㎡ · 연면적 {n(t.totArea)}㎡</div>
          {t.hhldCnt > 0 && <div>세대수: {n(t.hhldCnt)}</div>}
          <div>사용승인: {date(t.useAprDay)} ({t.mainAtchGbCdNm})</div>
        </>
      ) : (
        <div>건축물대장 매칭 없음 (PNU {props.pnu})</div>
      )}
      <div style={{ opacity: 0.7, fontSize: 12 }}>모형 높이 {h.toFixed(1)} m · {floors}층</div>
    </div>
  )
}

// HUD 만 hud 를 구독한다 (초당 10번 갱신이 App 전체를 다시 그리지 않게)
const HELP = {
  drone: 'W/S 전진·후진 · A/D 좌우 이동 · Q/E(←/→) 회전 · Space 상승 · Shift 하강 · 최고 500 km/h',
  avatar: 'W/S 앞뒤 · A/D 옆걸음 · Q/E(←/→) 회전 · Shift 달리기 · Space 점프 · 건물·차에 부딪히면 튕겨남',
  car: 'W 가속 · S 브레이크/후진 · A/D 조향 · Space 핸드브레이크(드리프트) · Shift 부스터 · 최고 320(부스터 380) km/h',
}
function Hud({ panel, pilot, onRespawn }) {
  const { speed, alt, hits, bump, boost = 0, boosting, drift } = useStore((s) => s.hud)
  const [steerSens, setSteerSens] = useStore(useShallow((s) => [s.steerSens, s.setSteerSens]))
  return (
    <div style={{ ...panel, bottom: 12, left: '50%', transform: 'translateX(-50%)', textAlign: 'center', background: bump ? 'rgba(160,20,20,.75)' : panel.background }}>
      <div style={{ fontSize: 18, fontWeight: 700 }}>
        속도 {speed.toFixed(0)} km/h · {pilot === 'drone' ? `고도 ${alt.toFixed(0)} m` : pilot === 'car' ? (drift ? 'DRIFT!' : '주행') : alt > 0.05 ? '점프!' : '지상'} · 충돌 {hits}회{bump ? ' 💥' : ''}
      </div>
      {pilot === 'car' && (
        <div title="부스터 게이지" style={{ margin: '4px auto', width: 220, height: 8, borderRadius: 4, background: 'rgba(255,255,255,.2)' }}>
          <div style={{ width: `${boost * 100}%`, height: '100%', borderRadius: 4, background: boosting ? '#4fb3ff' : '#7fd1ff' }} />
        </div>
      )}
      {pilot === 'car' && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
          회전 감도
          {/* 놓으면 포커스를 뺀다: 남아 있으면 키 입력이 슬라이더로 간다 */}
          <input type="range" min={0.3} max={2} step={0.1} value={steerSens} style={{ width: 200 }}
            onChange={(e) => setSteerSens(Number(e.target.value))} onPointerUp={(e) => e.currentTarget.blur()} />
          {steerSens.toFixed(1)}×
        </label>
      )}
      <div style={{ opacity: 0.8 }}>{HELP[pilot]} · R 리스폰</div>
      {/* 클릭 뒤 포커스를 빼야 Space 가 버튼을 다시 누르지 않는다 */}
      <button onClick={(e) => { e.currentTarget.blur(); onRespawn() }}
        style={{ marginTop: 6, padding: '4px 12px', font: 'inherit', fontWeight: 700, borderRadius: 6, border: 0, cursor: 'pointer', background: '#3a3f45', color: '#fff' }}>
        리스폰 (범어네거리)
      </button>
    </div>
  )
}
