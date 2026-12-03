import { useEffect, useMemo, useRef, useState } from 'react'
import { Group } from 'three'
import { BBOX, FRAME, inRing, makeSampler } from './geo.js'
import { buildingDims, matchTitles } from './data.js'
import { buildingMeshes, footprints, baseOf, osmRoadMesh, roadAreaMesh, outlineMesh } from './meshes.js'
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
  const { pilot, setPilot, mode, setMode, pick, tiles } = useStore(useShallow(({ hud, setHud, ...rest }) => rest))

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

  // 도로: 실폭도로 폴리곤, 못 받으면 OSM 중심선 + 추정 폭
  useEffect(() => {
    if (!world || !heightAt) return
    if (roadAreas.data) world.setLayer('roads', roadAreaMesh(roadAreas.data, heightAt))
    else if (roadAreas.isError && roads.data) world.setLayer('roads', osmRoadMesh(roads.data, heightAt))
  }, [world, heightAt, roadAreas.data, roadAreas.isError, roads.data])

  // 모형 건물: 표제부까지 기다렸다가(실패해도 진행) 높이·용도·구조를 반영해 세운다
  const titlesSettled = titles.isSuccess || titles.isError
  useEffect(() => {
    if (!world || !heightAt || !buildings.data || !titlesSettled) return
    world.setLayer('buildings', buildingMeshes(buildings.data, titleOf ?? [], heightAt, world.aerialMat, world.maxAniso))
  }, [world, heightAt, buildings.data, titleOf, titlesSettled])

  // 나무: 항공사진 식생에서, 건물 외곽은 피한다
  const trees = useMemo(
    () => (aerial.data && heightAt && (lots || buildings.isError) ? placeTrees(aerial.data, (lots ?? []).map((l) => l.ring), FRAME, heightAt) : null),
    [aerial.data, heightAt, lots, buildings.isError],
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
        <b>대구광역시 수성구 범어동</b>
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
        <div>
          <button onClick={noFocus(() => setMode('real3d'))} style={btn(mode === 'real3d')}>실사 3D 건물</button>
          <button onClick={noFocus(() => setMode('model'))} style={btn(mode === 'model')}>모형 건물</button>
        </div>
        <div>
          <button onClick={noFocus(() => setPilot(null))} style={btn(!pilot)}>지도 보기</button>
          <button onClick={noFocus(() => setPilot('drone'))} style={btn(pilot === 'drone')}>드론</button>
          <button onClick={noFocus(() => setPilot('avatar'))} style={btn(pilot === 'avatar')}>아바타</button>
        </div>
        {!pilot && <div style={{ opacity: 0.7, fontSize: 12 }}>건물을 클릭하면 건축물대장 정보를 봅니다 · 드론/아바타는 지금 보는 곳에서 시작</div>}
      </div>
      {selected && !pilot && <BuildingInfo {...selected} panel={panel} />}
      {pilot && <Hud panel={panel} pilot={pilot} />}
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
}
function Hud({ panel, pilot }) {
  const { speed, alt, hits, bump } = useStore((s) => s.hud)
  return (
    <div style={{ ...panel, bottom: 12, left: '50%', transform: 'translateX(-50%)', textAlign: 'center', background: bump ? 'rgba(160,20,20,.75)' : panel.background }}>
      <div style={{ fontSize: 18, fontWeight: 700 }}>
        속도 {speed.toFixed(0)} km/h · {pilot === 'drone' ? `고도 ${alt.toFixed(0)} m` : alt > 0.05 ? '점프!' : '지상'} · 충돌 {hits}회{bump ? ' 💥' : ''}
      </div>
      <div style={{ opacity: 0.8 }}>{HELP[pilot]}</div>
    </div>
  )
}
