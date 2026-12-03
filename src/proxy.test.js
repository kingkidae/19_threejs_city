import { test } from 'node:test'
import assert from 'node:assert/strict'
import handler from '../api/proxy.js'

const call = async (query) => {
  const out = { status: 0, headers: {}, body: null }
  const res = {
    status(s) { out.status = s; return this },
    setHeader(k, v) { out.headers[k] = v },
    send(b) { out.body = b; return this },
  }
  await handler({ query }, res)
  return out
}

test('배포 프록시: 앱이 쓰는 엔드포인트만 열고, 키는 서버에서 붙인다', async (t) => {
  process.env.VWORLD_API_KEY = 'VK'
  process.env.DATA_GO_API_KEY = 'D K'
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url) => { seen.push(url); return new Response('ok', { headers: { 'content-type': 'text/plain' } }) })

  assert.equal((await call({ svc: 'vworld', path: 'req/data', service: 'data', geomFilter: 'BOX(1,2,3,4)' })).status, 200)
  assert.equal(seen[0], 'https://api.vworld.kr/req/data?service=data&geomFilter=BOX%281%2C2%2C3%2C4%29&key=VK')
  await call({ svc: 'aerial', path: ['Satellite', '18', '100', '200.jpeg'] })
  assert.equal(seen[1], 'https://api.vworld.kr/req/wmts/1.0.0/VK/Satellite/18/100/200.jpeg')
  await call({ svc: 'datago', path: '1613000/BldRgstHubService/getBrTitleInfo', pageNo: '1' })
  assert.equal(seen[2], 'https://apis.data.go.kr/1613000/BldRgstHubService/getBrTitleInfo?pageNo=1&serviceKey=D%20K')

  // 다른 API·경로 조작은 막는다
  for (const q of [{ svc: 'vworld', path: 'req/address' }, { svc: 'aerial', path: '../x' }, { svc: 'nope', path: 'req/data' }, { svc: 'datago' }])
    assert.equal((await call(q)).status, 404)
  assert.equal(seen.length, 3)
})
