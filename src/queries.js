import { QueryClient, useQuery } from '@tanstack/react-query'
import { fetchBuildings, fetchRoads, fetchRoadAreas, fetchTitles, loadAerial, loadTerrain } from './data.js'

// 공간 데이터는 세션 동안 바뀌지 않는다: 한 번 받으면 다시 받지 않는다
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: 1, refetchOnWindowFocus: false } },
})

export const useAerial = () => useQuery({ queryKey: ['aerial'], queryFn: () => loadAerial(8192) })
export const useTerrain = () => useQuery({ queryKey: ['terrain'], queryFn: loadTerrain })
export const useBuildings = () => useQuery({ queryKey: ['buildings'], queryFn: fetchBuildings })
export const useRoads = () => useQuery({ queryKey: ['roads', 'osm'], queryFn: fetchRoads })
export const useRoadAreas = () => useQuery({ queryKey: ['roads', 'area'], queryFn: fetchRoadAreas })

// 건축물대장 표제부 (건물을 받은 뒤에 시작)
// shortcut: 범어동(2726010100)만 받는다 — bbox 의 이웃 8개 동까지 받으면 새로고침마다 ~200회 호출(일일 한도 1만). 필요하면 BEOMEO 조건을 빼면 됨
const BEOMEO = '2726010100'
export function useTitles(features) {
  const codes = features && [...new Set(features.map((f) => f.properties?.ld_cpsg_code).filter((c) => c === BEOMEO))]
  return useQuery({ queryKey: ['titles', codes], queryFn: () => fetchTitles(codes), enabled: !!codes?.length })
}

// 쿼리 상태 → 상태줄 문구
export const describe = (q, ok) => (q.isPending ? '불러오는 중…' : q.isError ? q.error.message : ok(q.data))
