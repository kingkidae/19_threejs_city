import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchTitles, buildingDims, buildingStyle } from './data.js'

const t = (o) => ({ sigunguCd: '27260', bjdongCd: '10100', platGbCd: '0', bun: '0197', ji: '0019', dongNm: ' ', archArea: 100, ...o })
const f = (p) => ({ properties: { pnu: '2726010100101970019', ar: 0, ...p } })

test('표제부 매칭: 같은 필지, 동명 우선, 없으면 건축면적이 가까운 것', () => {
  const a = t({ dongNm: '101동', archArea: 500 }), b = t({ dongNm: '102동', archArea: 900 })
  const [m1, m2, m3, m4] = matchTitles([f({ dong_nm: '102동' }), f({ ar: 480 }), f({ pnu: '2726010100101970020' }), f({ pnu: '2726010100201970019' })], [a, b])
  assert.equal(m1, b)
  assert.equal(m2, a)
  assert.equal(m3, null) // 다른 필지
  assert.equal(m4, null) // 산 번지(PNU 11번째 2 ↔ platGbCd 1)
})

test('GIS 높이가 없으면 표제부 높이·층수를 쓴다', () => {
  assert.deepEqual(buildingDims({ hg: 0, ground_floor_co: 0 }, { heit: 25.75, grndFlrCnt: 7 }), { h: 25.75, floors: 7 })
  assert.deepEqual(buildingDims({ hg: 10, ground_floor_co: 3 }, { heit: 99, grndFlrCnt: 30 }), { h: 10, floors: 3 })
  assert.deepEqual(buildingDims({}, null), { h: 3.3, floors: 1 })
})

test('용도·구조 → 외벽 스타일 (표제부로 보충)', () => {
  assert.equal(buildingStyle({}, 2, { mainPurpsCd: '02000' }), 'apartment')
  assert.equal(buildingStyle({ buld_prpos_code: '01000', strct_code: '11' }, 2), 'brick')
  assert.equal(buildingStyle({ buld_prpos_code: '01000' }, 2, { strctCd: '21' }), 'house')
  assert.equal(buildingStyle({}, 15), 'office')
})
