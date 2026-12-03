import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  if (!env.VWORLD_API_KEY) console.warn('[vite] .env 에 VWORLD_API_KEY 가 없습니다. 건물 데이터를 불러올 수 없습니다.')
  if (!env.DATA_GO_API_KEY) console.warn('[vite] .env 에 DATA_GO_API_KEY 가 없습니다. 건축물대장을 불러올 수 없습니다.')
  // 키는 브라우저 번들에 넣지 않고 dev 서버 프록시에서만 붙인다.
  const vworld = {
    target: 'https://api.vworld.kr',
    changeOrigin: true,
    // vworld 는 등록 도메인을 Referer 로 확인한다 (domain 파라미터를 붙이면 INCORRECT_KEY)
    headers: { Referer: env.VWORLD_DOMAIN || 'http://localhost:5173' },
    rewrite: (p) => p.replace(/^\/vworld/, '') + `&key=${encodeURIComponent(env.VWORLD_API_KEY ?? '')}`,
  }
  // 항공사진 WMTS 는 키가 경로에 들어간다: /aerial/Satellite/{z}/{y}/{x}.jpeg
  const aerial = { ...vworld, rewrite: (p) => p.replace(/^\/aerial/,`/req/wmts/1.0.0/${env.VWORLD_API_KEY}`) }
  // data.go.kr(건축물대장 표제부): serviceKey 를 프록시에서 붙인다
  const datago = {
    target: 'https://apis.data.go.kr',
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/datago/, '') + `&serviceKey=${encodeURIComponent(env.DATA_GO_API_KEY ?? '')}`,
  }
  const proxy = { '/vworld': vworld, '/aerial': aerial, '/datago': datago }
  return {
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
  }
})
