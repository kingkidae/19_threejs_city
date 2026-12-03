// 배포(Vercel)용 API 프록시: vite.config.js 의 dev 프록시와 같은 일을 한다.
// 키는 Vercel 환경변수에만 있고 브라우저 번들에는 들어가지 않는다. vercel.json 의 rewrites 가 /vworld·/aerial·/datago 를 여기로 보낸다.
// 공개 주소라 아무나 부를 수 있으므로, 앱이 쓰는 엔드포인트만 열어 키가 다른 용도로 쓰이지 않게 한다.
const ROUTES = {
  vworld: { ok: (p) => p === 'ned/wfs/getBldgisSpceWFS' || p === 'req/data', url: (p, q, env) => `https://api.vworld.kr/${p}?${q}&key=${encodeURIComponent(env.VWORLD_API_KEY)}` },
  aerial: { ok: (p) => /^Satellite\/\d{1,2}\/\d{1,7}\/\d{1,7}\.jpeg$/.test(p), url: (p, q, env) => `https://api.vworld.kr/req/wmts/1.0.0/${encodeURIComponent(env.VWORLD_API_KEY)}/${p}` },
  datago: { ok: (p) => p === '1613000/BldRgstHubService/getBrTitleInfo', url: (p, q, env) => `https://apis.data.go.kr/${p}?${q}&serviceKey=${encodeURIComponent(env.DATA_GO_API_KEY)}` },
}

export default async function handler(req, res) {
  const { svc, path, ...rest } = req.query
  const route = ROUTES[svc]
  const p = [].concat(path ?? []).join('/')
  if (!route || !route.ok(p)) return res.status(404).send('not found')
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(rest)) for (const x of [].concat(v)) q.append(k, x)
  try {
    // vworld 는 등록 도메인을 Referer 로 확인한다 (domain 파라미터를 붙이면 INCORRECT_KEY)
    const up = await fetch(route.url(p, q, process.env), { headers: { Referer: process.env.VWORLD_DOMAIN || 'http://localhost:5173' } })
    const body = Buffer.from(await up.arrayBuffer())
    res.status(up.status)
    res.setHeader('Content-Type', up.headers.get('content-type') ?? 'application/octet-stream')
    // 같은 요청은 CDN 이 하루 동안 대신 답한다 → API 호출량(일일 한도)을 아낀다. 실패(429 등)는 캐시하지 않는다
    if (up.ok) res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800')
    res.send(body)
  } catch {
    res.status(502).send('upstream error')
  }
}
